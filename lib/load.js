// Training load: how hard recent training has been compared with what you're used to.
// A session's load is its minutes weighted by heart-rate reserve (how far between resting and maximum
// heart rate it averaged). The last 7 days are compared with the last 28, both as weekly totals.

import { db, VISIBLE } from './db.js';

const DAY = 864e5;
const shift = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const NO_HR = 0.5; // assumed intensity for sessions without heart rate

function heartLimits() {
  const rest = db.prepare(`SELECT AVG(value) v FROM daily WHERE metric = 'resting_hr' AND ${VISIBLE}`).get().v || 60;
  const peaks = db.prepare('SELECT max_hr FROM workouts WHERE max_hr BETWEEN 100 AND 230 ORDER BY max_hr').all();
  // A high percentile rather than the single highest reading, which is often a sensor spike
  const observed = peaks.length >= 10 ? peaks[Math.floor(peaks.length * 0.98)].max_hr : 0;
  return { rest, max: Math.max(observed, 185) };
}

export function sessionLoad(w, { rest, max }) {
  const intensity = w.avg_hr ? Math.max(0.2, Math.min(1, (w.avg_hr - rest) / (max - rest))) : NO_HR;
  return (w.duration_min || 0) * intensity;
}

export function loadStatus(ratio) {
  if (ratio < 0.8) return { label: 'Easing off', note: 'Less than you’re used to. Fine for a deload or a busy week.' };
  if (ratio <= 1.3) return { label: 'Steady', note: 'In line with what you’ve been doing.' };
  if (ratio <= 1.5) return { label: 'Ramping up', note: 'Noticeably more than usual. Keep an eye on sleep and soreness.' };
  return { label: 'Big jump', note: 'Far more than usual. Consider an easier day or two.' };
}

// { series: [[date, weekly load over 7 days, weekly load over 28 days]], current }
export function trainingLoad(from = '0000-00-00', to = null) {
  const span = db.prepare('SELECT MIN(date) first, MAX(date) last FROM workouts').get();
  if (!span.first) return { series: [], current: null };
  // Run on to the latest day with any data, so rest days after the last workout count
  const end = to || [span.last, db.prepare('SELECT MAX(date) d FROM daily').get().d].filter(Boolean).sort().at(-1);
  const limits = heartLimits();
  const byDate = new Map();
  for (const w of db.prepare('SELECT date, duration_min, avg_hr FROM workouts').all()) byDate.set(w.date, (byDate.get(w.date) || 0) + sessionLoad(w, limits));

  const series = [];
  const days = [];
  let week = 0, month = 0;
  for (let d = span.first; d <= end; d = shift(d, 1)) {
    const v = byDate.get(d) || 0;
    days.push(v);
    week += v - (days.at(-8) || 0);
    month += v - (days.at(-29) || 0);
    // The 28-day figure means little until there are 28 days behind it
    if (days.length >= 28 && d >= from) series.push([d, Math.round(week), Math.round(month / 4)]);
  }
  const last = series.at(-1);
  if (!last || !last[2]) return { series, current: null };
  const ratio = last[1] / last[2];
  return { series, current: { date: last[0], week: last[1], usual: last[2], ratio: Math.round(ratio * 100) / 100, ...loadStatus(ratio) } };
}
