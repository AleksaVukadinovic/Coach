// Strength analytics over Hevy sets: muscle split, per-exercise progress, personal records,
// strength levels against bodyweight standards and monthly reports.

import { db, getSetting, setSetting, VISIBLE } from './db.js';
import { e1rm } from './hevy.js';

export const MUSCLES = ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs', 'Core'];

// First matching rule wins, so specific patterns come before general ones.
const MUSCLE_RULES = [
  [/spinning|treadmill|cycling|running|rowing machine|elliptical|stretch|walk/i, 'Cardio'],
  [/crunch|plank|sit ?up|knee raise|leg raise|ab wheel|russian twist|hollow|dead bug|\bab\b|oblique|wood ?chop/i, 'Core'],
  [/leg curl|hamstring curl|nordic|romanian|\brdl\b|stiff.?leg/i, 'Legs'],
  [/pullover \((dumbbell|barbell)\)/i, 'Chest'], // free-weight pullovers are chest-led; machine/cable ones hit the lats

  [/rear delt|reverse fly|face pull|lateral raise|front raise|upright row/i, 'Shoulders'],
  [/tricep|skullcrusher|pushdown|kickback|bench press - close grip|close grip bench|bench dip|dip machine|curl|preacher|hammer|wrist/i, 'Arms'],
  [/shoulder press|overhead press|military press|arnold|push press/i, 'Shoulders'],
  [/straight arm|pulldown|pull ?up|chin ?up|pullover|row|shrug|back extension|hyperextension|good morning|deadlift/i, 'Back'],
  [/squat|leg press|leg extension|extensions|calf|lunge|hip thrust|glute|hip abduction|hip adduction|step ?up|hack/i, 'Legs'],
  [/bench|chest|fly|pec deck|butterfly|push ?up|dip|crossover/i, 'Chest'],
];

const overrides = () => JSON.parse(getSetting('exercise_muscles', '{}'));
export function setMuscle(exercise, muscle) {
  const o = overrides();
  if (muscle) o[exercise] = muscle; else delete o[exercise];
  setSetting('exercise_muscles', JSON.stringify(o));
}
export function muscleFor(exercise, o = overrides()) {
  if (o[exercise]) return o[exercise];
  for (const [re, m] of MUSCLE_RULES) if (re.test(exercise)) return m;
  return 'Other';
}

// ---------- sessions ----------

const isWork = s => s.set_type !== 'warmup';
const oneRm = s => (s.reps >= 1 && s.reps <= 15 ? e1rm(s.weight_kg, s.reps) : null);

// All sessions, oldest first: [{ id, start, date, title, end, exercises: Map(name -> sets[]) }]
export function loadSessions() {
  const sessions = new Map();
  for (const s of db.prepare('SELECT id, start, end, title FROM strength_sessions ORDER BY start').all()) {
    sessions.set(s.id, { ...s, date: s.start.slice(0, 10), exercises: new Map() });
  }
  for (const x of db.prepare('SELECT * FROM strength_sets ORDER BY session_id, exercise_index, set_index').all()) {
    const s = sessions.get(x.session_id);
    if (!s) continue;
    (s.exercises.get(x.exercise) || s.exercises.set(x.exercise, []).get(x.exercise)).push(x);
  }
  return [...sessions.values()];
}

// How an exercise is measured, from what was logged
function kindOf(sets) {
  if (sets.some(s => s.weight_kg > 0 && s.reps > 0)) return 'weight';
  if (sets.some(s => s.reps > 0)) return 'reps';
  if (sets.some(s => s.duration_s > 0)) return 'duration';
  return 'other';
}

function sessionMetrics(sets) {
  const work = sets.filter(isWork);
  const max = f => { let m = null; for (const s of work) { const v = f(s); if (v != null && v > 0 && (m == null || v > m)) m = v; } return m; };
  const sum = f => work.reduce((a, s) => a + (f(s) || 0), 0);
  return {
    sets: work.length,
    heaviest: max(s => (s.reps > 0 ? s.weight_kg : null)),
    e1rm: max(oneRm),
    best_set_volume: max(s => (s.weight_kg || 0) * (s.reps || 0)),
    session_volume: sum(s => (s.weight_kg || 0) * (s.reps || 0)),
    total_reps: sum(s => s.reps),
    most_reps: max(s => s.reps),
    best_duration: max(s => s.duration_s),
    total_duration: sum(s => s.duration_s),
  };
}

// Records tracked per kind of exercise
const RECORDS = {
  weight: [['heaviest', 'Heaviest weight', 'kg'], ['e1rm', 'Best 1RM (est.)', 'kg'], ['best_set_volume', 'Best set volume', 'kg']],
  reps: [['most_reps', 'Most reps', 'reps'], ['total_reps', 'Most reps in a session', 'reps']],
  duration: [['best_duration', 'Longest set', 's']],
  other: [],
};

// Per-exercise history, records and PR events, computed in one chronological pass
export function analyse(sessions = loadSessions()) {
  const o = overrides();
  const ex = new Map();
  for (const s of sessions) {
    for (const [name, sets] of s.exercises) {
      let e = ex.get(name);
      if (!e) ex.set(name, (e = { name, muscle: muscleFor(name, o), allSets: [], history: [], best: {}, prs: [] }));
      e.allSets.push(...sets);
      e.history.push({ session: s.id, date: s.date, start: s.start, title: s.title, ...sessionMetrics(sets), detail: sets });
    }
  }
  for (const e of ex.values()) {
    e.kind = kindOf(e.allSets);
    delete e.allSets;
    for (const h of e.history) {
      for (const [key, label, unit] of RECORDS[e.kind]) {
        const v = h[key];
        if (v == null || v <= 0) continue;
        const prev = e.best[key];
        if (!prev || v > prev.value + 1e-9) {
          // The very first session sets a baseline rather than a PR
          if (prev) e.prs.push({ exercise: e.name, key, label, unit, value: v, previous: prev.value, date: h.date, start: h.start });
          e.best[key] = { value: v, date: h.date };
        }
      }
    }
    e.sessions = e.history.length;
    e.first = e.history[0]?.date;
    e.last = e.history.at(-1)?.date;
  }
  return ex;
}

// ---------- strength standards ----------
// 1RM as a multiple of bodyweight for Beginner / Novice / Intermediate / Advanced / Elite,
// i.e. roughly stronger than 5 / 20 / 50 / 80 / 95 % of people who lift. Male values at 80 kg;
// these are approximations of widely published standards, not a statistical dataset.
const STANDARDS = [
  { re: /^bench press \(barbell\)$/i, lift: 'Bench press', r: [0.5, 0.75, 1.25, 1.75, 2.0], upper: true },
  { re: /^incline bench press \(barbell\)$/i, lift: 'Incline bench press', r: [0.5, 0.7, 1.0, 1.4, 1.75], upper: true },
  { re: /^squat \(barbell\)$/i, lift: 'Squat', r: [0.75, 1.25, 1.5, 2.25, 2.75] },
  { re: /^deadlift \(barbell\)$/i, lift: 'Deadlift', r: [1.0, 1.5, 2.0, 2.5, 3.0] },
  { re: /^overhead press \(barbell\)$/i, lift: 'Overhead press', r: [0.35, 0.55, 0.8, 1.1, 1.4], upper: true },
  { re: /^romanian deadlift \(barbell\)$/i, lift: 'Romanian deadlift', r: [0.5, 1.0, 1.5, 2.0, 2.5] },
  { re: /^hip thrust \(barbell\)$/i, lift: 'Hip thrust', r: [0.5, 1.0, 1.75, 2.5, 3.25] },
  { re: /^bent over row \(barbell\)$/i, lift: 'Barbell row', r: [0.5, 0.75, 1.0, 1.5, 1.75], upper: true },
  { re: /^lat pulldown \(cable\)$/i, lift: 'Lat pulldown', r: [0.5, 0.75, 1.0, 1.5, 1.75], upper: true },
  { re: /^seated cable row/i, lift: 'Seated cable row', r: [0.5, 0.75, 1.0, 1.5, 1.75], upper: true },
  { re: /^leg press \(machine\)$/i, lift: 'Leg press', r: [1.0, 1.75, 2.75, 4.0, 5.25] },
  { re: /^leg extension \(machine\)$/i, lift: 'Leg extension', r: [0.5, 0.75, 1.25, 1.75, 2.5] },
  { re: /leg curl \(machine\)$/i, lift: 'Leg curl', r: [0.4, 0.6, 0.9, 1.25, 1.65] },
  { re: /^chest press \(machine\)$/i, lift: 'Chest press', r: [0.5, 0.75, 1.25, 1.75, 2.25], upper: true },
  { re: /^seated shoulder press \(machine\)$/i, lift: 'Shoulder press (machine)', r: [0.3, 0.5, 0.8, 1.1, 1.5], upper: true },
  { re: /^shoulder press \(dumbbell\)$/i, lift: 'Dumbbell shoulder press', r: [0.15, 0.25, 0.4, 0.6, 0.8], upper: true, perHand: true },
  { re: /^bicep curl \(dumbbell\)$/i, lift: 'Dumbbell curl', r: [0.1, 0.2, 0.35, 0.5, 0.65], upper: true, perHand: true },
  { re: /^bicep curl \(barbell\)$/i, lift: 'Barbell curl', r: [0.2, 0.4, 0.6, 0.85, 1.15], upper: true },
  { re: /^lateral raise \(dumbbell\)$/i, lift: 'Dumbbell lateral raise', r: [0.05, 0.1, 0.2, 0.3, 0.45], upper: true, perHand: true },
  { re: /^shrug \(dumbbell\)$/i, lift: 'Dumbbell shrug', r: [0.25, 0.5, 0.75, 1.1, 1.5], upper: true, perHand: true },
  { re: /^triceps pushdown$/i, lift: 'Triceps pushdown', r: [0.25, 0.4, 0.65, 0.9, 1.25], upper: true },
];
export const LEVELS = ['Beginner', 'Novice', 'Intermediate', 'Advanced', 'Elite'];
const LEVEL_PCT = [5, 20, 50, 80, 95];

export function bodyProfile() {
  const w = db.prepare(`SELECT value, date FROM daily WHERE metric = 'weight' AND ${VISIBLE} ORDER BY date DESC LIMIT 1`).get();
  const dob = getSetting('profile_dob');
  let age = null;
  if (dob) {
    const d = new Date(dob + 'T12:00:00'), n = new Date();
    age = n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0);
  }
  return { bodyweight: w?.value ?? null, weighed: w?.date ?? null, age, sex: getSetting('profile_sex') };
}

// Thresholds in kg for this person: allometric bodyweight scaling (strength grows ~BW^⅔),
// a sex factor and a masters/junior age factor.
function thresholds(std, { bodyweight, age, sex }) {
  const female = sex === 'Female';
  const ref = female ? 65 : 80;
  const sexF = female ? (std.upper ? 0.6 : 0.7) : 1;
  const ageF = age == null ? 1 : age < 18 ? 0.85 : age < 40 ? 1 : Math.max(0.6, 1 - 0.0125 * (age - 39));
  const scale = ref * (bodyweight / ref) ** (2 / 3);
  return std.r.map(r => r * scale * sexF * ageF);
}

function percentile(v, th) {
  if (v <= th[0]) return Math.max(1, (v / th[0]) * LEVEL_PCT[0]);
  for (let i = 1; i < th.length; i++) {
    if (v <= th[i]) return LEVEL_PCT[i - 1] + ((v - th[i - 1]) / (th[i] - th[i - 1])) * (LEVEL_PCT[i] - LEVEL_PCT[i - 1]);
  }
  return Math.min(99, 95 + ((v - th[4]) / (th[4] - th[3])) * 4);
}

// Level for one exercise from its all-time best e1RM. The best of the last 180 days is reported
// alongside, so a dip (e.g. after an injury) is visible without lowering the level.
export function strengthLevel(e, profile = bodyProfile(), today = new Date().toLocaleDateString('sv')) {
  const std = STANDARDS.find(s => s.re.test(e.name));
  if (!std || !profile.bodyweight || e.kind !== 'weight') return null;
  const all = e.history.filter(h => h.e1rm);
  if (!all.length) return null;
  const top = list => list.reduce((a, h) => (h.e1rm > a.e1rm ? h : a));
  const best = top(all);
  const cutoff = new Date(Date.parse(today) - 180 * 864e5).toISOString().slice(0, 10);
  const recentList = all.filter(h => h.date >= cutoff);
  const recent = recentList.length ? top(recentList) : null;
  const th = thresholds(std, profile);
  const pct = percentile(best.e1rm, th);
  const idx = th.filter(t => best.e1rm >= t).length - 1; // -1 = below beginner
  return {
    exercise: e.name, lift: std.lift, perHand: !!std.perHand,
    e1rm: best.e1rm, date: best.date,
    recent: recent && { e1rm: recent.e1rm, date: recent.date }, // best of the last 6 months, null if not trained
    ratio: best.e1rm / profile.bodyweight,
    level: idx < 0 ? 'Beginner' : LEVELS[idx], next: LEVELS[idx + 1] ?? null, toNext: idx + 1 < th.length ? th[idx + 1] - best.e1rm : null,
    percentile: Math.round(pct), thresholds: th,
  };
}

// ---------- period views ----------

const inRange = (d, from, to) => d >= from && d <= to;

export function muscleSets(sessions, from, to, o = overrides()) {
  const out = Object.fromEntries([...MUSCLES, 'Other'].map(m => [m, 0]));
  for (const s of sessions) {
    if (!inRange(s.date, from, to)) continue;
    for (const [name, sets] of s.exercises) {
      const m = muscleFor(name, o);
      if (m === 'Cardio') continue;
      out[m] = (out[m] || 0) + sets.filter(isWork).length;
    }
  }
  return out;
}

export function strengthOverview({ from, to, prevFrom, prevTo }) {
  const sessions = loadSessions();
  const ex = analyse(sessions);
  const profile = bodyProfile();
  const today = new Date().toLocaleDateString('sv');

  const exercises = [...ex.values()]
    .map(e => {
      const hist = e.history.filter(h => inRange(h.date, from, to));
      return {
        name: e.name, muscle: e.muscle, kind: e.kind,
        sets: hist.reduce((a, h) => a + h.sets, 0), sessions: hist.length,
        best: e.kind === 'weight' ? e.best.e1rm?.value : e.kind === 'reps' ? e.best.most_reps?.value : e.best.best_duration?.value,
        last: e.last,
        spark: e.history.slice(-24).map(h => [h.date, e.kind === 'weight' ? h.e1rm ?? h.heaviest : e.kind === 'reps' ? h.most_reps : h.best_duration]).filter(p => p[1] != null),
      };
    })
    .filter(e => e.sessions > 0 && e.muscle !== 'Cardio')
    .sort((a, b) => b.sets - a.sets || b.sessions - a.sessions);

  const prs = [...ex.values()].flatMap(e => e.prs).filter(p => inRange(p.date, from, to)).sort((a, b) => b.start.localeCompare(a.start));
  const levels = [...ex.values()].map(e => strengthLevel(e, profile, today)).filter(Boolean).sort((a, b) => b.percentile - a.percentile);
  const unassigned = [...ex.values()].filter(e => e.muscle === 'Other').map(e => e.name);

  return {
    muscles: { cur: muscleSets(sessions, from, to), prev: prevFrom ? muscleSets(sessions, prevFrom, prevTo) : null },
    exercises, prs, levels, unassigned, profile,
    sessions: sessions.filter(s => inRange(s.date, from, to)).length,
  };
}

export function exerciseDetail(name) {
  const e = analyse().get(name);
  if (!e) return null;
  const profile = bodyProfile();
  return {
    name: e.name, muscle: e.muscle, kind: e.kind, sessions: e.sessions, first: e.first, last: e.last,
    records: RECORDS[e.kind].map(([key, label, unit]) => e.best[key] && { key, label, unit, ...e.best[key] }).filter(Boolean),
    prs: e.prs.slice().reverse(),
    history: e.history.map(({ detail, ...h }) => ({
      ...h,
      sets_detail: detail.map(s => ({ type: s.set_type, weight_kg: s.weight_kg, reps: s.reps, duration_s: s.duration_s, rpe: s.rpe })),
    })),
    level: strengthLevel(e, profile),
    profile,
    muscles: [...MUSCLES, 'Other'],
  };
}

// ---------- monthly report ----------

const monthBounds = month => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [`${month}-01`, `${month}-${String(last).padStart(2, '0')}`];
};
const prevMonth = month => {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

function monthTotals(sessions, workouts, from, to) {
  const ss = sessions.filter(s => inRange(s.date, from, to));
  let sets = 0, reps = 0, volume = 0;
  for (const s of ss) for (const list of s.exercises.values()) for (const x of list.filter(isWork)) {
    sets++; reps += x.reps || 0; volume += (x.weight_kg || 0) * (x.reps || 0);
  }
  const ws = workouts.filter(w => inRange(w.date, from, to));
  return {
    workouts: ws.length,
    strength_sessions: ss.length,
    hours: ws.reduce((a, w) => a + (w.duration_min || 0), 0) / 60,
    sets, reps, volume,
    active_days: new Set(ws.map(w => w.date)).size,
  };
}

function dailyAverages(from, to, metrics) {
  const rows = db.prepare(`SELECT metric, AVG(value) v, COUNT(*) n FROM daily WHERE date BETWEEN ? AND ? AND ${VISIBLE} AND metric IN (${metrics.map(() => '?').join(',')}) GROUP BY metric`).all(from, to, ...metrics);
  return Object.fromEntries(rows.map(r => [r.metric, r.v]));
}

export function reportMonths() {
  const rows = db.prepare("SELECT DISTINCT substr(date, 1, 7) m FROM workouts UNION SELECT DISTINCT substr(start, 1, 7) FROM strength_sessions ORDER BY m DESC").all();
  return rows.map(r => r.m);
}

export function monthlyReport(month, ctx = null) {
  const sessions = ctx?.sessions ?? loadSessions();
  const ex = ctx?.ex ?? analyse(sessions);
  const workouts = ctx?.workouts ?? db.prepare('SELECT id, date, start, type, title, duration_min FROM workouts ORDER BY start').all();
  const [from, to] = monthBounds(month);
  const pm = prevMonth(month);
  const [pFrom, pTo] = monthBounds(pm);

  const cur = monthTotals(sessions, workouts, from, to);
  const prev = monthTotals(sessions, workouts, pFrom, pTo);
  const prs = [...ex.values()].flatMap(e => e.prs).filter(p => inRange(p.date, from, to)).sort((a, b) => a.start.localeCompare(b.start));
  cur.prs = prs.length;
  prev.prs = [...ex.values()].flatMap(e => e.prs).filter(p => inRange(p.date, pFrom, pTo)).length;

  const days = {};
  for (const w of workouts.filter(w => inRange(w.date, from, to))) {
    const d = (days[w.date] ||= { strength: false, other: [] });
    if (/strength|functional/i.test(w.type)) d.strength = true; else d.other.push(w.type);
  }
  for (const s of sessions.filter(s => inRange(s.date, from, to))) (days[s.date] ||= { strength: false, other: [] }).strength = true;

  const top = [...ex.values()].map(e => {
    const h = e.history.filter(x => inRange(x.date, from, to));
    if (!h.length || e.muscle === 'Cardio') return null;
    const best = e.kind === 'weight' ? Math.max(...h.map(x => x.e1rm || 0)) || null : null;
    const before = e.history.filter(x => x.date < from && x.e1rm).map(x => x.e1rm);
    return { name: e.name, muscle: e.muscle, sets: h.reduce((a, x) => a + x.sets, 0), sessions: h.length, best_e1rm: best, prior_best_e1rm: before.length ? Math.max(...before) : null };
  }).filter(Boolean).sort((a, b) => b.sets - a.sets).slice(0, 8);

  const body = ['sleep_total', 'resting_hr', 'hrv', 'steps', 'active_energy'];
  const weights = db.prepare(`SELECT date, value FROM daily WHERE metric = 'weight' AND date BETWEEN ? AND ? AND ${VISIBLE} ORDER BY date`).all(from, to);

  return {
    month, prevMonth: pm, from, to,
    totals: cur, prevTotals: prev,
    muscles: muscleSets(sessions, from, to), prevMuscles: muscleSets(sessions, pFrom, pTo),
    days, top, prs,
    health: dailyAverages(from, to, body), prevHealth: dailyAverages(pFrom, pTo, body),
    weight: weights.length ? { start: weights[0], end: weights.at(-1), readings: weights.length } : null,
    months: ctx ? undefined : reportMonths(),
  };
}

// Shared context so the exporter can build several monthly reports cheaply
export function reportContext() {
  const sessions = loadSessions();
  return { sessions, ex: analyse(sessions), workouts: db.prepare('SELECT id, date, start, type, title, duration_min FROM workouts ORDER BY start').all() };
}
