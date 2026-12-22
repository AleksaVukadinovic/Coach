// Imports a workout CSV exported by the Strong app into the same tables as Hevy sessions.

import fs from 'node:fs';
import { parseCsv, saveStrengthSessions } from './hevy.js';

export const looksLikeStrongCsv = head => /Exercise Name/i.test(head) && /Set Order/i.test(head) && /Workout Name/i.test(head);

const num = v => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return v === '' || v == null || !Number.isFinite(n) ? null : n;
};

// "1h 5m" | "45m" | "3900" (seconds) -> minutes
function minutes(s) {
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s) / 60;
  const h = /(\d+)\s*h/.exec(s)?.[1] || 0, m = /(\d+)\s*m/.exec(s)?.[1] || 0, sec = /(\d+)\s*s/.exec(s)?.[1] || 0;
  const total = Number(h) * 60 + Number(m) + Number(sec) / 60;
  return total || null;
}

const addMinutes = (start, n) => new Date(Date.parse(start.replace(' ', 'T') + 'Z') + n * 60000).toISOString().slice(0, 16).replace('T', ' ');

export function importStrongCsv(filePath) {
  let text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  // Some locales export with semicolons; re-quote into the comma form the parser reads
  const firstLine = text.split('\n')[0];
  const rows = parseCsv(text, firstLine.split(';').length > firstLine.split(',').length ? ';' : ',');
  const head = rows.shift().map(h => h.trim().toLowerCase());
  const col = (...names) => head.findIndex(h => names.some(n => h === n || h.startsWith(`${n} (`)));
  const c = {
    date: col('date'), title: col('workout name'), duration: col('duration'), exercise: col('exercise name'), order: col('set order'),
    weight: col('weight'), unit: col('weight unit'), reps: col('reps'), distance: col('distance'), distanceUnit: col('distance unit'),
    seconds: col('seconds'), notes: col('notes'), about: col('workout notes'), rpe: col('rpe'),
  };
  const lbsHeader = c.weight >= 0 && /lb/.test(head[c.weight]);
  const get = (r, i) => (i >= 0 ? r[i] : undefined);

  const sessions = new Map();
  for (const r of rows) {
    const start = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.exec(get(r, c.date) || '')?.[0];
    const order = String(get(r, c.order) ?? '');
    if (!start || /rest timer|note/i.test(order)) continue;
    let s = sessions.get(start);
    if (!s) {
      const mins = minutes(get(r, c.duration));
      sessions.set(start, (s = { id: start, start, end: mins ? addMinutes(start, mins) : null, title: get(r, c.title) || 'Workout', description: get(r, c.about) || '', sets: [], lastExercise: null, exerciseIndex: -1 }));
    }
    const exercise = get(r, c.exercise) || 'Exercise';
    if (exercise !== s.lastExercise) { s.exerciseIndex++; s.lastExercise = exercise; }
    const lbs = lbsHeader || /lb/i.test(get(r, c.unit) || '');
    const weight = num(get(r, c.weight));
    const reps = num(get(r, c.reps)), seconds = num(get(r, c.seconds));
    let distance = num(get(r, c.distance));
    const du = (get(r, c.distanceUnit) || '').toLowerCase();
    if (distance != null) distance *= du.startsWith('mi') ? 1.609344 : du === 'm' ? 0.001 : 1;
    s.sets.push({
      exercise_index: s.exerciseIndex,
      exercise,
      superset_id: null,
      exercise_notes: get(r, c.notes) || null,
      set_index: s.sets.filter(x => x.exercise_index === s.exerciseIndex).length,
      set_type: { W: 'warmup', D: 'dropset', F: 'failure' }[order.toUpperCase()] || 'normal',
      weight_kg: weight ? (lbs ? weight * 0.45359237 : weight) : null,
      reps: reps || null,
      distance_km: distance || null,
      duration_s: seconds || null,
      rpe: num(get(r, c.rpe)),
    });
  }
  if (!sessions.size) throw new Error('No workouts found in this Strong CSV.');
  return saveStrengthSessions(sessions, 'Strong');
}
