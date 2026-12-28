// Turns the database into plain files a language model can read: one Markdown digest plus full-history CSVs.

import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, getSetting, VISIBLE, journalByDate } from './db.js';
import { METRICS, METRIC_BY_KEY } from './metrics.js';
import { groupExercises, e1rm } from './hevy.js';
import { MUSCLES, muscleSets, reportContext, monthlyReport, reportMonths, strengthLevel, bodyProfile } from './strength.js';
import { readinessSeries } from './readiness.js';
import { computeInsights } from './insights.js';
import { goalProgress } from './records.js';
import { trainingLoad } from './load.js';

export const EXPORT_DIR = path.join(DATA_DIR, 'export');

// Columns used in the weekly / monthly tables (the daily tables include everything)
const CORE = ['steps', 'active_energy', 'exercise_min', 'distance', 'sleep_total', 'sleep_deep', 'sleep_rem', 'resting_hr', 'hrv', 'hrv_rmssd', 'body_battery', 'stress', 'vo2max', 'weight', 'body_fat', 'calories_in', 'protein'];

export const today = () => new Date().toLocaleDateString('sv'); // YYYY-MM-DD in local time
export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekStart(date) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return addDays(date, -((day + 6) % 7));
}
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const weekday = date => WEEKDAY[new Date(date + 'T00:00:00Z').getUTCDay()];

function fmt(metric, v) {
  if (v == null || !Number.isFinite(v)) return '';
  return v.toFixed(METRIC_BY_KEY[metric]?.decimals ?? 1);
}
const cell = s => String(s ?? '').replace(/\|/g, '/').replace(/\n+/g, ' ');

function table(header, rows) {
  return [
    `| ${header.map(cell).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map(r => `| ${r.map(cell).join(' | ')} |`),
  ].join('\n');
}

// Map(date -> {metric: value})
function loadDays(from = '0000-00-00', to = '9999-99-99') {
  const days = new Map();
  for (const r of db.prepare(`SELECT date, metric, value FROM daily WHERE date BETWEEN ? AND ? AND ${VISIBLE} ORDER BY date`).all(from, to)) {
    let d = days.get(r.date);
    if (!d) days.set(r.date, (d = {}));
    d[r.metric] = r.value;
  }
  return days;
}

function mean(days, metric, from, to) {
  let s = 0, n = 0;
  for (const [date, d] of days) {
    if (date < from || date > to) continue;
    const v = d[metric];
    if (v != null) { s += v; n++; }
  }
  return n ? s / n : null;
}

function groupBy(days, keyFn, metrics) {
  const groups = new Map();
  for (const [date, d] of days) {
    const k = keyFn(date);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = {}));
    for (const m of metrics) {
      const v = d[m];
      if (v == null) continue;
      (g[m] ||= { s: 0, n: 0 });
      g[m].s += v;
      g[m].n++;
    }
  }
  return groups;
}

function workoutTotals(workouts, keyFn) {
  const out = new Map();
  for (const w of workouts) {
    const k = keyFn(w.date);
    const t = out.get(k) || { n: 0, min: 0 };
    t.n++;
    t.min += w.duration_min || 0;
    out.set(k, t);
  }
  return out;
}

const presentMetrics = (days, candidates = METRICS.map(m => m.key)) =>
  candidates.filter(k => [...days.values()].some(d => d[k] != null));

const colLabel = k => `${METRIC_BY_KEY[k].label} (${METRIC_BY_KEY[k].unit})`;

export function buildMarkdown({ dailyDays = 30, weeks = 26, workoutDays = 90 } = {}) {
  const range = db.prepare('SELECT MIN(date) first, MAX(date) last, COUNT(DISTINCT date) n FROM daily').get();
  const lines = [];
  const now = new Date();
  lines.push('# Personal health log (Apple Health)');
  lines.push('');
  if (!range.last) {
    lines.push('_No data imported yet._');
    return lines.join('\n');
  }
  const anchor = range.last < today() ? range.last : today();
  const all = loadDays();
  const workouts = db.prepare('SELECT * FROM workouts ORDER BY start').all();
  const lastExport = db.prepare("SELECT at FROM imports WHERE kind = 'export' ORDER BY at DESC LIMIT 1").get()?.at;
  const lastSync = db.prepare("SELECT at FROM imports WHERE kind = 'sync' ORDER BY at DESC LIMIT 1").get()?.at;

  lines.push(`Generated ${now.toLocaleString('sv')} local time. Data covers ${range.first} → ${range.last} (${range.n} days with data, ${workouts.length} workouts).`);
  lines.push(`Last Apple Health export import: ${lastExport ? lastExport.slice(0, 16).replace('T', ' ') + ' UTC' : 'never'}. Last live sync: ${lastSync ? lastSync.slice(0, 16).replace('T', ' ') + ' UTC' : 'never'}.`);
  lines.push('');
  lines.push('## How to read this');
  lines.push('- Each daily value is for one local calendar day. Totals (steps, energy, exercise, distance, food) are full-day sums; rates (heart rate, HRV, SpO₂) are daily means; body measurements are the last reading of the day.');
  lines.push('- Sleep is attributed to the date you woke up and counts staged sleep only (deep + core + REM); unstaged time from taking the watch off is ignored. Nights that cannot be real (under 3 h, over 14 h, or far off the surrounding nights) are excluded, so a missing night means no reliable data, not no sleep.');
  lines.push('- Weekly, monthly and period columns are **averages per day over days that have data**, not sums. Blank = no data.');
  lines.push(`- Rolling periods end on ${anchor}.`);
  lines.push('');

  const goals = getSetting('goals', '').trim();
  lines.push('## Goals & context (written by me)');
  lines.push(goals || '_Not set._');
  lines.push('');

  lines.push(...dailyGoalsSection());
  lines.push(...profileSection(all));
  lines.push(...readinessSection(anchor));
  lines.push(...loadSection(anchor));
  lines.push(...insightsSection());

  // Overview (body measurements are covered by the profile section)
  const present = presentMetrics(all, METRICS.filter(m => m.category !== 'body').map(m => m.key));
  const p = (n, offset = 0) => [addDays(anchor, -(n * (offset + 1)) + 1), addDays(anchor, -n * offset)];
  const overview = present.map(k => {
    const [a7, b7] = p(7), [c7, d7] = p(7, 1), [a30, b30] = p(30), [c30, d30] = p(30, 1), [a90, b90] = p(90), [a365, b365] = p(365);
    const count = [...all.values()].filter(d => d[k] != null).length;
    return [METRIC_BY_KEY[k].label, METRIC_BY_KEY[k].unit,
      fmt(k, mean(all, k, a7, b7)), fmt(k, mean(all, k, c7, d7)),
      fmt(k, mean(all, k, a30, b30)), fmt(k, mean(all, k, c30, d30)),
      fmt(k, mean(all, k, a90, b90)), fmt(k, mean(all, k, a365, b365)),
      fmt(k, mean(all, k, '0000', '9999')), count];
  });
  lines.push('## Overview (daily averages)');
  lines.push(table(['Metric', 'Unit', 'Last 7d', 'Prev 7d', 'Last 30d', 'Prev 30d', 'Last 90d', 'Last 365d', 'All time', 'Days w/ data'], overview));
  lines.push('');

  // Daily detail
  const journal = journalByDate();
  const dFrom = addDays(anchor, -dailyDays + 1);
  const recent = new Map([...all].filter(([d]) => d >= dFrom && d <= anchor));
  const dCols = presentMetrics(recent);
  const wByDate = new Map();
  for (const w of workouts) if (w.date >= dFrom) (wByDate.get(w.date) || wByDate.set(w.date, []).get(w.date)).push(w);
  const dRows = [];
  for (let d = anchor; d >= dFrom; d = addDays(d, -1)) {
    const v = recent.get(d) || {};
    const ws = (wByDate.get(d) || []).map(w => `${w.type} ${Math.round(w.duration_min || 0)}min`).join(', ');
    dRows.push([d, weekday(d), ...dCols.map(k => fmt(k, v[k])), ws, journal.get(d) || '']);
  }
  lines.push(`## Daily — last ${dailyDays} days (newest first)`);
  lines.push(table(['Date', 'Day', ...dCols.map(colLabel), 'Workouts', 'Journal'], dRows));
  lines.push('');

  // Weekly
  const coreCols = presentMetrics(all, CORE);
  const wFrom = weekStart(addDays(anchor, -(weeks - 1) * 7));
  const weekDays = new Map([...all].filter(([d]) => d >= wFrom));
  const wGroups = groupBy(weekDays, weekStart, coreCols);
  const wWork = workoutTotals(workouts.filter(w => w.date >= wFrom), weekStart);
  const wRows = [...wGroups.keys()].sort().reverse().map(k => {
    const g = wGroups.get(k), t = wWork.get(k);
    return [k, ...coreCols.map(m => fmt(m, g[m] ? g[m].s / g[m].n : null)), t ? `${t.n} / ${Math.round(t.min)}` : ''];
  });
  lines.push(`## Weekly averages — last ${weeks} weeks (week starts Monday, newest first)`);
  lines.push(table(['Week of', ...coreCols.map(colLabel), 'Workouts (count / min)'], wRows));
  lines.push('');

  // Monthly
  const mGroups = groupBy(all, d => d.slice(0, 7), coreCols);
  const mWork = workoutTotals(workouts, d => d.slice(0, 7));
  const mRows = [...mGroups.keys()].sort().reverse().map(k => {
    const g = mGroups.get(k), t = mWork.get(k);
    return [k, ...coreCols.map(m => fmt(m, g[m] ? g[m].s / g[m].n : null)), t ? `${t.n} / ${Math.round(t.min)}` : ''];
  });
  lines.push('## Monthly averages — full history (newest first)');
  lines.push(table(['Month', ...coreCols.map(colLabel), 'Workouts (count / min)'], mRows));
  lines.push('');

  // Workouts
  const woFrom = addDays(anchor, -workoutDays + 1);
  const woRows = workouts.filter(w => w.date >= woFrom).reverse().map(w => [
    w.start.slice(0, 16), w.type, w.title ?? '', w.duration_min?.toFixed(0) ?? '', w.distance_km?.toFixed(2) ?? '',
    w.energy_kcal?.toFixed(0) ?? '', w.avg_hr?.toFixed(0) ?? '', w.max_hr?.toFixed(0) ?? '', ...workoutExtras(w),
  ]);
  lines.push(`## Workouts — last ${workoutDays} days`);
  lines.push(woRows.length ? table(['Start', 'Type', 'Title', 'Duration (min)', 'Distance (km)', 'Active energy (kcal)', 'Avg HR', 'Max HR', 'Pace (min/km)', 'Elev. gain (m)', 'Effort (1–10)', 'Weather', 'Time in HR zones 1–5 (min)'], woRows) : '_None._');
  lines.push('');

  lines.push(...strengthSection(anchor, { sessionDays: Math.max(dailyDays, 30) }));

  // Workout mix by type, last 365 days
  const yFrom = addDays(anchor, -364);
  const mix = new Map();
  for (const w of workouts) {
    if (w.date < yFrom) continue;
    const t = mix.get(w.type) || { n: 0, min: 0, km: 0 };
    t.n++; t.min += w.duration_min || 0; t.km += w.distance_km || 0;
    mix.set(w.type, t);
  }
  if (mix.size) {
    lines.push('## Workout mix — last 365 days');
    lines.push(table(['Type', 'Sessions', 'Total hours', 'Total km'],
      [...mix].sort((a, b) => b[1].n - a[1].n).map(([t, v]) => [t, v.n, (v.min / 60).toFixed(1), v.km ? v.km.toFixed(1) : ''])));
    lines.push('');
  }

  // Journal: every entry from the last year, ranges shown as periods (they're also spread over the daily table above)
  const entries = db.prepare('SELECT start, end, tag, text FROM journal_entries WHERE end >= ? ORDER BY start DESC').all(addDays(anchor, -365));
  if (entries.length) {
    lines.push('## Journal — last year (newest first)');
    lines.push('Multi-day entries are periods (e.g. travel or illness); expect their effect on sleep, activity and training across the whole range.');
    for (const e of entries) {
      const when = e.start === e.end ? e.start : `${e.start} → ${e.end} (${Math.round((Date.parse(e.end) - Date.parse(e.start)) / 864e5) + 1} days)`;
      lines.push(`- ${when}: ${e.tag ? `**${cell(e.tag)}**${e.text ? ' — ' : ''}` : ''}${cell(e.text)}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

const kg = v => (v == null ? '' : +v.toFixed(1));

function dailyGoalsSection() {
  const { items, date } = goalProgress();
  if (!items.length || !date) return [];
  return [
    '## My daily goals',
    table(['Goal', 'Target', `Latest (${date})`, 'Days hit, last 7', 'Current streak (days)', 'Best streak (days)'],
      items.map(i => [i.label, `≥ ${i.target} ${i.unit}`, i.value == null ? '—' : fmt(i.key, i.value), i.week.filter(d => d.value >= i.target).length, i.current, i.longest])),
    '',
  ];
}

function loadSection(anchor) {
  const c = trainingLoad('0000-00-00', anchor).current;
  if (!c) return [];
  return [
    '## Training load',
    `Minutes weighted by heart-rate intensity. Last 7 days: ${c.week}; usual week (last 28 days): ${c.usual}; ratio ${c.ratio} (${c.label.toLowerCase()}). A rough guide to how fast training is changing, not an injury predictor.`,
    '',
  ];
}

// Daily readiness for the last two weeks, with what drove it
function readinessSection(anchor) {
  const days = readinessSeries(addDays(anchor, -13), anchor);
  if (!days.length) return [];
  const part = (p, dec) => (p ? `${p.value.toFixed(dec)} (usual ${p.baseline.toFixed(dec)})` : '—');
  return [
    '## Readiness — last 14 days',
    'Score 1–100 from HRV, resting heart rate and sleep compared with my own previous 30 days (65 ≈ a normal day for me). 80+ ready to push, 60–79 good to train, 45–59 take it easier, under 45 prioritise recovery.',
    table(['Date', 'Score', 'Level', 'HRV (ms)', 'Resting HR (bpm)', 'Sleep (h)', 'Day before'],
      days.slice().reverse().map(d => [d.date, d.score, d.level, part(d.parts.hrv, 0), part(d.parts.rhr, 0), part(d.parts.sleep, 1),
        d.yesterday ? `${d.yesterday.what} (${d.yesterday.minutes} min)` : 'rest'])),
    '',
  ];
}

// Auto-detected patterns, with how much data backs each
function insightsSection() {
  const list = computeInsights();
  if (!list.length) return [];
  return [
    '## Patterns in my data (auto-detected)',
    'Each compares groups of my own days; correlation, not proof of cause. Confidence reflects the smaller group size (solid 20+, moderate 10+, early under 10).',
    ...list.map(i => `- **${i.title}** (${i.confidence}) — ${i.text}`),
    '',
  ];
}

// Fitness-app detail for a workout row: pace, elevation, effort, weather and heart-rate zones
function workoutExtras(w) {
  const d = w.details ? JSON.parse(w.details) : {};
  const paced = !/cycl|bik/i.test(w.type) && w.distance_km > 0.2 && w.duration_min;
  const pace = paced ? (() => { const s = (w.duration_min * 60) / w.distance_km; return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`; })() : '';
  const weather = [d.temp_c != null ? `${d.temp_c}°C` : '', d.humidity_pct != null ? `${d.humidity_pct}%` : '', d.indoor === true ? 'indoor' : ''].filter(Boolean).join(' ');
  const zones = d.hr_zones?.length ? d.hr_zones.map(z => Math.round(z.minutes)).join(' / ') : '';
  return [pace, d.elevation_m ?? '', d.effort != null ? `${d.effort}${d.effort_estimated ? ' (est.)' : ''}` : '', weather, zones];
}


const ageFrom = dob => {
  const d = new Date(dob + 'T12:00:00'), n = new Date();
  return n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0);
};

// Who I am plus every body measurement – these are sparse, so all readings are listed
function profileSection(all) {
  const lines = ['## Profile & body measurements'];
  const dob = getSetting('profile_dob'), sex = getSetting('profile_sex');
  const body = METRICS.filter(m => m.category === 'body');
  const series = {};
  for (const [date, d] of all) for (const m of body) if (d[m.key] != null) (series[m.key] ||= []).push([date, d[m.key]]);
  // fat mass = weight × body fat on days with both
  for (const [date, d] of all) if (d.weight != null && d.body_fat != null) (series.fat_mass ||= []).push([date, d.weight * d.body_fat / 100]);
  const height = series.height?.at(-1)?.[1];
  if (!series.bmi && height && series.weight) series.bmi = series.weight.map(([dt, w]) => [dt, w / (height / 100) ** 2]);

  const facts = [];
  if (sex) facts.push(`Sex: ${sex}`);
  if (dob) facts.push(`Age: ${ageFrom(dob)} (born ${dob})`);
  if (height) facts.push(`Height: ${height.toFixed(0)} cm`);
  lines.push(facts.join(' · ') || '_No profile details in Apple Health._');
  lines.push('');

  const defs = [...body.filter(m => m.key !== 'height'), { key: 'fat_mass', label: 'Fat mass (weight × body fat)', unit: 'kg', decimals: 1 }];
  defs.splice(3, 0, defs.pop()); // fat mass right after lean mass
  const before = (pts, date, days) => [...pts].reverse().find(p => p[0] <= addDays(date, -days));
  const rows = defs.filter(m => series[m.key]?.length).map(m => {
    const pts = series[m.key], [lastDate, lastV] = pts[pts.length - 1];
    const f = v => (v == null ? '' : v.toFixed(m.decimals ?? 1));
    const b = days => { const p = before(pts, lastDate, days); return p ? `${f(p[1])} (${p[0]})` : ''; };
    return [m.label, m.unit, f(lastV), lastDate, b(30), b(90), b(365), `${f(pts[0][1])} (${pts[0][0]})`, pts.length];
  });
  if (!rows.length) { lines.push('_No body measurements recorded._', ''); return lines; }
  lines.push(table(['Measurement', 'Unit', 'Latest', 'Date', '≥30d before latest', '≥90d before latest', '≥1y before latest', 'First reading', 'Readings'], rows));
  // Measurement goals set in the Profile page
  const goals = JSON.parse(getSetting('measurement_goals', '{}'));
  const goalRows = Object.entries(goals).map(([k, g]) => {
    const m = defs.find(d => d.key === k) || METRIC_BY_KEY[k];
    const pts = series[k];
    if (!m || !pts?.length) return null;
    const cur = pts[pts.length - 1][1];
    const left = g.target - cur;
    const weeks = g.by ? (Date.parse(g.by) - Date.now()) / (7 * 864e5) : null;
    const f = v => (v == null ? '' : v.toFixed(m.decimals ?? 1));
    const reached = g.start == null ? false : (g.target >= g.start ? cur >= g.target : cur <= g.target);
    return [m.label.replace(/ \(.*\)/, ''), `${f(g.target)} ${m.unit}`, g.by || '—', g.start != null ? `${f(g.start)} (${g.set_at})` : g.set_at,
      `${f(cur)} (${pts[pts.length - 1][0]})`, reached ? 'reached' : `${left > 0 ? '+' : ''}${f(left)} ${m.unit}`,
      !reached && weeks > 0 ? `${left > 0 ? '+' : ''}${(left / weeks).toFixed(2)} ${m.unit}/week` : ''];
  }).filter(Boolean);
  if (goalRows.length) {
    lines.push('', '### My measurement goals');
    lines.push(table(['Measurement', 'Target', 'By', 'Start (date set)', 'Latest', 'Still to change', 'Pace needed'], goalRows));
  }

  const hidden = db.prepare('SELECT metric, COUNT(*) n FROM hidden_readings GROUP BY metric').all();
  if (hidden.length) {
    const names = hidden.map(h => `${METRIC_BY_KEY[h.metric]?.label ?? h.metric} ×${h.n}`).join(', ');
    lines.push('', `_Readings I marked as erroneous (e.g. bad scale weigh-ins) are excluded everywhere in this file: ${names}._`);
  }
  lines.push('');

  const cols = defs.filter(m => series[m.key]?.length);
  const byDate = new Map();
  for (const m of cols) for (const [d, v] of series[m.key]) (byDate.get(d) || byDate.set(d, {}).get(d))[m.key] = v;
  const dates = [...byDate.keys()].sort().reverse().slice(0, 100);
  lines.push(`### Measurement log (newest first${byDate.size > 100 ? ', last 100 dates' : ''})`);
  lines.push(table(['Date', ...cols.map(m => `${m.label.replace(/ \(.*\)/, '')}${m.unit ? ` (${m.unit})` : ''}`)],
    dates.map(d => [d, ...cols.map(m => byDate.get(d)[m.key]?.toFixed(m.decimals ?? 1) ?? '')])));
  lines.push('');
  return lines;
}

function formatSet(s) {
  const tag = s.type && s.type !== 'normal' ? ` (${s.type})` : '';
  const rpe = s.rpe ? ` @RPE${s.rpe}` : '';
  if (s.weight_kg != null && s.reps != null) return `${kg(s.weight_kg)}×${s.reps}${rpe}${tag}`;
  if (s.reps != null) return `${s.reps} reps${rpe}${tag}`;
  if (s.duration_s != null) return `${Math.round(s.duration_s)}s${s.distance_km ? ` ${s.distance_km.toFixed(2)}km` : ''}${tag}`;
  if (s.distance_km != null) return `${s.distance_km.toFixed(2)}km${tag}`;
  return `set${tag}`;
}

// Strength sessions (Hevy) with every set, plus per-exercise progress
function strengthSection(anchor, { sessionDays }) {
  const lines = [];
  const sessions = db.prepare('SELECT * FROM strength_sessions ORDER BY start DESC').all();
  if (!sessions.length) return lines;
  const sFrom = addDays(anchor, -sessionDays + 1);
  const setsFor = db.prepare('SELECT * FROM strength_sets WHERE session_id = ? ORDER BY exercise_index, set_index');

  lines.push('## Strength training (from my lifting log)');
  lines.push('Sets are written weight(kg)×reps; warm-up sets are marked and excluded from volume and e1RM. e1RM = Epley estimate kg×(1+reps/30).');
  lines.push('');

  const recent = sessions.filter(s => s.start.slice(0, 10) >= sFrom && s.start.slice(0, 10) <= anchor);
  lines.push(`### Sessions — last ${sessionDays} days (newest first)`);
  if (!recent.length) lines.push('_None._');
  for (const s of recent) {
    const exercises = groupExercises(setsFor.all(s.id));
    const work = exercises.flatMap(e => e.sets).filter(x => x.type !== 'warmup');
    const volume = work.reduce((a, x) => a + (x.weight_kg || 0) * (x.reps || 0), 0);
    const mins = s.end ? Math.round((Date.parse(s.end.replace(' ', 'T')) - Date.parse(s.start.replace(' ', 'T'))) / 60000) : null;
    lines.push(`**${s.start} — ${cell(s.title)}**${mins ? ` · ${mins} min` : ''} · ${work.length} working sets · volume ${Math.round(volume)} kg`);
    if (s.description) lines.push(`_${cell(s.description)}_`);
    for (const e of exercises) lines.push(`- ${cell(e.name)}: ${e.sets.map(formatSet).join(', ')}${e.notes ? ` — note: ${cell(e.notes)}` : ''}`);
    lines.push('');
  }

  // Per-exercise progress over the last 90 days
  const from90 = addDays(anchor, -89), from30 = addDays(anchor, -29);
  const rows = db.prepare(`
    SELECT s.start, x.exercise, x.set_type, x.weight_kg, x.reps FROM strength_sets x
    JOIN strength_sessions s ON s.id = x.session_id
    WHERE substr(s.start, 1, 10) BETWEEN ? AND ?`).all(from90, anchor);
  const ex = new Map();
  for (const r of rows) {
    let e = ex.get(r.exercise);
    if (!e) ex.set(r.exercise, (e = { sessions: new Set(), last: '', sets: 0, best30: null, bestPrev: null, top: null }));
    e.sessions.add(r.start);
    if (r.start > e.last) { e.last = r.start; e.top = null; }
    if (r.set_type === 'warmup') continue;
    e.sets++;
    const est = e1rm(r.weight_kg, r.reps);
    if (est != null) {
      if (r.start.slice(0, 10) >= from30) e.best30 = Math.max(e.best30 ?? 0, est);
      else e.bestPrev = Math.max(e.bestPrev ?? 0, est);
    }
  }
  // Heaviest working set of each exercise's most recent session
  for (const r of rows) {
    const e = ex.get(r.exercise);
    if (r.start !== e.last || r.set_type === 'warmup' || r.weight_kg == null) continue;
    if (!e.top || r.weight_kg > e.top.weight_kg || (r.weight_kg === e.top.weight_kg && r.reps > e.top.reps)) e.top = r;
  }
  if (ex.size) {
    lines.push('### Exercise progress — last 90 days');
    lines.push(table(['Exercise', 'Sessions', 'Working sets', 'Last done', 'Top set last session', 'Best e1RM last 30d (kg)', 'Best e1RM 31–90d ago (kg)'],
      [...ex].sort((a, b) => b[1].sessions.size - a[1].sessions.size).map(([name, e]) => [
        name, e.sessions.size, e.sets, e.last.slice(0, 10),
        e.top ? `${kg(e.top.weight_kg)}×${e.top.reps}` : '',
        e.best30 != null ? e.best30.toFixed(1) : '', e.bestPrev != null ? e.bestPrev.toFixed(1) : '',
      ])));
    lines.push('');
  }

  lines.push(...strengthStats(anchor));
  return lines;
}

// Muscle split, strength levels, recent PRs and monthly summaries
function strengthStats(anchor) {
  const lines = [];
  const ctx = reportContext();
  const { sessions, ex } = ctx;

  const cur = muscleSets(sessions, addDays(anchor, -29), anchor);
  const prev = muscleSets(sessions, addDays(anchor, -59), addDays(anchor, -30));
  const groups = [...MUSCLES, 'Other'].filter(m => cur[m] || prev[m]);
  if (groups.length) {
    lines.push('### Muscle distribution — working sets, last 30 days vs the 30 days before');
    lines.push(table(['Muscle group', 'Last 30d', 'Previous 30d'], groups.map(m => [m, cur[m] || 0, prev[m] || 0])));
    lines.push('');
  }

  const profile = bodyProfile();
  const levels = [...ex.values()].map(e => strengthLevel(e, profile)).filter(Boolean).sort((a, b) => b.percentile - a.percentile);
  if (levels.length) {
    lines.push(`### Strength level (approximate, vs ${profile.sex ? profile.sex.toLowerCase() + ' ' : ''}lifters at ${profile.bodyweight?.toFixed(1)} kg${profile.age ? `, age ${profile.age}` : ''})`);
    lines.push('From widely used bodyweight-ratio standards (Beginner/Novice/Intermediate/Advanced/Elite ≈ stronger than 5/20/50/80/95% of lifters). Level uses the all-time best estimated 1RM; the last-6-months column shows current form (e.g. after an injury or break). Dumbbell lifts are per hand; machine numbers vary by gym.');
    lines.push(table(['Exercise', 'All-time best e1RM (kg, date)', '× bodyweight', 'Level', '≈ percentile', 'Next level at (kg)', 'Best last 6 months (kg, % of best)'],
      levels.map(l => [l.exercise, `${l.e1rm.toFixed(1)} (${l.date})`, l.ratio.toFixed(2), l.level, l.percentile, l.next ? `${l.next} ${(l.e1rm + l.toNext).toFixed(0)}` : '—',
        l.recent ? `${l.recent.e1rm.toFixed(1)} (${Math.round((l.recent.e1rm / l.e1rm) * 100)}%)` : 'not trained'])));
    lines.push('');
  }

  const prs = [...ex.values()].flatMap(e => e.prs).filter(p => p.date >= addDays(anchor, -89)).sort((a, b) => b.start.localeCompare(a.start));
  if (prs.length) {
    lines.push(`### Personal records — last 90 days (${prs.length})`);
    lines.push(table(['Date', 'Exercise', 'Record', 'New', 'Previous'], prs.slice(0, 60).map(p => [
      p.date, p.exercise, p.label, `${kg(p.value)} ${p.unit}`, `${kg(p.previous)} ${p.unit}`,
    ])));
    lines.push('');
  }

  const months = reportMonths().filter(m => m <= anchor.slice(0, 7)).slice(0, 6);
  if (months.length) {
    const rows = months.map(m => {
      const r = monthlyReport(m, ctx);
      const t = r.totals;
      const top = Object.entries(r.muscles).filter(([k]) => k !== 'Other').sort((a, b) => b[1] - a[1])[0];
      return [m, t.workouts, t.strength_sessions, t.hours.toFixed(1), Math.round(t.volume), t.sets, t.reps, t.prs,
        top && top[1] ? `${top[0]} (${top[1]})` : '', r.health.sleep_total?.toFixed(1) ?? '', r.health.resting_hr?.toFixed(0) ?? '',
        r.weight ? r.weight.end.value.toFixed(1) : ''];
    });
    lines.push('### Monthly reports — last 6 months');
    lines.push(table(['Month', 'Workouts', 'Strength sessions', 'Hours', 'Volume (kg)', 'Sets', 'Reps', 'PRs', 'Most trained (sets)', 'Avg sleep (h)', 'Avg resting HR', 'Weight end (kg)'], rows));
    lines.push('');
  }
  return lines;
}

const csvCell = v => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function buildDailyCsv() {
  const all = loadDays();
  const cols = presentMetrics(all);
  const journal = journalByDate();
  const out = [['date', ...cols.map(k => `${k} [${METRIC_BY_KEY[k].unit}]`), 'journal'].join(',')];
  for (const [date, d] of all) out.push([date, ...cols.map(k => fmt(k, d[k])), csvCell(journal.get(date))].join(','));
  return out.join('\n') + '\n';
}

export function buildWorkoutsCsv() {
  const rows = db.prepare('SELECT start, end, type, title, duration_min, distance_km, energy_kcal, avg_hr, max_hr, source FROM workouts ORDER BY start').all();
  const head = ['start', 'end', 'type', 'title', 'duration_min', 'distance_km', 'active_energy_kcal', 'avg_hr', 'max_hr', 'source'];
  const out = [head.join(',')];
  for (const r of rows) {
    out.push([r.start, r.end, r.type, r.title, r.duration_min?.toFixed(1), r.distance_km?.toFixed(2), r.energy_kcal?.toFixed(0),
      r.avg_hr?.toFixed(0), r.max_hr?.toFixed(0), r.source].map(csvCell).join(','));
  }
  return out.join('\n') + '\n';
}

export function buildStrengthCsv() {
  const rows = db.prepare(`
    SELECT s.start, s.title, x.exercise_index, x.exercise, x.set_index, x.set_type, x.weight_kg, x.reps, x.rpe, x.distance_km, x.duration_s, x.exercise_notes
    FROM strength_sets x JOIN strength_sessions s ON s.id = x.session_id ORDER BY s.start, x.exercise_index, x.set_index`).all();
  const head = ['session_start', 'session_title', 'exercise_order', 'exercise', 'set', 'set_type', 'weight_kg', 'reps', 'rpe', 'distance_km', 'duration_s', 'notes'];
  const out = [head.join(',')];
  for (const r of rows) {
    out.push([r.start, r.title, r.exercise_index + 1, r.exercise, r.set_index + 1, r.set_type, r.weight_kg != null ? kg(r.weight_kg) : '',
      r.reps, r.rpe, r.distance_km, r.duration_s, r.exercise_notes].map(csvCell).join(','));
  }
  return out.join('\n') + '\n';
}

// Refreshes data/export/ so the latest files are always on disk, ready to attach to a chat.
export function writeExports() {
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  fs.writeFileSync(path.join(EXPORT_DIR, 'health_summary.md'), buildMarkdown());
  fs.writeFileSync(path.join(EXPORT_DIR, 'daily.csv'), buildDailyCsv());
  fs.writeFileSync(path.join(EXPORT_DIR, 'workouts.csv'), buildWorkoutsCsv());
  const hasStrength = db.prepare('SELECT 1 FROM strength_sets LIMIT 1').get();
  if (hasStrength) fs.writeFileSync(path.join(EXPORT_DIR, 'strength_sets.csv'), buildStrengthCsv());
}
