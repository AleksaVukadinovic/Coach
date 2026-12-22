import { file, tmp } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const { db } = await import('../lib/db.js');
const { runImport } = await import('../lib/runImport.js');
const all = sql => db.prepare(sql).all().map(r => ({ ...r }));

const gpx = (start, points = 60) => `<?xml version="1.0"?><gpx><trk><name>Morning Run</name><type>running</type><trkseg>${
  Array.from({ length: points }, (_, i) => `<trkpt lat="${44.8 + i * 0.0002}" lon="20.45"><ele>${90 + i}</ele><time>${new Date(Date.parse(start) + i * 10000).toISOString()}</time><extensions><gpxtpx:hr>${140 + (i % 5)}</gpxtpx:hr></extensions></trkpt>`).join('')
}</trkseg></trk></gpx>`;

const tcx = `<?xml version="1.0"?><TrainingCenterDatabase><Activities><Activity Sport="Biking"><Id>2026-03-02T08:00:00Z</Id>
<Lap StartTime="2026-03-02T08:00:00Z"><DistanceMeters>5000</DistanceMeters><Calories>200</Calories><Track>
<Trackpoint><Time>2026-03-02T08:00:00Z</Time><Position><LatitudeDegrees>44.8</LatitudeDegrees><LongitudeDegrees>20.4</LongitudeDegrees></Position><DistanceMeters>0</DistanceMeters><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>
<Trackpoint><Time>2026-03-02T08:10:00Z</Time><Position><LatitudeDegrees>44.83</LatitudeDegrees><LongitudeDegrees>20.4</LongitudeDegrees></Position><DistanceMeters>5000</DistanceMeters><HeartRateBpm><Value>150</Value></HeartRateBpm></Trackpoint>
</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;

test('GPX becomes a workout with a route and heart rate', async () => {
  const r = await runImport(file('run.gpx', gpx('2026-03-01T07:00:00Z')));
  assert.equal(r.kind, 'activity');
  assert.equal(r.merged, false);
  const [w] = all("SELECT * FROM workouts WHERE type = 'Running'");
  assert.equal(w.title, 'Morning Run');
  assert.ok(w.distance_km > 1.2 && w.distance_km < 1.4, `distance ${w.distance_km}`);
  assert.equal(w.max_hr, 144);
  assert.equal(all('SELECT * FROM workout_routes').length, 1);
});

test('importing the same GPX again does not duplicate it', async () => {
  await runImport(file('run-again.gpx', gpx('2026-03-01T07:00:00Z')));
  assert.equal(all("SELECT * FROM workouts WHERE type = 'Running'").length, 1);
});

test('TCX uses the distance and calories the device recorded', async () => {
  await runImport(file('ride.tcx', tcx));
  const [w] = all("SELECT * FROM workouts WHERE type = 'Cycling'");
  assert.equal(w.distance_km, 5);
  assert.equal(w.energy_kcal, 200);
  assert.equal(w.avg_hr, 135);
});

test('a file workout gives way to the same Apple Health workout and hands over its route', async () => {
  const { writeWorkouts } = await import('../lib/db.js');
  const [f] = all("SELECT * FROM workouts WHERE type = 'Running'");
  const start = `${f.start.slice(0, 14)}${String(Number(f.start.slice(14, 16)) + 3).padStart(2, '0')}${f.start.slice(16)}`;
  writeWorkouts([{ start, type: 'Running', duration_min: 10 }], 'export');
  const runs = all("SELECT * FROM workouts WHERE type = 'Running'");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].origin, 'export');
  assert.equal(runs[0].max_hr, 144);
  assert.equal(all(`SELECT * FROM workout_routes WHERE workout_id = '${runs[0].id}'`).length, 1);
});

const strongHead = 'Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE';

test('Strong CSV: warm-ups are tagged and rest timers skipped', async () => {
  const csv = `${strongHead}\n2026-03-03 18:00:00,Upper,1h 5m,Bench Press (Barbell),W,40,10,0,0,,,\n2026-03-03 18:00:00,Upper,1h 5m,Bench Press (Barbell),1,80,5,0,0,,,8\n2026-03-03 18:00:00,Upper,1h 5m,Bench Press (Barbell),Rest Timer,0,0,0,90,,,\n`;
  const r = await runImport(file('strong.csv', csv));
  assert.equal(r.sets, 2);
  assert.deepEqual(all('SELECT set_type, weight_kg FROM strength_sets ORDER BY set_index'), [{ set_type: 'warmup', weight_kg: 40 }, { set_type: 'normal', weight_kg: 80 }]);
  assert.equal(all('SELECT end FROM strength_sessions')[0].end, '2026-03-03 19:05');
});

test('Strong CSV with semicolons and pounds', async () => {
  const csv = `${strongHead.replace('Weight,', 'Weight (lbs),').replaceAll(',', ';')}\n2026-03-04 18:00:00;Legs;45m;Squat (Barbell);1;220,5;5;0;0;;;\n`;
  await runImport(file('strong-eu.csv', csv));
  const [s] = all("SELECT weight_kg FROM strength_sets WHERE exercise = 'Squat (Barbell)'");
  assert.ok(Math.abs(s.weight_kg - 100) < 0.1, `weight ${s.weight_kg}`);
});

test('daily CSV: units converted, bad rows skipped, re-import writes nothing', async () => {
  const path = file('daily.csv', 'date,weight [lb],Resting heart rate,HRV (SDNN),junk\n2026-03-05,176.37,55,61,x\nbad,1,2,3,4\n');
  const r = await runImport(path);
  assert.deepEqual([r.values, r.skipped], [3, 1]);
  assert.ok(Math.abs(all("SELECT value FROM daily WHERE metric = 'weight'")[0].value - 80) < 0.01);
  assert.equal((await runImport(path)).values, 0);
});

test('Coach’s own daily.csv can be read back', async () => {
  const { buildDailyCsv } = await import('../lib/exporter.js');
  const r = await runImport(file('round-trip.csv', buildDailyCsv()));
  assert.equal(r.values, 0);
});

test('an unknown file is refused', async () => {
  await assert.rejects(runImport(file('notes.txt', 'hello')), /Unrecognised file/);
});

test('the command-line importer reports each new format', () => {
  const run = p => execFileSync(process.execPath, ['--no-warnings', path.join(import.meta.dirname, '..', 'scripts', 'import.js'), p], { env: { ...process.env, DATA_DIR: tmp }, encoding: 'utf8' });
  assert.match(run(file('cli.gpx', gpx('2026-03-10T07:00:00Z'))), /Running added/);
  assert.match(run(file('cli.csv', 'date,steps\n2026-03-10,5000\n')), /1 values across 1 days/);
});
