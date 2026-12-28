// Plain-language patterns found in your own data. Every insight compares two groups of days
// (or two periods) and is only shown when both groups are big enough and the difference is
// meaningful. These are correlations in one person's history, not proof of cause.

import { db, VISIBLE } from './db.js';
import { loadSessions, analyse } from './strength.js';
import { readinessSeries } from './readiness.js';

const DAY = 864e5;
const shift = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const mean = vs => vs.reduce((a, v) => a + v, 0) / vs.length;
const MIN_N = 5;
const MIN_SLEEP_GAP = 0.5; // hours between the "short" and "long" sleep groups, or the comparison means little
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const fmt = (v, d = 0) => v.toFixed(d);
const pct = (a, b) => ((a - b) / b) * 100;

function loadDaily(metrics) {
  const rows = db.prepare(`SELECT date, metric, value FROM daily WHERE metric IN (${metrics.map(() => '?').join(',')}) AND ${VISIBLE}`).all(...metrics);
  const out = Object.fromEntries(metrics.map(m => [m, new Map()]));
  for (const r of rows) out[r.metric].set(r.date, r.value);
  return out;
}

// Lowest and highest third of a set of values
function terciles(vs) {
  const s = [...vs].sort((a, b) => a - b);
  return [s[Math.floor(s.length / 3)], s[Math.floor((2 * s.length) / 3)]];
}

export function computeInsights() {
  const D = loadDaily(['sleep_total', 'hrv', 'hrv_rmssd', 'resting_hr', 'steps']);
  // The two kinds of HRV can't be mixed, so use whichever has more history
  if (D.hrv_rmssd.size > D.hrv.size) D.hrv = D.hrv_rmssd;
  const workouts = db.prepare('SELECT date, start, type, duration_min FROM workouts').all();
  const trainingDays = new Set(workouts.map(w => w.date));
  const out = [];
  const add = (i) => out.push(i);

  // --- Sleep → next-morning recovery ---
  const nights = [...D.sleep_total].filter(([, v]) => v >= 3);
  if (nights.length >= 3 * MIN_N) {
    const [lo, hi] = terciles(nights.map(([, v]) => v));
    if (hi - lo < MIN_SLEEP_GAP) return finish(out);
    const short = nights.filter(([, v]) => v <= lo), long = nights.filter(([, v]) => v >= hi);
    for (const [metric, label, unit, better] of [['hrv', 'HRV', 'ms', 1], ['resting_hr', 'resting heart rate', 'bpm', -1]]) {
      const a = short.map(([d]) => D[metric].get(d)).filter(v => v != null);
      const b = long.map(([d]) => D[metric].get(d)).filter(v => v != null);
      if (a.length < MIN_N || b.length < MIN_N) continue;
      const ma = mean(a), mb = mean(b);
      const diff = metric === 'hrv' ? pct(ma, mb) : ma - mb;
      if (metric === 'hrv' ? Math.abs(diff) < 6 : Math.abs(diff) < 1.5) continue;
      const worse = better * (ma - mb) < 0;
      add({
        id: `sleep-${metric}`, category: 'Sleep & recovery', good: null,
        title: `Short sleep ${worse ? 'costs you' : "doesn't hurt"} ${label}`,
        text: metric === 'hrv'
          ? `After your shortest nights (${fmt(lo, 1)} h or less), HRV is ${fmt(Math.abs(diff))}% ${ma < mb ? 'lower' : 'higher'} than after your longest (${fmt(hi, 1)} h+): ${fmt(ma)} vs ${fmt(mb)} ms.`
          : `After your shortest nights (${fmt(lo, 1)} h or less), resting heart rate is ${fmt(Math.abs(diff), 1)} bpm ${ma > mb ? 'higher' : 'lower'} than after your longest (${fmt(hi, 1)} h+): ${fmt(ma)} vs ${fmt(mb)} bpm.`,
        weight: metric === 'hrv' ? Math.abs(diff) / 10 : Math.abs(diff) / 3,
        n: [a.length, b.length], groups: ['short nights', 'long nights'],
      });
    }
  }

  // --- Sleep → strength performance (volume vs. your usual for the same workout) ---
  const sessions = loadSessions();
  const volOf = s => { let v = 0; for (const sets of s.exercises.values()) for (const x of sets) if (x.set_type !== 'warmup') v += (x.weight_kg || 0) * (x.reps || 0); return v; };
  const byTitle = new Map();
  for (const s of sessions) { const k = (s.title || '').trim().toLowerCase(); (byTitle.get(k) || byTitle.set(k, []).get(k)).push(volOf(s)); }
  const rel = sessions.map(s => {
    const peers = byTitle.get((s.title || '').trim().toLowerCase());
    const avg = peers.length >= 3 ? mean(peers) : null;
    return { date: s.date, rel: avg ? volOf(s) / avg : null, sleep: D.sleep_total.get(s.date) };
  }).filter(x => x.rel && x.sleep >= 3);
  if (rel.length >= 3 * MIN_N) {
    const [lo, hi] = terciles(rel.map(x => x.sleep));
    const a = hi - lo < MIN_SLEEP_GAP ? [] : rel.filter(x => x.sleep <= lo).map(x => x.rel), b = rel.filter(x => x.sleep >= hi).map(x => x.rel);
    if (a.length >= MIN_N && b.length >= MIN_N) {
      const diff = (mean(a) - mean(b)) * 100;
      if (Math.abs(diff) >= 5) add({
        id: 'sleep-volume', category: 'Sleep & training', good: null,
        title: diff < 0 ? 'You lift less after short nights' : 'Short nights don’t slow your lifting',
        text: `Strength sessions after ${fmt(lo, 1)} h of sleep or less move ${fmt(Math.abs(diff))}% ${diff < 0 ? 'less' : 'more'} volume than the same workout after ${fmt(hi, 1)} h+ (compared with your average for that workout).`,
        weight: Math.abs(diff) / 8, n: [a.length, b.length], groups: ['after short sleep', 'after long sleep'],
      });
    }
  }

  // --- Training day → next-morning recovery ---
  const nextDay = { train: { hrv: [], resting_hr: [] }, rest: { hrv: [], resting_hr: [] } };
  for (const m of ['hrv', 'resting_hr']) for (const [d, v] of D[m]) (trainingDays.has(shift(d, -1)) ? nextDay.train : nextDay.rest)[m].push(v);
  for (const [m, label] of [['hrv', 'HRV'], ['resting_hr', 'resting heart rate']]) {
    const a = nextDay.train[m], b = nextDay.rest[m];
    if (a.length < MIN_N || b.length < MIN_N) continue;
    const ma = mean(a), mb = mean(b);
    const diff = m === 'hrv' ? pct(ma, mb) : ma - mb;
    if (m === 'hrv' ? Math.abs(diff) < 5 : Math.abs(diff) < 1.5) continue;
    add({
      id: `train-${m}`, category: 'Training & recovery', good: null,
      title: `Training shows up in next-day ${label}`,
      text: m === 'hrv'
        ? `The morning after a workout your HRV averages ${fmt(ma)} ms, ${fmt(Math.abs(diff))}% ${diff < 0 ? 'lower' : 'higher'} than after a rest day (${fmt(mb)} ms).`
        : `The day after a workout your resting heart rate averages ${fmt(ma)} bpm, ${fmt(Math.abs(diff), 1)} bpm ${diff > 0 ? 'higher' : 'lower'} than after a rest day (${fmt(mb)} bpm).`,
      weight: m === 'hrv' ? Math.abs(diff) / 10 : Math.abs(diff) / 3, n: [a.length, b.length], groups: ['after training', 'after rest'],
    });
  }

  // --- Readiness → personal records ---
  const readiness = new Map(readinessSeries().map(r => [r.date, r.score]));
  const prDays = new Map();
  for (const e of analyse(sessions).values()) for (const p of e.prs) prDays.set(p.date, (prDays.get(p.date) || 0) + 1);
  const hiDays = [], loDays = [];
  for (const s of sessions) {
    const r = readiness.get(s.date);
    if (r == null) continue;
    (r >= 70 ? hiDays : r < 60 ? loDays : []).push(prDays.get(s.date) || 0);
  }
  if (hiDays.length >= MIN_N && loDays.length >= MIN_N) {
    const a = mean(hiDays), b = mean(loDays);
    if (Math.abs(a - b) >= 0.3 && Math.max(a, b) > 0) add({
      id: 'readiness-prs', category: 'Readiness & training', good: null,
      title: a > b ? 'You set more records on high-readiness days' : 'Readiness doesn’t predict your records',
      text: `Sessions on days scoring 70+ average ${fmt(a, 1)} new records, vs ${fmt(b, 1)} on days under 60.${a > b ? ' Worth saving heavy attempts for good days.' : ''}`,
      weight: Math.abs(a - b) / 0.6, n: [hiDays.length, loDays.length], groups: ['readiness 70+', 'readiness under 60'],
    });
  }

  // --- Training trend: last 4 weeks vs the 8 before ---
  const last = workouts.map(w => w.date).sort().at(-1);
  if (last) {
    const inWin = (d, from, to) => d > from && d <= to;
    const w4 = workouts.filter(w => inWin(w.date, shift(last, -28), last)).length / 4;
    const w8 = workouts.filter(w => inWin(w.date, shift(last, -84), shift(last, -28))).length / 8;
    const v4 = sessions.filter(s => inWin(s.date, shift(last, -28), last)).reduce((a, s) => a + volOf(s), 0) / 4;
    const v8 = sessions.filter(s => inWin(s.date, shift(last, -84), shift(last, -28))).reduce((a, s) => a + volOf(s), 0) / 8;
    if (w8 > 0 && Math.abs(w4 - w8) >= 0.75) add({
      id: 'trend-frequency', category: 'Trends', good: w4 > w8,
      title: `You’re training ${w4 > w8 ? 'more' : 'less'} often`,
      text: `${fmt(w4, 1)} workouts a week over the last 4 weeks, vs ${fmt(w8, 1)} in the 8 weeks before.`,
      weight: Math.abs(w4 - w8) / 1, n: [null, null],
    });
    if (v8 > 0 && Math.abs(pct(v4, v8)) >= 12) add({
      id: 'trend-volume', category: 'Trends', good: v4 > v8,
      title: `Lifting volume is ${v4 > v8 ? 'up' : 'down'} ${fmt(Math.abs(pct(v4, v8)))}%`,
      text: `You moved ${fmt(v4 / 1000, 1)} t a week over the last 4 weeks, vs ${fmt(v8 / 1000, 1)} t in the 8 weeks before.`,
      weight: Math.abs(pct(v4, v8)) / 20, n: [null, null],
    });
  }

  // --- Late workouts → that night's sleep ---
  const late = [], early = [];
  for (const w of workouts) {
    const h = Number(w.start.slice(11, 13));
    const s = D.sleep_total.get(shift(w.date, 1)); // sleep is filed under the wake-up date
    if (s == null || s < 3) continue;
    if (h >= 19) late.push(s); else if (h < 17) early.push(s);
  }
  if (late.length >= MIN_N && early.length >= MIN_N) {
    const diff = mean(late) - mean(early);
    if (Math.abs(diff) >= 0.3) add({
      id: 'late-sleep', category: 'Sleep & training', good: null,
      title: diff < 0 ? 'Evening workouts cut into your sleep' : 'Evening workouts don’t hurt your sleep',
      text: `On nights after a workout that started at 19:00 or later you sleep ${fmt(mean(late), 1)} h, ${fmt(Math.abs(diff) * 60)} min ${diff < 0 ? 'less' : 'more'} than after workouts before 17:00 (${fmt(mean(early), 1)} h).`,
      weight: Math.abs(diff) / 0.5, n: [late.length, early.length], groups: ['late workouts', 'earlier workouts'],
    });
  }

  // --- Weekly rhythm ---
  const byWd = (map, from) => {
    const g = Array.from({ length: 7 }, () => []);
    for (const [d, v] of map) if (d >= from) g[new Date(d + 'T12:00:00Z').getUTCDay()].push(v);
    return g.map(vs => (vs.length >= 4 ? mean(vs) : null));
  };
  const yearAgo = shift(new Date().toISOString().slice(0, 10), -365);
  const steps = byWd(D.steps, yearAgo);
  if (steps.filter(v => v != null).length === 7) {
    const max = Math.max(...steps), min = Math.min(...steps);
    if (pct(max, min) >= 25) add({
      id: 'steps-weekday', category: 'Activity', good: null,
      title: `${WEEKDAYS[steps.indexOf(max)]}s are your most active days`,
      text: `Over the last year you average ${fmt(max)} steps on ${WEEKDAYS[steps.indexOf(max)]}s but only ${fmt(min)} on ${WEEKDAYS[steps.indexOf(min)]}s, ${fmt(pct(max, min))}% more.`,
      weight: pct(max, min) / 40, n: [null, null],
    });
  }
  const sleepWd = [...D.sleep_total].filter(([d, v]) => d >= yearAgo && v >= 3);
  // Sleep is filed under the wake-up date, so Friday and Saturday nights are the Saturday (6) and Sunday (0) mornings
  const isWeekendNight = d => [6, 0].includes(new Date(d + 'T12:00:00Z').getUTCDay());
  const weekend = sleepWd.filter(([d]) => isWeekendNight(d)).map(([, v]) => v);
  const weekday = sleepWd.filter(([d]) => !isWeekendNight(d)).map(([, v]) => v);
  if (weekend.length >= MIN_N && weekday.length >= MIN_N && Math.abs(mean(weekend) - mean(weekday)) >= 0.4) {
    const diff = mean(weekend) - mean(weekday);
    add({
      id: 'sleep-weekend', category: 'Sleep', good: null,
      title: diff > 0 ? 'You catch up on sleep at weekends' : 'You sleep less at weekends',
      text: `You sleep ${fmt(mean(weekend), 1)} h on weekend nights vs ${fmt(mean(weekday), 1)} h on weeknights (${fmt(Math.abs(diff) * 60)} min ${diff > 0 ? 'more' : 'less'}).${diff > 0 ? ' A regular schedule all week usually beats catching up.' : ''}`,
      weight: Math.abs(diff) / 0.6, n: [weekend.length, weekday.length], groups: ['weekend nights', 'weeknights'],
    });
  }

  // --- Trends: last 30 days vs the 90 before ---
  const today = [...D.resting_hr.keys(), ...D.hrv.keys()].sort().at(-1);
  if (today) {
    for (const [m, label, unit, betterUp, minAbs] of [['resting_hr', 'Resting heart rate', 'bpm', false, 2], ['hrv', 'HRV', 'ms', true, 3]]) {
      const recent = [...D[m]].filter(([d]) => d > shift(today, -30)).map(([, v]) => v);
      const before = [...D[m]].filter(([d]) => d <= shift(today, -30) && d > shift(today, -120)).map(([, v]) => v);
      if (recent.length < 10 || before.length < 20) continue;
      const diff = mean(recent) - mean(before);
      if (Math.abs(diff) < minAbs) continue;
      const improving = betterUp ? diff > 0 : diff < 0;
      add({
        id: `trend-${m}`, category: 'Trends', good: improving,
        title: `${label} is ${diff > 0 ? 'up' : 'down'} ${fmt(Math.abs(diff), m === 'hrv' ? 0 : 1)} ${unit}`,
        text: `Your last 30 days average ${fmt(mean(recent))} ${unit}, vs ${fmt(mean(before))} ${unit} in the 3 months before. ${improving ? 'That usually reflects better fitness or recovery.' : 'That can come from accumulated fatigue, stress, illness or less sleep.'}`,
        weight: Math.abs(diff) / (m === 'hrv' ? 5 : 3), n: [recent.length, before.length], groups: ['last 30 days', '3 months before'],
      });
    }
  }

  return finish(out);
}

// How much data backs each insight; thin ones are shown as early signals
function finish(list) {
  for (const i of list) {
    const n = Math.min(...i.n.filter(x => x != null));
    i.confidence = !Number.isFinite(n) || n >= 20 ? 'solid' : n >= 10 ? 'moderate' : 'early';
    if (i.confidence === 'early') i.weight *= 0.5;
  }
  return list.sort((a, b) => b.weight - a.weight);
}
