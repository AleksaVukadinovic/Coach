// Daily goals, all-time records, lifetime totals and milestones.

import { db, getSetting, setSetting, VISIBLE } from './db.js';
import { METRIC_BY_KEY } from './metrics.js';

// Metrics that can carry a daily goal, with a sensible default and the allowed range
export const GOAL_METRICS = {
  steps: { fallback: 8000, min: 500, max: 100000 },
  exercise_min: { fallback: 30, min: 5, max: 600 },
  active_energy: { fallback: 500, min: 50, max: 10000 },
  sleep_total: { fallback: 7.5, min: 4, max: 12 },
  stand_hours: { fallback: 12, min: 1, max: 24 },
  protein: { fallback: 130, min: 10, max: 500 },
  water: { fallback: 2.5, min: 0.5, max: 10 },
  mindful_min: { fallback: 10, min: 1, max: 600 },
};
const DEFAULT_GOALS = ['steps', 'exercise_min', 'sleep_total'];

export function dailyGoals() {
  const saved = getSetting('daily_goals');
  if (saved) return JSON.parse(saved);
  return Object.fromEntries(DEFAULT_GOALS.map(k => [k, GOAL_METRICS[k].fallback]));
}

export function setDailyGoals(input) {
  const out = {};
  for (const [k, v] of Object.entries(input || {})) {
    const def = GOAL_METRICS[k], n = Number(v);
    if (!def) throw Object.assign(new Error(`No daily goal for "${k}"`), { status: 400 });
    if (!(n >= def.min && n <= def.max)) throw Object.assign(new Error(`${METRIC_BY_KEY[k].label}: choose a value from ${def.min} to ${def.max}`), { status: 400 });
    out[k] = n;
  }
  setSetting('daily_goals', JSON.stringify(out));
  return out;
}

const DAY = 864e5;
const shift = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

const valuesOf = key => db.prepare(`SELECT date, value FROM daily WHERE metric = ? AND ${VISIBLE} ORDER BY date`).all(key);

// Longest and current run of consecutive calendar days meeting a target.
// The current run may end yesterday: today is often still in progress.
export function streaks(rows, target, anchor) {
  const hit = new Set(rows.filter(r => r.value >= target).map(r => r.date));
  let longest = 0, run = 0, prev = null, longestEnd = null;
  for (const d of [...hit].sort()) {
    run = prev && shift(prev, 1) === d ? run + 1 : 1;
    prev = d;
    if (run > longest) { longest = run; longestEnd = d; }
  }
  let current = 0;
  // No anchor means no data for any goal metric yet
  if (anchor) for (let d = hit.has(anchor) ? anchor : shift(anchor, -1); hit.has(d); d = shift(d, -1)) current++;
  return { current, longest, longestEnd, days: hit.size, total: rows.length };
}

// Today's progress: the latest day that has data for any goal metric
export function goalProgress() {
  const goals = dailyGoals();
  const keys = Object.keys(goals);
  if (!keys.length) return { goals, date: null, items: [], available: availableGoals() };
  const date = db.prepare(`SELECT MAX(date) d FROM daily WHERE metric IN (${keys.map(() => '?').join(',')}) AND ${VISIBLE}`).get(...keys).d;
  const items = keys.map(key => {
    const rows = valuesOf(key);
    const byDate = new Map(rows.map(r => [r.date, r.value]));
    const { label, unit, decimals } = METRIC_BY_KEY[key];
    const week = date ? Array.from({ length: 7 }, (_, i) => {
      const d = shift(date, i - 6);
      return { date: d, value: byDate.get(d) ?? null };
    }) : [];
    return { key, label, unit, decimals, target: goals[key], value: byDate.get(date) ?? null, week, ...streaks(rows, goals[key], date) };
  });
  return { goals, date, items, available: availableGoals() };
}

function availableGoals() {
  const present = new Set(db.prepare('SELECT DISTINCT metric FROM daily').all().map(r => r.metric));
  return Object.entries(GOAL_METRICS).map(([key, d]) => ({
    key, label: METRIC_BY_KEY[key].label, unit: METRIC_BY_KEY[key].unit, fallback: d.fallback, min: d.min, max: d.max, hasData: present.has(key),
  }));
}

// Day records: metric and whether the record is the highest or the lowest value
const DAY_RECORDS = [
  ['steps', 'max'], ['distance', 'max'], ['active_energy', 'max'], ['exercise_min', 'max'], ['flights', 'max'],
  ['sleep_total', 'max'], ['sleep_deep', 'max'], ['resting_hr', 'min'], ['hrv', 'max'], ['hrv_rmssd', 'max'], ['vo2max', 'max'],
];

function bestWeek(rows) {
  let best = null;
  for (let i = 0; i < rows.length; i++) {
    const from = rows[i].date, to = shift(from, 6);
    let sum = 0, n = 0;
    for (let j = i; j < rows.length && rows[j].date <= to; j++) { sum += rows[j].value; n++; }
    if (n >= 5 && (!best || sum / n > best.value)) best = { value: sum / n, from, to };
  }
  return best;
}

function milestones(label, unit, value, steps) {
  const reached = steps.filter(s => value >= s);
  const next = steps.find(s => value < s) ?? null;
  return { label, unit, value, reached: reached.length, total: steps.length, last: reached.at(-1) ?? null, next };
}

export function records() {
  const days = [];
  for (const [key, mode] of DAY_RECORDS) {
    const rows = valuesOf(key);
    if (!rows.length) continue;
    const m = METRIC_BY_KEY[key];
    const best = rows.reduce((a, r) => ((mode === 'max' ? r.value > a.value : r.value < a.value) ? r : a));
    const week = ['steps', 'exercise_min', 'sleep_total', 'active_energy'].includes(key) ? bestWeek(rows) : null;
    days.push({ key, label: m.label, unit: m.unit, decimals: m.decimals, mode, value: best.value, date: best.date, week });
  }

  const workouts = db.prepare('SELECT id, date, type, title, duration_min, distance_km, energy_kcal FROM workouts').all();
  const top = (label, field, unit, decimals, filter = () => true) => {
    const best = workouts.filter(w => w[field] > 0 && filter(w)).sort((a, b) => b[field] - a[field])[0];
    return best ? { label, unit, decimals, value: best[field], date: best.date, id: best.id, name: best.title || best.type } : null;
  };
  const is = re => w => re.test(w.type);
  const workoutRecords = [
    top('Longest workout', 'duration_min', 'min', 0),
    top('Most active energy', 'energy_kcal', 'kcal', 0),
    top('Longest run', 'distance_km', 'km', 2, is(/run/i)),
    top('Longest walk', 'distance_km', 'km', 2, is(/walk|hik/i)),
    top('Longest ride', 'distance_km', 'km', 2, is(/cycl|bik/i)),
    top('Longest swim', 'distance_km', 'km', 2, is(/swim/i)),
  ].filter(Boolean);

  const sum = key => db.prepare(`SELECT COALESCE(SUM(value), 0) v FROM daily WHERE metric = ? AND ${VISIBLE}`).get(key).v;
  const hours = workouts.reduce((a, w) => a + (w.duration_min || 0), 0) / 60;
  const lifted = db.prepare("SELECT COALESCE(SUM(weight_kg * reps), 0) v FROM strength_sets WHERE COALESCE(set_type, '') != 'warmup'").get().v;
  const totals = [
    milestones('Steps walked', 'steps', sum('steps'), [1e5, 5e5, 1e6, 2.5e6, 5e6, 1e7, 2.5e7, 5e7]),
    milestones('Distance on foot', 'km', sum('distance'), [100, 500, 1000, 2500, 5000, 10000, 20000, 40075]),
    milestones('Workouts logged', '', workouts.length, [10, 50, 100, 250, 500, 1000, 2500]),
    milestones('Hours trained', 'h', hours, [10, 50, 100, 250, 500, 1000, 2500]),
    milestones('Weight lifted', 't', lifted / 1000, [10, 50, 100, 500, 1000, 2500, 5000]),
  ].filter(t => t.value > 0);

  const goals = dailyGoals();
  const last = db.prepare('SELECT MAX(date) d FROM daily').get().d;
  const streakList = Object.entries(goals).map(([key, target]) => {
    const rows = valuesOf(key);
    if (!rows.length) return null;
    const m = METRIC_BY_KEY[key];
    return { key, label: m.label, unit: m.unit, decimals: m.decimals, target, ...streaks(rows, target, last) };
  }).filter(Boolean);

  return { days, workouts: workoutRecords, totals, streaks: streakList };
}
