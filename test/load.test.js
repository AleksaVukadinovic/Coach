import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { writeWorkouts } = await import('../lib/db.js');
const { trainingLoad, sessionLoad, loadStatus } = await import('../lib/load.js');

const day = n => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);

test('no workouts means no load', () => {
  assert.deepEqual(trainingLoad(), { series: [], current: null });
});

test('harder sessions load more, and missing heart rate counts as moderate', () => {
  const limits = { rest: 60, max: 180 };
  assert.equal(sessionLoad({ duration_min: 60, avg_hr: 150 }, limits), 45);
  assert.equal(sessionLoad({ duration_min: 60 }, limits), 30);
});

test('steady training then a doubled week', () => {
  // 60 moderate minutes daily for five weeks, then 120 a day for one
  writeWorkouts(Array.from({ length: 42 }, (_, i) => ({ start: `${day(i)} 07:00:00`, type: 'Running', duration_min: i < 35 ? 60 : 120 })), 'export');
  const before = trainingLoad('0000-00-00', day(34)).current;
  assert.deepEqual([before.week, before.usual, before.label], [210, 210, 'Steady']);
  const after = trainingLoad().current;
  assert.deepEqual([after.week, after.usual, after.ratio], [420, 263, 1.6]);
  assert.equal(after.label, 'Big jump');
});

test('status bands', () => {
  assert.deepEqual([0.5, 1, 1.4, 2].map(r => loadStatus(r).label), ['Easing off', 'Steady', 'Ramping up', 'Big jump']);
});
