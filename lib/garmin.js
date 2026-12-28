// Turns Garmin's JSON into Coach's daily values and workouts. Shared by the live sync (lib/garminSync.js)
// and the "Export Your Data" zip importer below.
//
// Garmin names the same number differently per service and version (totalSteps, movement.steps…), so values
// are looked up by a list of known paths rather than one fixed layout.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, writeDaily, addWorkouts, logImport } from './db.js';
import { METRIC_BY_KEY } from './metrics.js';
import { localStamp, typeName } from './activityFile.js';
import { parseFit, looksLikeFit } from './fit.js';
import { listZip, readEntry } from './zip.js';
import { flagSleepOutliers } from './sleep.js';

// { a: { b: 1 } } -> [['a.b', 1]]; lists are skipped, they hold minute-by-minute readings
function flatten(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (typeof v === 'number') out.push([prefix + k, v]);
    else if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, `${prefix}${k}.`, out);
  }
  return out;
}
// First pattern with a match wins. Patterns match whole trailing path segments, case-insensitively.
const finder = obj => {
  const flat = flatten(obj);
  return (...patterns) => {
    for (const p of patterns) {
      const re = new RegExp(`(?:^|\\.)(?:${p})$`, 'i');
      const hit = flat.find(([k]) => re.test(k));
      if (hit) return hit[1];
    }
    return null;
  };
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}/;
// The day an entry belongs to: Garmin writes "2026-03-01", {date: "2026-03-01…"} or epoch ms
function dayOf(o) {
  for (const v of [o?.calendarDate, o?.summaryDate, o?.date, o?.metaData?.calendarDate]) {
    const s = typeof v === 'object' && v ? v.date : v;
    if (typeof s === 'string' && DAY_RE.test(s)) return s.slice(0, 10);
    if (typeof s === 'number' && s > 1e11) return new Date(s).toISOString().slice(0, 10);
  }
  return null;
}

// Garmin wraps lists in different ways ([…], {hrvSummaries: […]}, {dailySummaries: […]}): the first list
// of dated entries is the one we want
export function entries(doc) {
  if (Array.isArray(doc)) return doc;
  for (const v of Object.values(doc || {})) if (Array.isArray(v) && v.some(x => x && typeof x === 'object')) return v;
  return doc && dayOf(doc) ? [doc] : [];
}

const positive = v => (v > 0 ? v : null);
const div = (v, by) => (v == null ? null : v / by);
const rowsOf = (date, values) => Object.entries(values).filter(([, v]) => v != null && Number.isFinite(v)).map(([metric, value]) => ({ date, metric, value }));

// Lists such as [{ type: 'TOTAL', averageStressLevel: 30 }] in the zip's daily summaries
const inList = (list, key, name, value) => (Array.isArray(list) ? list.find(x => x?.[key] === name)?.[value] : null) ?? null;

export function dailyRows(list) {
  return list.flatMap(d => {
    const date = dayOf(d);
    if (!date) return [];
    const get = finder(d);
    const metres = get('totalDistance(?:In)?Meters', 'wellnessDistance(?:In)?Meters', 'movement\\.(?:total)?distance(?:(?:In)?Meters)?', 'totalDistance');
    const moderate = get('moderateIntensityMinutes', 'movement\\.moderate\\w*Minutes', 'intensityMinutes\\.moderate\\w*');
    const vigorous = get('vigorousIntensityMinutes', 'movement\\.vigorous\\w*Minutes', 'intensityMinutes\\.vigorous\\w*');
    return rowsOf(date, {
      steps: positive(get('totalSteps', 'movement\\.(?:steps|stepCount)', 'steps\\.(?:total|count|value)', 'steps')),
      distance: positive(div(metres, 1000)),
      active_energy: positive(get('activeKilocalories', 'activeCalories', 'calories\\.active', 'wellnessActiveKilocalories')),
      basal_energy: positive(get('bmrKilocalories', 'bmrCalories', 'calories\\.(?:bmr|resting|basal)')),
      exercise_min: moderate == null && vigorous == null ? null : (moderate || 0) + (vigorous || 0),
      flights: positive(get('floorsAscended', 'floorsClimbed') ?? div(get('floorsAscendedInMeters'), 3.048)),
      resting_hr: positive(get('restingHeartRate', 'heartRate\\.resting', 'currentDayRestingHeartRate')),
      hr_max: positive(get('maxHeartRate', 'heartRate\\.max(?:imum)?')),
      hr_avg: positive(get('averageHeartRate', 'avgHeartRate', 'heartRate\\.(?:average|avg)')),
      spo2: positive(get('averageSpo2(?:Value)?', 'avgSpo2(?:Value)?')),
      stress: positive(get('averageStressLevel', 'stress\\.(?:average|avg)(?:StressLevel|Level)?') ?? inList(d.allDayStress?.aggregatorList, 'type', 'TOTAL', 'averageStressLevel')),
      body_battery: positive(get('bodyBatteryHighestValue', 'bodyBattery\\.(?:highest|high|max)(?:Value|Level)?') ?? inList(d.bodyBattery?.bodyBatteryStatList, 'bodyBatteryStatType', 'HIGHEST', 'statsValue')),
      water: positive(div(get('hydration\\.(?:valueInML|intakeInML|consumedInML)', 'valueInML'), 1000)),
    });
  });
}

export function sleepRows(list) {
  return list.flatMap(raw => {
    const d = raw?.dailySleepDTO || raw;
    const date = dayOf(d); // Garmin also files a night under the morning you woke up
    if (!date) return [];
    const get = finder(d);
    const hours = (...p) => div(get(...p), 3600);
    const deep = hours('deepSleepSeconds', 'deepTime'), light = hours('lightSleepSeconds', 'lightTime'), rem = hours('remSleepSeconds', 'remTime');
    const awake = hours('awakeSleepSeconds', 'awakeTime');
    const total = positive((deep || 0) + (light || 0) + (rem || 0)) ?? positive(hours('sleepTimeSeconds', 'totalSleepTimeInSeconds', 'totalSleepSeconds'));
    if (!total) return [];
    const staged = deep || light || rem;
    return rowsOf(date, {
      sleep_total: total, sleep_deep: staged ? deep : null, sleep_core: staged ? light : null, sleep_rem: staged ? rem : null,
      sleep_awake: awake, sleep_in_bed: total + (awake || 0),
      resp_rate: positive(get('averageRespiration(?:Value)?', 'avgRespiration(?:Value)?', 'respiration')),
      spo2: positive(get('averageSPO2(?:Value)?', 'averageSpO2Value', 'spO2')),
    });
  });
}

export const stressRows = list => list.flatMap(d => (dayOf(d) ? rowsOf(dayOf(d), { stress: positive(finder(d)('overallStressLevel', 'averageStressLevel', 'avgStressLevel')) }) : []));

// Readings are [time, level]; the day's peak shows how far you recharged
export const batteryRows = list => list.flatMap(d => {
  const levels = (d?.bodyBatteryValuesArray || []).map(p => p.slice(1).find(v => typeof v === 'number')).filter(v => v > 0);
  return dayOf(d) && levels.length ? rowsOf(dayOf(d), { body_battery: Math.max(...levels) }) : [];
});

// Garmin's HRV is RMSSD, a different measure from Apple's SDNN, so it's kept as its own metric
export const hrvRows = list => list.flatMap(d => (dayOf(d) ? rowsOf(dayOf(d), { hrv_rmssd: positive(finder(d)('lastNightAvg', 'lastNightAverage')) }) : []));

// Each entry holds running ("generic") and cycling estimates; Apple's figure is a walking/running one too
export const vo2Rows = list => list.flatMap(d => {
  const e = d?.generic || (d?.cycling ? null : d);
  if (!e || !dayOf(e) || /cycl/i.test(e.sport || '')) return [];
  return rowsOf(dayOf(e), { vo2max: positive(finder(e)('vo2MaxPreciseValue', 'vo2MaxValue')) });
});

// Weights are in grams
export const weightRows = list => list.flatMap(d => {
  const e = d?.latestWeight || d?.allWeightMetrics?.at(-1) || d;
  const date = dayOf(d) || dayOf(e);
  if (!date) return [];
  const get = finder(e);
  const weight = get('weight', 'weight\\.weight');
  if (!(weight > 0)) return [];
  return rowsOf(date, { weight: weight > 1000 ? weight / 1000 : weight, body_fat: positive(get('bodyFat', 'bodyFatPercentage')), bmi: positive(get('bmi')) });
});

// "2026-03-01 07:00:00" or "2026-03-01T07:00:00.0" or epoch ms, read as if it were UTC
const wallMs = v => (typeof v === 'number' ? v : v ? Date.parse(`${String(v).slice(0, 19).replace(' ', 'T')}Z`) : NaN);

// `units: 'export'` is for the zip, which has centimetres, milliseconds and kilojoule-like energy where the API
// has metres, seconds and kcal
export function toWorkout(a, units = 'api') {
  const exp = units === 'export';
  const local = wallMs(a.startTimeLocal), gmt = wallMs(a.startTimeGMT ?? a.startTimeGmt ?? a.beginTimestamp);
  if (!Number.isFinite(local) && !Number.isFinite(gmt)) return null;
  const offset = Number.isFinite(local) && Number.isFinite(gmt) ? Math.round((local - gmt) / 60000) : null;
  const t0 = Number.isFinite(gmt) ? gmt : local;
  const stamp = ms => (Number.isFinite(gmt) ? localStamp(ms, offset) : localStamp(ms, 0).slice(0, 19));
  const secs = v => div(v, exp ? 1000 : 1), metres = v => div(v, exp ? 100 : 1);
  const duration = secs(a.duration), elapsed = secs(a.elapsedDuration) ?? duration;
  const type = a.activityType?.typeKey ?? a.activityType;
  const details = {};
  if (a.elevationGain > 0) details.elevation_m = Math.round(metres(a.elevationGain));
  if (a.elevationLoss > 0) details.descent_m = Math.round(metres(a.elevationLoss));
  if (a.avgPower > 0) details.avg_power_w = Math.round(a.avgPower);
  if (a.steps > 0) details.steps = Math.round(a.steps);
  return {
    start: stamp(t0),
    end: elapsed ? stamp(t0 + elapsed * 1000) : null,
    type: typeName(type && type !== 'other' && type !== 'uncategorized' ? type : null),
    title: a.activityName ?? a.name ?? null,
    source: 'Garmin',
    duration_min: div(duration, 60),
    distance_km: positive(div(metres(a.distance), 1000)),
    energy_kcal: positive(div(a.calories, exp ? 4.19 : 1)),
    avg_hr: positive(a.averageHR ?? a.avgHr),
    max_hr: positive(a.maxHR ?? a.maxHr),
    details: Object.keys(details).length ? details : null,
  };
}

// Writes Garmin's values around what's already there: totals keep the larger number, everything else only
// fills days without a value, and a night is never mixed from two devices.
export function writeGarminDaily(rows) {
  const old = db.prepare('SELECT value, origin FROM daily WHERE date = ? AND metric = ?');
  const keep = rows.filter(r => {
    const night = r.metric.startsWith('sleep_') && old.get(r.date, 'sleep_total');
    if (night && night.origin !== 'garmin') return false;
    const x = old.get(r.date, r.metric);
    if (!x || x.origin === 'garmin') return true;
    return METRIC_BY_KEY[r.metric].agg === 'sum' && x.origin !== 'manual' && r.value > x.value;
  });
  return { days: writeDaily(keep, 'garmin'), values: keep.length };
}

/* ---------- "Export Your Data" zip ---------- */

const EXPORT_FILES = [
  [/UDSFile_[^/]*\.json$/i, dailyRows],
  [/sleepData\.json$/i, sleepRows],
  [/MetricsMaxMetData_[^/]*\.json$/i, vo2Rows],
  [/userBioMetrics\.json$/i, list => weightRows(list.filter(e => e?.weight))],
];
const ACTIVITIES = /summarizedActivities[^/]*\.json$/i;

export function isGarminZip(file) {
  try {
    const names = listZip(file).map(e => e.name);
    if (names.some(n => /(^|\/)export\.xml$/.test(n))) return false;
    return names.some(n => /(^|\/)DI[_-]CONNECT\//i.test(n) || ACTIVITIES.test(n) || /UDSFile_/.test(n) || /\.fit$/i.test(n));
  } catch {
    return false;
  }
}

// Workouts from every activity .fit in a zip, including the zips inside Garmin's zip. The export also has
// thousands of monitoring .fit files, which parseFit turns away after their first record.
function* fitWorkouts(zip, damaged) {
  for (const e of listZip(zip)) {
    if (/\.fit$/i.test(e.name)) {
      try {
        const data = readEntry(zip, e);
        if (looksLikeFit(data)) yield* parseFit(data) || [];
      } catch { damaged.push(e.name); }
    } else if (/\.zip$/i.test(e.name)) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-garmin-'));
      try {
        const inner = path.join(dir, 'inner.zip');
        fs.writeFileSync(inner, readEntry(zip, e));
        yield* fitWorkouts(inner, damaged);
      } catch { damaged.push(e.name); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  }
}

export async function importGarminExport(file, onProgress = () => {}) {
  const files = listZip(file);
  const rows = [], workouts = [], damaged = [];
  let records = 0, done = 0;
  const readJson = e => JSON.parse(readEntry(file, e).toString('utf8'));

  const jsons = files.filter(e => ACTIVITIES.test(e.name) || EXPORT_FILES.some(([re]) => re.test(e.name)));
  for (const e of jsons) {
    const doc = readJson(e);
    if (ACTIVITIES.test(e.name)) {
      const list = entries(doc).flatMap(x => x?.summarizedActivitiesExport || [x]);
      records += list.length;
      workouts.push(...list.map(a => toWorkout(a, 'export')).filter(Boolean));
    } else {
      const list = entries(doc);
      records += list.length;
      rows.push(...EXPORT_FILES.find(([re]) => re.test(e.name))[1](list));
    }
    onProgress({ bytes: ++done, total: jsons.length + 1, records });
  }

  const { days, values } = writeGarminDaily(rows);
  let added = addWorkouts(workouts, 'garmin').added;
  let batch = [], fits = 0;
  const flush = () => { added += addWorkouts(batch, 'file').added; batch = []; };
  for (const w of fitWorkouts(file, damaged)) {
    batch.push({ ...w, source: 'Garmin' });
    fits++;
    if (batch.length < 100) continue;
    flush();
    onProgress({ bytes: done, total: jsons.length + 1, records: records + fits });
    await new Promise(r => setImmediate(r)); // let the progress bar's requests through
  }
  flush();
  if (!records && !fits) throw new Error('No Garmin health data or activities found in this zip.');
  if (damaged.length) console.warn(`Garmin import: skipped ${damaged.length} unreadable files, e.g. ${damaged[0]}`);
  flagSleepOutliers();
  logImport('garmin', path.basename(file), days, values, added);
  return { records: records + fits, days, values, workouts: added, skipped: damaged.length };
}
