// Imports any CSV of daily values: a `date` column plus columns named after Coach metrics,
// by key or label, optionally with a unit, e.g. "weight [lb]" or "Resting heart rate".
// This also reads Coach's own daily.csv export.

import fs from 'node:fs';
import { parseCsv } from './hevy.js';
import { db, writeDaily, logImport } from './db.js';
import { METRICS, toCanonical } from './metrics.js';

const clean = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const BY_NAME = new Map();
for (const m of METRICS) for (const n of [m.key, m.label, ...(m.hae || [])]) BY_NAME.set(clean(n), m);

function column(header) {
  const match = /^(.*?)\s*(?:\[([^\]]*)\]|\(([^)]*)\))?\s*$/.exec(header.trim());
  // Labels such as "HRV (SDNN)" contain brackets that aren't units
  const whole = BY_NAME.get(clean(header));
  if (whole) return { metric: whole, unit: null };
  const metric = BY_NAME.get(clean(match?.[1] || header));
  return metric ? { metric, unit: (match[2] ?? match[3])?.trim() || null } : null;
}

export function looksLikeDailyCsv(head) {
  const cells = parseCsv(head.trim())[0] || [];
  return /^"?date"?$/i.test((cells[0] || '').trim()) && cells.slice(1).some(column);
}

export function importDailyCsv(filePath) {
  const rows = parseCsv(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  const head = rows.shift();
  const cols = head.map((h, i) => (i ? column(h) : null));
  const existing = db.prepare('SELECT value FROM daily WHERE date = ? AND metric = ?');
  const out = [];
  let skipped = 0;
  for (const r of rows) {
    const date = /^\d{4}-\d{2}-\d{2}/.exec(r[0]?.trim() || '')?.[0];
    if (!date || Number.isNaN(Date.parse(date))) { skipped++; continue; }
    cols.forEach((c, i) => {
      const raw = r[i]?.trim();
      if (!c || !raw || !Number.isFinite(Number(raw))) return;
      const value = toCanonical(c.metric, Number(raw), c.unit);
      if (value < 0) return;
      // A value that only differs by rounding keeps the original precision and origin
      const old = existing.get(date, c.metric.key)?.value;
      if (old != null && Math.abs(old - value) <= 0.5 * 10 ** -c.metric.decimals) return;
      out.push({ date, metric: c.metric.key, value });
    });
  }
  const days = writeDaily(out, 'csv');
  logImport('csv', `${out.length} values`, days, out.length, 0);
  return { days, values: out.length, skipped, columns: cols.filter(Boolean).length };
}
