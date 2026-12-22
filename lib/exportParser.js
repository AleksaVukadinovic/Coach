// Parses one piece of an Apple Health export.xml. Runs in worker threads, so it must not touch the database.
// A piece is cut just before a <Record>, so no element the parser needs is ever split across two pieces.

import { METRICS_BY_HK, METRIC_BY_KEY, toCanonical, normalizeWorkoutType } from './metrics.js';
import { DayAggregator, parseTs } from './aggregate.js';
import { parseWorkoutDetails } from './workoutDetails.js';

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const decode = s => (s.includes('&') ? s.replace(/&(amp|lt|gt|quot|apos);/g, e => ENTITIES[e]) : s);

function attrs(s) {
  const out = {};
  const re = /([\w:]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(s))) out[m[1]] = m[2];
  return out;
}

// A single attribute. Records are nearly all of the file, so this avoids collecting the ones nobody reads.
function attr(tag, key) {
  const i = tag.indexOf(key);
  if (i < 0) return undefined;
  const s = i + key.length;
  return tag.slice(s, tag.indexOf('"', s));
}

// The piece is read as latin1 (far cheaper than utf8); this repairs the few values that hold other characters
const NON_ASCII = /[\x80-\xff]/;
const utf8 = s => (NON_ASCII.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s);

const sleepType = 'HKCategoryTypeIdentifierSleepAnalysis';
const hrType = 'HKQuantityTypeIdentifierHeartRate';

export function parsePiece(piece) {
  const buf = piece.toString('latin1');
  const agg = new DayAggregator();
  const workouts = [];
  const settings = {};
  const hrT = [], hrV = []; // every heart-rate sample, used to chart each workout
  const standHours = METRIC_BY_KEY.stand_hours;
  let records = 0;

  const onRecord = tag => {
    records++;
    const type = attr(tag, ' type="');
    if (type === sleepType) return agg.addSleep(attr(tag, ' value="'), attr(tag, ' startDate="'), attr(tag, ' endDate="'), decode(utf8(attr(tag, ' sourceName="') || '')));
    const metrics = METRICS_BY_HK[type];
    if (!metrics) return;
    const start = attr(tag, ' startDate="');
    const value = parseFloat(attr(tag, ' value="'));
    if (type === hrType) { hrT.push(parseTs(start)); hrV.push(value); }
    const source = utf8(attr(tag, ' sourceName="') || '');
    const date = start.slice(0, 10);
    for (const m of metrics) {
      let v;
      if (m.duration) v = (parseTs(attr(tag, ' endDate="')) - parseTs(start)) / 60000;
      else {
        const unit = attr(tag, ' unit="');
        v = toCanonical(m, value, unit === undefined ? unit : utf8(unit));
      }
      agg.add(m, date, v, source, m.agg === 'last' ? parseTs(start) : 0);
    }
  };

  const onWorkout = (a, inner) => {
    const w = {
      start: a.startDate,
      end: a.endDate,
      type: normalizeWorkoutType(a.workoutActivityType),
      source: decode(a.sourceName || ''),
      duration_min: a.duration ? toCanonical(METRIC_BY_KEY.exercise_min, parseFloat(a.duration), a.durationUnit) : null,
      distance_km: a.totalDistance ? toCanonical(METRIC_BY_KEY.distance, parseFloat(a.totalDistance), a.totalDistanceUnit) : null,
      energy_kcal: a.totalEnergyBurned ? toCanonical(METRIC_BY_KEY.active_energy, parseFloat(a.totalEnergyBurned), a.totalEnergyBurnedUnit) : null,
    };
    const brand = /<MetadataEntry key="HKWorkoutBrandName" value="([^"]*)"/.exec(inner);
    if (brand) w.title = decode(brand[1]);
    const { details, routePath } = parseWorkoutDetails(inner);
    if (Object.keys(details).length) w.details = details;
    w.routePath = routePath;
    // iOS 16+ moved totals into <WorkoutStatistics> children
    const re = /<WorkoutStatistics\b([^>]*)>/g;
    let m;
    while ((m = re.exec(inner))) {
      const s = attrs(m[1]);
      if (s.type === 'HKQuantityTypeIdentifierActiveEnergyBurned' && s.sum) w.energy_kcal ??= toCanonical(METRIC_BY_KEY.active_energy, parseFloat(s.sum), s.unit);
      else if (s.type?.startsWith('HKQuantityTypeIdentifierDistance') && s.sum) w.distance_km ??= toCanonical(METRIC_BY_KEY.distance, parseFloat(s.sum), s.unit);
      else if (s.type === 'HKQuantityTypeIdentifierHeartRate') {
        if (s.average) w.avg_hr = parseFloat(s.average);
        if (s.maximum) w.max_hr = parseFloat(s.maximum);
      }
    }
    if (w.start) workouts.push(w);
  };

  const onActivitySummary = a => {
    if (!a.dateComponents) return;
    const stand = parseFloat(a.appleStandHours);
    const anything = parseFloat(a.activeEnergyBurned) || parseFloat(a.appleExerciseTime) || stand;
    if (anything) agg.add(standHours, a.dateComponents, stand, 'summary');
  };

  // Health app profile: date of birth and biological sex
  const onMe = a => {
    const dob = a.HKCharacteristicTypeIdentifierDateOfBirth;
    const sex = a.HKCharacteristicTypeIdentifierBiologicalSex?.replace('HKBiologicalSex', '');
    if (dob) settings.profile_dob = dob;
    if (sex && sex !== 'NotSet') settings.profile_sex = sex;
  };

  let pos = 0;
  for (;;) {
    const i = buf.indexOf('<', pos);
    if (i < 0) break;
    const c = buf[i + 1];
    if (c !== 'R' && c !== 'W' && c !== 'M' && c !== 'A') { pos = i + 1; continue; }
    const j = buf.indexOf('>', i);
    if (j < 0) break;
    pos = j + 1;
    if (buf.startsWith('<Record ', i)) onRecord(buf.slice(i + 7, j));
    else if (buf.startsWith('<Workout ', i)) {
      if (buf[j - 1] === '/') onWorkout(attrs(utf8(buf.slice(i + 9, j))), '');
      else {
        const e = buf.indexOf('</Workout>', j);
        if (e < 0) break;
        onWorkout(attrs(utf8(buf.slice(i + 9, j))), utf8(buf.slice(j + 1, e)));
        pos = e + 10;
      }
    } else if (buf.startsWith('<Me ', i)) onMe(attrs(buf.slice(i + 4, j)));
    else if (buf.startsWith('<ActivitySummary ', i)) onActivitySummary(attrs(buf.slice(i + 17, j)));
  }

  return {
    records, workouts, settings,
    sums: agg.sums, stats: agg.stats, sleep: agg.sleep,
    hrT: Float64Array.from(hrT), hrV: Float32Array.from(hrV),
  };
}
