// Automatically ignores nights that can't be real sleep data, e.g. the Watch came off after an hour.
// They're stored as hidden readings with an 'auto:' reason so the Sleep page can list them and the
// user can include any night again (remembered in the 'sleep_keep' setting).

import { db, getSetting, setSetting, transaction } from './db.js';

const SLEEP_METRICS = ['sleep_total', 'sleep_deep', 'sleep_core', 'sleep_rem', 'sleep_awake', 'sleep_in_bed'];
const MIN_H = 3, MAX_H = 14;

const keepList = () => new Set(JSON.parse(getSetting('sleep_keep', '[]')));

function median(vs) {
  const s = [...vs].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

// Reason code for a night, or null if it looks like normal sleep
function outlierReason(v, neighbours) {
  if (v < MIN_H) return 'short';
  if (v > MAX_H) return 'long';
  if (neighbours.length >= 4) {
    const med = median(neighbours);
    if (v < med * 0.5) return 'low';
    if (v > med * 1.8) return 'high';
  }
  return null;
}

export function flagSleepOutliers() {
  const nights = db.prepare("SELECT date, value FROM daily WHERE metric = 'sleep_total' ORDER BY date").all();
  const keep = keepList();
  const DAY = 864e5;
  const flagged = new Map();
  nights.forEach((n, i) => {
    if (keep.has(n.date)) return;
    // Up to 7 nights either side within 30 days, so a long gap doesn't compare against old habits
    const t = Date.parse(n.date);
    const near = [...nights.slice(Math.max(0, i - 7), i), ...nights.slice(i + 1, i + 8)]
      .filter(x => Math.abs(Date.parse(x.date) - t) <= 30 * DAY && x.value >= MIN_H)
      .map(x => x.value);
    const reason = outlierReason(n.value, near);
    if (reason) flagged.set(n.date, reason);
  });

  const add = db.prepare('INSERT OR REPLACE INTO hidden_readings (date, metric, hidden_at, reason) VALUES (?, ?, ?, ?)');
  const now = new Date().toISOString();
  transaction(() => {
    // Re-evaluate from scratch: drop previous automatic flags, keep the user's own hides
    db.prepare("DELETE FROM hidden_readings WHERE reason LIKE 'auto:%' AND metric LIKE 'sleep\\_%' ESCAPE '\\'").run();
    for (const [date, reason] of flagged) for (const m of SLEEP_METRICS) add.run(date, m, now, `auto:${reason}`);
  });
  return flagged.size;
}

// Nights currently left out of sleep stats, newest first
export function ignoredNights() {
  return db.prepare(`
    SELECT h.date, h.reason, d.value AS total
    FROM hidden_readings h LEFT JOIN daily d ON d.date = h.date AND d.metric = 'sleep_total'
    WHERE h.metric = 'sleep_total' ORDER BY h.date DESC`).all();
}

// Put a night back into the stats; automatic checks won't hide it again
export function includeNight(date) {
  const keep = keepList();
  keep.add(date);
  setSetting('sleep_keep', JSON.stringify([...keep]));
  db.prepare("DELETE FROM hidden_readings WHERE date = ? AND metric LIKE 'sleep\\_%' ESCAPE '\\'").run(date);
}
