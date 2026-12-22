import { file } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const { importExport } = await import('../lib/importExport.js');
const { db } = await import('../lib/db.js');

const pad = n => String(n).padStart(2, '0');
const rec = (type, day, hour, value, unit, source = 'Ana’s Watch') =>
  ` <Record type="HKQuantityTypeIdentifier${type}" sourceName="${source}" unit="${unit}" startDate="2026-03-${pad(day)} ${pad(hour)}:00:00 +0100" endDate="2026-03-${pad(day)} ${pad(hour)}:30:00 +0100" value="${value}"/>`;

const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<HealthData>'];
for (let day = 1; day <= 9; day++) {
  for (let h = 6; h < 22; h++) {
    lines.push(rec('StepCount', day, h, 100 + h, 'count'), rec('StepCount', day, h, 50, 'count', 'iPhone'));
    lines.push(rec('HeartRate', day, h, 60 + h, 'count/min'), rec('BodyMass', day, h, 70 + h / 10, 'kg'));
  }
  lines.push(` <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Ana’s Watch" startDate="2026-03-${pad(day)} 23:00:00 +0100" endDate="2026-03-${pad(day)} 23:45:00 +0100" value="HKCategoryValueSleepAnalysisAsleepCore"/>`);
}
lines.push(
  ' <Workout workoutActivityType="HKWorkoutActivityTypeRunning" sourceName="Ana’s Watch" duration="60" durationUnit="min" startDate="2026-03-02 07:00:00 +0100" endDate="2026-03-02 09:00:00 +0100">',
  '  <MetadataEntry key="HKWorkoutBrandName" value="Jutarnje trčanje &amp; more"/>',
  ' </Workout>',
  '</HealthData>',
);
const xml = file('export.xml', lines.join('\n'));

const snapshot = () => ({
  daily: db.prepare('SELECT date, metric, ROUND(value, 6) v FROM daily ORDER BY date, metric').all(),
  workouts: db.prepare('SELECT start, type, title, source, avg_hr, max_hr, hr_series FROM workouts').all(),
});

test('parsing in pieces on several threads gives the same result as reading straight through', async () => {
  const straight = await importExport(xml, () => {}, { threads: 1, pieceBytes: 1 << 30 });
  const expected = snapshot();
  assert.equal(expected.workouts[0].title, 'Jutarnje trčanje & more');
  assert.equal(expected.workouts[0].source, 'Ana’s Watch');
  assert.equal(expected.daily.find(r => r.metric === 'steps').v, 16 * 100 + 216);
  db.exec('DELETE FROM daily; DELETE FROM workouts');
  const split = await importExport(xml, () => {}, { threads: 3, pieceBytes: 2000 });
  assert.deepEqual(split, straight);
  assert.deepEqual(snapshot(), expected);
});

test('a zipped export reads the same', async () => {
  const zip = path.join(path.dirname(xml), 'export.zip');
  execFileSync('zip', ['-qj', zip, xml]);
  const expected = snapshot();
  db.exec('DELETE FROM daily; DELETE FROM workouts');
  await importExport(zip, () => {}, { threads: 3, pieceBytes: 2000 });
  assert.deepEqual(snapshot(), expected);
});
