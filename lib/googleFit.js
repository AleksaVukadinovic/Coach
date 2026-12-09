// Imports a Google Fit export from Google Takeout (takeout-*.zip) or a bare
// "Daily activity metrics.csv" into daily aggregates and workouts.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { METRIC_BY_KEY } from './metrics.js';
import { DayAggregator, parseTs } from './aggregate.js';
import { writeDaily, writeWorkouts, logImport } from './db.js';
import { flagSleepOutliers } from './sleep.js';

const GF_CSV_HEADERS = ['Step count', 'Move Minutes count', 'Calories (kcal)', 'Distance (m)', 'Heart Points'];

export function looksLikeGoogleFitCsv(firstLine) {
  if (!firstLine) return false;
  const cols = parseCsvLine(firstLine).map(c => c.trim());
  return cols[0] === 'Date' && GF_CSV_HEADERS.some(h => cols.includes(h));
}

export function isGoogleFitZip(filePath) {
  try {
    const listing = execFileSync('unzip', ['-Z1', filePath], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n');
    if (listing.some(n => /(^|\/)export\.xml$/.test(n))) return false;
    return listing.some(n =>
      /(^|\/)(Fit|Google Fit)\//i.test(n) ||
      /(^|\/)Daily activity metrics\.csv$/i.test(n) ||
      /(^|\/)All Sessions\/[^/]+\.json$/i.test(n),
    );
  } catch {
    return false;
  }
}

function parseCsvLine(line) {
  const out = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

// Convert ISO 8601 timestamp ("2024-03-15T07:30:00.000Z" or with offset) to "YYYY-MM-DD HH:MM:SS +0000"
function fmtTs(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`;
}

function nanosToIso(nanos) {
  const ms = Number(nanos) / 1e6;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const SKIP_ACTIVITIES = new Set([
  'in_vehicle', 'still', 'unknown', 'tilting', 'sleep',
  'sleep_light', 'sleep_deep', 'sleep_rem', 'sleep_awake',
]);

const ACTIVITY_NAMES = {
  running: 'Running',
  jogging: 'Running',
  walking: 'Walking',
  walking_fitness: 'Walking',
  walking_nordic: 'Walking',
  walking_treadmill: 'Walking',
  biking: 'Cycling',
  biking_stationary: 'Cycling',
  biking_mountain: 'Cycling',
  biking_road: 'Cycling',
  biking_spinning: 'Cycling',
  strength_training: 'Strength Training',
  weightlifting: 'Strength Training',
  calisthenics: 'Strength Training',
  crossfit: 'Cross Training',
  high_intensity_interval_training: 'HIIT',
  interval_training: 'HIIT',
  hiking: 'Hiking',
  swimming: 'Swimming',
  swimming_pool: 'Swimming',
  swimming_open_water: 'Swimming',
  yoga: 'Yoga',
  pilates: 'Pilates',
  elliptical: 'Elliptical',
  rowing: 'Rowing',
  rowing_machine: 'Rowing',
  stair_climbing: 'Stair Climbing',
  stair_climbing_machine: 'Stair Climbing',
  treadmill: 'Running',
  meditation: 'Mind and Body',
  other: 'Workout',
};

function normalizeGfActivity(raw) {
  if (!raw) return 'Workout';
  const k = String(raw).toLowerCase().trim();
  if (ACTIVITY_NAMES[k]) return ACTIVITY_NAMES[k];
  return k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// Google Fit com.google.sleep.segment intVal -> Apple Health HK sleep stage key (for DayAggregator.addSleep)
const GF_SLEEP_STAGE = {
  1: 'HKCategoryValueSleepAnalysisAwake',
  2: 'HKCategoryValueSleepAnalysisAsleepUnspecified',
  4: 'HKCategoryValueSleepAnalysisAsleepCore',
  5: 'HKCategoryValueSleepAnalysisAsleepDeep',
  6: 'HKCategoryValueSleepAnalysisAsleepREM',
};

function parseDailyCsv(text, agg) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return 0;
  const header = parseCsvLine(lines[0]).map(h => h.trim());
  const idx = name => header.indexOf(name);
  const num = (row, i) => {
    if (i < 0) return null;
    const v = parseFloat(row[i]);
    return Number.isFinite(v) ? v : null;
  };

  const cDate = idx('Date');
  if (cDate < 0) return 0;

  const cSteps = idx('Step count');
  const cDist = idx('Distance (m)');
  const cCal = idx('Calories (kcal)');
  const cMoveMin = idx('Move Minutes count');
  const cHeartMin = idx('Heart Minutes');
  const cHrAvg = idx('Average heart rate (bpm)');
  const cHrMax = idx('Max heart rate (bpm)');
  const cHrMin = idx('Min heart rate (bpm)');
  const cWeight = idx('Average weight (kg)');
  const cSleepDeep = idx('Deep sleeping duration (ms)');
  const cSleepLight = idx('Light sleeping duration (ms)');
  const cSleepRem = idx('REM sleeping duration (ms)');
  const cSleepAwake = idx('Awake duration (ms)');
  const cSleepTotal = idx('Sleep duration (ms)');

  const extraSleepRows = [];
  let records = 0;

  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    const date = (row[cDate] || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    records++;

    const steps = num(row, cSteps);
    if (steps != null && steps > 0) agg.add(METRIC_BY_KEY.steps, date, steps, 'Google Fit');

    const distM = num(row, cDist);
    if (distM != null && distM > 0) agg.add(METRIC_BY_KEY.distance, date, distM / 1000, 'Google Fit');

    const cal = num(row, cCal);
    if (cal != null && cal > 0) agg.add(METRIC_BY_KEY.active_energy, date, cal, 'Google Fit');

    const moveMin = num(row, cMoveMin) ?? num(row, cHeartMin);
    if (moveMin != null && moveMin > 0) agg.add(METRIC_BY_KEY.exercise_min, date, moveMin, 'Google Fit');

    const hrAvg = num(row, cHrAvg);
    if (hrAvg != null && hrAvg > 0) agg.add(METRIC_BY_KEY.hr_avg, date, hrAvg, 'Google Fit');

    const hrMax = num(row, cHrMax);
    if (hrMax != null && hrMax > 0) agg.add(METRIC_BY_KEY.hr_max, date, hrMax, 'Google Fit');

    const hrMin = num(row, cHrMin);
    if (hrMin != null && hrMin > 0) agg.add(METRIC_BY_KEY.resting_hr, date, hrMin, 'Google Fit');

    const weight = num(row, cWeight);
    if (weight != null && weight > 0) agg.add(METRIC_BY_KEY.weight, date, weight, 'Google Fit', Date.parse(date));

    const deep = num(row, cSleepDeep);
    const light = num(row, cSleepLight);
    const rem = num(row, cSleepRem);
    const awake = num(row, cSleepAwake);
    const total = num(row, cSleepTotal);

    const stagedMs = (deep || 0) + (light || 0) + (rem || 0);
    if (stagedMs > 0) {
      const totalH = stagedMs / 3.6e6;
      extraSleepRows.push({ date, metric: 'sleep_total', value: totalH });
      if (deep != null) extraSleepRows.push({ date, metric: 'sleep_deep', value: deep / 3.6e6 });
      if (rem != null) extraSleepRows.push({ date, metric: 'sleep_rem', value: rem / 3.6e6 });
      if (light != null) extraSleepRows.push({ date, metric: 'sleep_core', value: light / 3.6e6 });
      if (awake != null) extraSleepRows.push({ date, metric: 'sleep_awake', value: awake / 3.6e6 });
      extraSleepRows.push({ date, metric: 'sleep_in_bed', value: totalH + (awake || 0) / 3.6e6 });
    } else if (total != null && total > 0) {
      const totalH = total / 3.6e6;
      extraSleepRows.push({ date, metric: 'sleep_total', value: totalH });
      if (awake != null) extraSleepRows.push({ date, metric: 'sleep_awake', value: awake / 3.6e6 });
      extraSleepRows.push({ date, metric: 'sleep_in_bed', value: totalH + (awake || 0) / 3.6e6 });
    }
  }
  return { records, extraSleepRows };
}

function parseSessionJson(text, workouts) {
  let s;
  try { s = JSON.parse(text); } catch { return 0; }
  const act = String(s.fitnessActivity || '').toLowerCase().trim();
  if (!act || SKIP_ACTIVITIES.has(act)) return 0;

  const start = fmtTs(s.startTime);
  if (!start) return 0;
  const end = fmtTs(s.endTime);

  let durationMin = null;
  if (typeof s.duration === 'string' && s.duration.endsWith('s')) {
    const secs = parseFloat(s.duration);
    if (Number.isFinite(secs) && secs > 0) durationMin = secs / 60;
  }
  if (durationMin == null && end) {
    const mins = (parseTs(end) - parseTs(start)) / 60000;
    if (mins > 0) durationMin = mins;
  }

  let distanceKm = null, energyKcal = null, avgHr = null;
  for (const a of s.aggregate || []) {
    const name = a.metricName || '';
    const val = a.floatValue ?? a.intValue;
    if (val == null || !Number.isFinite(Number(val))) continue;
    if (name === 'com.google.distance.delta') distanceKm = Number(val) / 1000;
    else if (name === 'com.google.calories.expended') energyKcal = Number(val);
    else if (name === 'com.google.heart_rate.summary') avgHr = Number(val);
  }

  workouts.push({
    start,
    end,
    type: normalizeGfActivity(act),
    duration_min: durationMin,
    distance_km: distanceKm,
    energy_kcal: energyKcal,
    avg_hr: avgHr,
    source: 'Google Fit',
  });
  return 1;
}

function parseRawDataJson(name, text, agg) {
  let doc;
  try { doc = JSON.parse(text); } catch { return 0; }
  const pts = doc['Data Points'];
  if (!Array.isArray(pts) || !pts.length) return 0;

  const lower = name.toLowerCase();
  let records = 0;

  for (const pt of pts) {
    const startIso = nanosToIso(pt.startTimeNanos);
    const endIso = nanosToIso(pt.endTimeNanos);
    if (!startIso) continue;
    const date = startIso.slice(0, 10);
    const t = Date.parse(startIso);
    const vals = pt.fitValue || [];
    const first = vals[0]?.value;
    const numVal = first?.fpVal ?? first?.intVal;

    if (lower.includes('sleep.segment')) {
      const stage = GF_SLEEP_STAGE[first?.intVal];
      if (stage && endIso) {
        agg.addSleep(stage, fmtTs(startIso), fmtTs(endIso), 'Google Fit');
        records++;
      }
    } else if (lower.includes('body.fat.percentage') && Number.isFinite(numVal)) {
      agg.add(METRIC_BY_KEY.body_fat, date, numVal, 'Google Fit', t);
      records++;
    } else if (lower.includes('com.google.height') && Number.isFinite(numVal)) {
      agg.add(METRIC_BY_KEY.height, date, numVal > 3 ? numVal : numVal * 100, 'Google Fit', t);
      records++;
    } else if (lower.includes('oxygen_saturation') && Number.isFinite(numVal)) {
      agg.add(METRIC_BY_KEY.spo2, date, numVal <= 1 ? numVal * 100 : numVal, 'Google Fit', t);
      records++;
    } else if (lower.includes('hydration') && Number.isFinite(numVal)) {
      agg.add(METRIC_BY_KEY.water, date, numVal, 'Google Fit');
      records++;
    } else if (lower.includes('nutrition')) {
      const mapVals = first?.mapVal || [];
      for (const mv of mapVals) {
        const k = mv.key;
        const v = mv.value?.fpVal ?? mv.value?.intVal;
        if (!Number.isFinite(v)) continue;
        if (k === 'calories') { agg.add(METRIC_BY_KEY.calories_in, date, v, 'Google Fit'); records++; }
        else if (k === 'protein') { agg.add(METRIC_BY_KEY.protein, date, v, 'Google Fit'); records++; }
        else if (k === 'total_carbohydrate') { agg.add(METRIC_BY_KEY.carbs, date, v, 'Google Fit'); records++; }
        else if (k === 'total_fat') { agg.add(METRIC_BY_KEY.fat, date, v, 'Google Fit'); records++; }
        else if (k === 'dietary_fiber') { agg.add(METRIC_BY_KEY.fiber, date, v, 'Google Fit'); records++; }
        else if (k === 'sugar') { agg.add(METRIC_BY_KEY.sugar, date, v, 'Google Fit'); records++; }
        else if (k === 'sodium') { agg.add(METRIC_BY_KEY.sodium, date, v, 'Google Fit'); records++; }
        else if (k === 'potassium') { agg.add(METRIC_BY_KEY.potassium, date, v, 'Google Fit'); records++; }
        else if (k === 'calcium') { agg.add(METRIC_BY_KEY.calcium, date, v, 'Google Fit'); records++; }
        else if (k === 'iron') { agg.add(METRIC_BY_KEY.iron, date, v, 'Google Fit'); records++; }
        else if (k === 'vitamin_a') { agg.add(METRIC_BY_KEY.vitamin_a, date, v, 'Google Fit'); records++; }
        else if (k === 'vitamin_c') { agg.add(METRIC_BY_KEY.vitamin_c, date, v, 'Google Fit'); records++; }
      }
    }
  }
  return records;
}

export async function importGoogleFit(filePath, onProgress = () => {}) {
  const fd = fs.openSync(filePath, 'r');
  const magic = Buffer.alloc(2);
  fs.readSync(fd, magic, 0, 2, 0);
  fs.closeSync(fd);

  const agg = new DayAggregator();
  const workouts = [];
  let extraSleepRows = [];
  let records = 0;

  if (magic.toString() !== 'PK') {
    const text = fs.readFileSync(filePath, 'utf8');
    const res = parseDailyCsv(text, agg);
    records += res.records;
    extraSleepRows = res.extraSleepRows;
    onProgress({ bytes: text.length, total: text.length, records });
  } else {
    const listing = execFileSync('unzip', ['-Z1', filePath], { encoding: 'utf8', maxBuffer: 64 << 20 })
      .split('\n')
      .filter(Boolean);

    const dailyCsv = listing.find(n => /(^|\/)Daily activity metrics\.csv$/i.test(n));
    const sessionFiles = listing.filter(n => /(^|\/)All Sessions\/[^/]+\.json$/i.test(n));
    const rawFiles = listing.filter(n =>
      /(^|\/)All Data\/[^/]+\.json$/i.test(n) &&
      /(sleep\.segment|body\.fat\.percentage|com\.google\.height|oxygen_saturation|hydration|nutrition)/i.test(n),
    );

    const targets = [dailyCsv, ...sessionFiles, ...rawFiles].filter(Boolean);
    if (!targets.length) throw new Error('No Google Fit data found inside the zip.');

    const readEntry = entry => execFileSync('unzip', ['-p', filePath, entry], { encoding: 'utf8', maxBuffer: 256 << 20 });

    let done = 0;
    const total = targets.length;

    if (dailyCsv) {
      const res = parseDailyCsv(readEntry(dailyCsv), agg);
      records += res.records;
      extraSleepRows = res.extraSleepRows;
      done++;
      onProgress({ bytes: done, total, records });
    }

    for (const entry of sessionFiles) {
      records += parseSessionJson(readEntry(entry), workouts);
      done++;
      if (done % 25 === 0 || done === total) onProgress({ bytes: done, total, records });
    }

    for (const entry of rawFiles) {
      records += parseRawDataJson(entry, readEntry(entry), agg);
      done++;
      if (done % 10 === 0 || done === total) onProgress({ bytes: done, total, records });
    }
  }

  // Prefer raw sleep segments if present; otherwise fall back to Daily activity metrics sleep columns
  const rows = agg.rows();
  const hasRawSleep = rows.some(r => r.metric === 'sleep_total');
  const allRows = hasRawSleep ? rows : [...rows, ...extraSleepRows];

  const days = writeDaily(allRows, 'google_fit');
  const wCount = writeWorkouts(workouts, 'google_fit');
  flagSleepOutliers();
  logImport('google_fit', path.basename(filePath), days, allRows.length, wCount);

  return { records, days, values: allRows.length, workouts: wCount };
}
