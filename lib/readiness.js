// Daily readiness: how recovered you are each morning compared with your own recent baseline.
// HRV up, resting heart rate down and a full night's sleep all push the score up. Each is scored as
// a z-score against the previous 30 days, so "normal for you" lands around 65 whatever your absolute numbers.

import { db, VISIBLE } from './db.js';

const BASELINE_DAYS = 30, MIN_BASELINE = 7;
const PARTS = [
  // key, weight, direction, minimum spread (so a very stable baseline doesn't make tiny changes look huge)
  // Garmin records a different kind of HRV, which stands in on days Apple's can't be scored
  { key: 'hrv', metric: 'hrv', fallback: 'hrv_rmssd', weight: 0.4, sign: 1, minSd: 3, label: 'HRV', unit: 'ms' },
  { key: 'rhr', metric: 'resting_hr', weight: 0.3, sign: -1, minSd: 1.5, label: 'Resting HR', unit: 'bpm' },
  { key: 'sleep', metric: 'sleep_total', weight: 0.3, sign: 1, minSd: 0.4, label: 'Sleep', unit: 'h', cap: 1 }, // oversleeping isn't extra credit
];

export const LEVELS = [
  { min: 80, label: 'Ready to push', advice: 'Recovery is above your normal. A good day for a hard session or a PR attempt.' },
  { min: 60, label: 'Good to train', advice: 'Recovery is around your normal. Train as planned.' },
  { min: 45, label: 'Take it easier', advice: 'Recovery is below your normal. Keep intensity moderate or cut a few sets.' },
  { min: 0, label: 'Prioritise recovery', advice: 'Recovery is well below your normal. Rest, mobility or an easy walk.' },
];
export const levelFor = score => LEVELS.find(l => score >= l.min);

const DAY = 864e5;
const shift = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function stats(vs) {
  const mean = vs.reduce((a, v) => a + v, 0) / vs.length;
  const sd = Math.sqrt(vs.reduce((a, v) => a + (v - mean) ** 2, 0) / vs.length);
  return { mean, sd };
}

// [{ date, score, level, advice, parts: { hrv: { value, baseline, z }, … }, load }]
export function readinessSeries(from = '0000-00-00', to = '9999-99-99') {
  const metrics = PARTS.flatMap(p => (p.fallback ? [p.metric, p.fallback] : [p.metric]));
  const rows = db.prepare(`SELECT date, metric, value FROM daily WHERE metric IN (${metrics.map(() => '?').join(',')}) AND ${VISIBLE} ORDER BY date`).all(...metrics);
  const byMetric = Object.fromEntries(metrics.map(m => [m, new Map()]));
  for (const r of rows) byMetric[r.metric].set(r.date, r.value);

  // Training the day before, as context (not part of the score)
  const load = new Map(db.prepare("SELECT date, SUM(duration_min) min, COUNT(*) n, GROUP_CONCAT(COALESCE(title, type), ', ') what FROM workouts GROUP BY date").all().map(r => [r.date, r]));

  const dates = [...new Set(rows.map(r => r.date))].filter(d => d >= from && d <= to).sort();
  const out = [];
  for (const date of dates) {
    const parts = {};
    let wsum = 0, zsum = 0;
    for (const p of PARTS) {
      let v, base;
      for (const metric of [p.metric, p.fallback]) {
        v = byMetric[metric]?.get(date);
        base = [];
        if (v == null) continue;
        for (let i = 1; i <= BASELINE_DAYS; i++) {
          const b = byMetric[metric].get(shift(date, -i));
          if (b != null) base.push(b);
        }
        if (base.length >= MIN_BASELINE) break;
      }
      if (v == null || base.length < MIN_BASELINE) continue;
      const { mean, sd } = stats(base);
      const z = clamp((p.sign * (v - mean)) / Math.max(sd, p.minSd), -2.5, p.cap ?? 2.5);
      parts[p.key] = { label: p.label, unit: p.unit, value: v, baseline: mean, z };
      wsum += p.weight;
      zsum += p.weight * z;
    }
    if (Object.keys(parts).length < 2) continue; // one signal alone is too noisy to call
    const score = Math.round(clamp(65 + 17 * (zsum / wsum), 1, 99));
    const lvl = levelFor(score);
    const y = load.get(shift(date, -1));
    out.push({ date, score, level: lvl.label, advice: lvl.advice, parts, yesterday: y ? { minutes: Math.round(y.min || 0), sessions: y.n, what: y.what } : null });
  }
  return out;
}
