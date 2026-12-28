import { file, tmp } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const { db, writeDaily, writeWorkouts, getSetting } = await import('../lib/db.js');
const { runImport } = await import('../lib/runImport.js');
const { GarminApi, syncGarmin, connectGarmin, disconnectGarmin, garminStatus } = await import('../lib/garminSync.js');
const all = (sql, ...p) => db.prepare(sql).all(...p).map(r => ({ ...r }));
const value = (date, metric) => all('SELECT value FROM daily WHERE date = ? AND metric = ?', date, metric)[0]?.value;
const reset = () => db.exec("DELETE FROM daily; DELETE FROM workouts; DELETE FROM workout_routes; DELETE FROM garmin_activities; DELETE FROM settings WHERE key LIKE 'garmin%'");

/* ---------- Fixtures ---------- */

function zip(files) {
  const locals = [], dir = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content), data = zlib.deflateRawSync(raw), n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    locals.push(h, n, data); dir.push(c, n);
    at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(dir.length / 2, 8); end.writeUInt16LE(dir.length / 2, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, d, end]);
}

// A FIT file with one message type per definition: [message number, [[field, base type]...], [values...]...]
const SIZE = { 0x00: 1, 0x02: 1, 0x84: 2, 0x85: 4, 0x86: 4 };
function fit(messages, { big = false } = {}) {
  const body = [];
  const put = (v, base) => { const b = Buffer.alloc(SIZE[base]); if (SIZE[base] === 1) b.writeUInt8(v); else if (base === 0x85) b[big ? 'writeInt32BE' : 'writeInt32LE'](v); else b[big ? 'writeUIntBE' : 'writeUIntLE'](v, 0, SIZE[base]); return b; };
  for (const [num, fields, ...rows] of messages) {
    body.push(Buffer.from([0x40, 0, big ? 1 : 0]), put(num, 0x84), Buffer.from([fields.length, ...fields.flatMap(([id, base]) => [id, SIZE[base], base])]));
    for (const r of rows) body.push(Buffer.from([0]), ...r.map((v, i) => put(v, fields[i][1])));
  }
  const data = Buffer.concat(body), h = Buffer.alloc(12);
  h[0] = 12; h[1] = 0x20; h.writeUInt32LE(data.length, 4); h.write('.FIT', 8, 'latin1');
  return Buffer.concat([h, data, Buffer.alloc(2)]);
}
const fitTime = iso => Date.parse(iso) / 1000 - 631065600;
const semi = deg => Math.round((deg * 2 ** 31) / 180);
function runFit(iso, opts) {
  const t = fitTime(iso);
  return fit([
    [0, [[0, 0x00]], [4]],
    [20, [[253, 0x86], [0, 0x85], [1, 0x85], [3, 0x02], [2, 0x84], [6, 0x84]],
      ...Array.from({ length: 61 }, (_, i) => [t + i * 10, semi(44.8 + i * 0.0002), semi(-20.45), i === 5 ? 255 : 140 + (i % 5), (100 + i + 500) * 5, 3000])],
    [18, [[253, 0x86], [2, 0x86], [5, 0x00], [6, 0x00], [7, 0x86], [8, 0x86], [9, 0x86], [11, 0x84], [16, 0x02], [17, 0x02], [22, 0x84]],
      [t + 600, t, 1, 0, 600000, 590000, 200000, 150, 142, 144, 60]],
    [34, [[253, 0x86], [5, 0x86]], [t + 600, t + 600 + 7200]],
  ], opts);
}
const monitoringFit = fit([[0, [[0, 0x00]], [32]]]);

/* ---------- FIT ---------- */

for (const big of [false, true]) test(`a FIT activity is read with route, heart rate and its own timezone (${big ? 'big' : 'little'}-endian)`, async () => {
  reset();
  const r = await runImport(file(`run-${big}.fit`, runFit('2026-03-01T06:00:00Z', { big })));
  assert.deepEqual([r.kind, r.type, r.merged], ['activity', 'Running', false]);
  const [w] = all('SELECT * FROM workouts');
  assert.equal(w.start, '2026-03-01 08:00:00 +0200');
  assert.deepEqual([w.distance_km, w.energy_kcal, w.avg_hr, w.max_hr], [2, 150, 142, 144]);
  assert.equal(JSON.parse(w.hr_series).length, 60); // the reading marked invalid is left out
  assert.equal(JSON.parse(w.details).elevation_m, 60);
  const route = JSON.parse(all('SELECT points FROM workout_routes')[0].points);
  assert.deepEqual(route[1], [10, 44.8002, -20.45, 101, 3]);
});

test('a FIT file cut off mid-recording keeps what was recorded; a monitoring file is refused', async () => {
  reset();
  const whole = runFit('2026-03-01T06:00:00Z');
  await runImport(file('cut.fit', whole.subarray(0, 600)));
  assert.equal(all('SELECT * FROM workouts').length, 1);
  await assert.rejects(runImport(file('monitoring.fit', monitoringFit)), /no activity/);
});

/* ---------- Export zip ---------- */

const exportZip = () => zip({
  'DI_CONNECT/DI-Connect-User/UDSFile_2026-01-01_2026-04-01.json': JSON.stringify([{
    calendarDate: '2026-03-01', totalSteps: 9000, dailyStepGoal: 8000, totalDistanceMeters: 7000, activeKilocalories: 500, bmrKilocalories: 1700,
    moderateIntensityMinutes: 20, vigorousIntensityMinutes: 10, restingHeartRate: 52, maxHeartRate: 160, floorsAscendedInMeters: 30.48,
    allDayStress: { aggregatorList: [{ type: 'AWAKE', averageStressLevel: 40 }, { type: 'TOTAL', averageStressLevel: 28 }] },
    bodyBattery: { bodyBatteryStatList: [{ bodyBatteryStatType: 'HIGHEST', statsValue: 88 }] },
  }]),
  'DI_CONNECT/DI-Connect-Wellness/2026_1_sleepData.json': JSON.stringify([{ calendarDate: '2026-03-01', deepSleepSeconds: 3600, lightSleepSeconds: 14400, remSleepSeconds: 7200, awakeSleepSeconds: 1800 }, { calendarDate: '2026-03-02' }]),
  'DI_CONNECT/DI-Connect-Wellness/1_userBioMetrics.json': JSON.stringify([{ metaData: { calendarDate: '2026-03-01T07:00:00.0' }, weight: { weight: 80500 } }, { metaData: { calendarDate: '2026-03-02T07:00:00.0' }, height: 180 }]),
  'DI_CONNECT/DI-Connect-Metrics/MetricsMaxMetData_1.json': JSON.stringify([{ calendarDate: '2026-03-01', sport: 'RUNNING', vo2MaxValue: 51 }, { calendarDate: '2026-03-01', sport: 'CYCLING', vo2MaxValue: 60 }]),
  'DI_CONNECT/DI-Connect-Fitness/me_0_summarizedActivities.json': JSON.stringify([{ summarizedActivitiesExport: [{
    activityId: 1, name: 'Park run', activityType: 'running', startTimeGmt: Date.parse('2026-03-01T06:00:00Z'), startTimeLocal: Date.parse('2026-03-01T08:00:00Z'),
    duration: 590000, elapsedDuration: 600000, distance: 200000, calories: 628.5, avgHr: 141, maxHr: 145, elevationGain: 6000,
  }] }]),
  'DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip': zip({ 'a.fit': runFit('2026-03-01T06:00:00Z'), 'm.fit': monitoringFit, 'broken.fit': 'nope' }),
});

test('Garmin’s export zip: daily values, sleep, and activities with their recordings', async () => {
  reset();
  const r = await runImport(file('garmin.zip', exportZip()));
  assert.equal(r.kind, 'garmin');
  const day = Object.fromEntries(all("SELECT metric, value FROM daily WHERE date = '2026-03-01'").map(x => [x.metric, x.value]));
  assert.deepEqual(day, {
    steps: 9000, distance: 7, active_energy: 500, basal_energy: 1700, exercise_min: 30, resting_hr: 52, hr_max: 160, flights: 10, stress: 28, body_battery: 88,
    sleep_total: 7, sleep_deep: 1, sleep_core: 4, sleep_rem: 2, sleep_awake: 0.5, sleep_in_bed: 7.5, weight: 80.5, vo2max: 51,
  });
  const ws = all('SELECT * FROM workouts');
  assert.equal(ws.length, 1);
  assert.deepEqual([ws[0].start, ws[0].title, ws[0].origin, ws[0].distance_km, ws[0].energy_kcal], ['2026-03-01 08:00:00 +0200', 'Park run', 'garmin', 2, 150]);
  assert.ok(ws[0].hr_series);
  assert.equal(all('SELECT * FROM workout_routes').length, 1);
  assert.equal((await runImport(file('garmin.zip', exportZip()))).workouts, 1);
  assert.equal(all('SELECT * FROM workouts').length, 1);
});

test('Garmin works around Apple Health instead of replacing it', async () => {
  reset();
  writeDaily([['steps', 3000], ['active_energy', 900], ['resting_hr', 60], ['sleep_total', 6]].map(([metric, v]) => ({ date: '2026-03-01', metric, value: v })), 'export');
  writeWorkouts([
    { start: '2026-03-01 08:03:00 +0200', type: 'Running', duration_min: 9 },
    { start: '2026-03-01 07:52:00 +0200', type: 'Walking', duration_min: 6 },
  ], 'export');
  await runImport(file('garmin.zip', exportZip()));
  assert.deepEqual([value('2026-03-01', 'steps'), value('2026-03-01', 'active_energy'), value('2026-03-01', 'resting_hr')], [9000, 900, 60]);
  assert.equal(value('2026-03-01', 'sleep_deep'), undefined); // the night stays Apple's
  const ws = all('SELECT type, origin, hr_series, distance_km FROM workouts ORDER BY start');
  assert.deepEqual(ws.map(w => [w.type, w.origin, !!w.hr_series, w.distance_km]), [['Walking', 'export', false, null], ['Running', 'export', true, 2]]);
  // A later Apple import with fewer steps doesn't undo Garmin's
  writeDaily([{ date: '2026-03-01', metric: 'steps', value: 3000 }], 'export');
  assert.equal(value('2026-03-01', 'steps'), 9000);
});

/* ---------- Live sync ---------- */

// Stands in for Garmin's server. handlers: [regex, (match) => body | Response]
function fakeGarmin(handlers) {
  const calls = [];
  const fetch = async (url, { method = 'GET', headers }) => {
    const p = url.replace('https://personal.connectapi.garmin.com', '');
    calls.push(p);
    if (method === 'POST') return headers.Authorization === 'ApiKey good' ? new Response('eyJtoken') : new Response('', { status: 401 });
    assert.equal(headers.Authorization, 'Bearer eyJtoken');
    for (const [re, fn] of handlers) {
      const m = re.exec(p);
      if (!m) continue;
      const out = fn(m);
      return out instanceof Response ? out : new Response(Buffer.isBuffer(out) ? out : JSON.stringify(out));
    }
    return new Response(null, { status: 204 });
  };
  return { calls, fetch, pause: 0 };
}
const inRange = (list, a, b) => list.filter(x => (x.calendarDate || x.summaryDate) >= a && (x.calendarDate || x.summaryDate) <= b);
const standard = () => [
  [/v2\/dailysummaries\?startDate=(.+)&endDate=(.+)/, ([, a, b]) => inRange([
    { calendarDate: '2026-03-01', movement: { steps: 8000, stepGoal: 7000, distanceInMeters: 6000 }, calories: { active: 400 }, heartRate: { resting: 50 }, hydration: { valueInML: 1500, goalInML: 2800 } },
    { calendarDate: '2025-02-01', movement: { steps: 5000 } },
  ], a, b)],
  [/dailySleepSummariesByDate\?startDate=(.+)&endDate=(.+)/, ([, a, b]) => inRange([{ calendarDate: '2026-03-01', deepSleepSeconds: 3600, lightSleepSeconds: 14400, remSleepSeconds: 7200, sleepScores: { overall: { value: 80 } } }], a, b)],
  [/hrv\/daily\/(.+)\/(.+)/, ([, a, b]) => ({ hrvSummaries: inRange([{ calendarDate: '2026-03-01', weeklyAvg: 50, lastNightAvg: 48 }], a, b) })],
  [/bodyBattery\/reports/, () => [{ date: '2026-03-01', bodyBatteryValuesArray: [[1, 20], [2, 91], [3, 40]] }]],
  [/weight\/range\/(.+)\/(.+)\?/, ([, a, b]) => ({ dailyWeightSummaries: inRange([{ summaryDate: '2026-03-01', latestWeight: { weight: 80500, bodyFat: 18 } }], a, b) })],
  [/maxmet\/daily\/(.+)\/(.+)/, ([, a, b]) => (a <= '2026-03-01' && b >= '2026-03-01' ? [{ generic: { calendarDate: '2026-03-01', vo2MaxPreciseValue: 51.3, vo2MaxValue: 51 }, cycling: null }] : [])],
  [/activities\/search/, () => [{ activityId: 77, activityName: 'Easy', activityType: { typeKey: 'running' }, startTimeLocal: '2026-03-01 08:00:00', startTimeGMT: '2026-03-01 06:00:00', duration: 590, distance: 2000, calories: 150, averageHR: 142 }]],
  [/download-service\/files\/activity\/77/, () => zip({ '77_ACTIVITY.fit': runFit('2026-03-01T06:00:00Z') })],
];

test('the first sync reads all history; the next one only recent days', async () => {
  reset();
  const g = fakeGarmin(standard());
  const r = await syncGarmin(new GarminApi('good', g), { today: '2026-03-02' });
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(['steps', 'distance', 'active_energy', 'resting_hr', 'water', 'sleep_total', 'hrv_rmssd', 'body_battery', 'weight', 'body_fat', 'vo2max'].map(m => value('2026-03-01', m)),
    [8000, 6, 400, 50, 1.5, 7, 48, 91, 80.5, 18, 51.3]);
  assert.equal(value('2026-03-01', 'hrv'), undefined);
  assert.equal(value('2025-02-01', 'steps'), 5000); // beyond an 11-month gap
  const [w] = all('SELECT * FROM workouts');
  assert.deepEqual([w.start, w.title, w.distance_km], ['2026-03-01 08:00:00 +0200', 'Easy', 2]);
  assert.ok(w.hr_series);

  const again = fakeGarmin(standard());
  await syncGarmin(new GarminApi('good', again), { today: '2026-03-03' });
  assert.ok(again.calls.length <= 10, `${again.calls.length} requests`);
  assert.ok(again.calls.some(c => c.includes('startDate=2026-02-27')));
  assert.ok(!again.calls.some(c => c.includes('download-service')));
  assert.equal(all('SELECT * FROM workouts').length, 1);
});

test('one failing service is reported and retried next time, without losing the others', async () => {
  reset();
  const g = fakeGarmin([[/hrv\/daily/, () => new Response('', { status: 403 })], ...standard()]);
  const r = await syncGarmin(new GarminApi('good', g), { today: '2026-03-02' });
  assert.match(r.warnings.join(), /hrv: .*403/);
  assert.equal(value('2026-03-01', 'weight'), 80.5);
  const done = JSON.parse(getSetting('garmin_synced'));
  assert.equal(done.hrv, undefined);
  assert.equal(done.sleep, '2026-03-02');
});

test('a changed answer format is reported, not silently ignored', async () => {
  reset();
  const days = Array.from({ length: 20 }, (_, i) => ({ calendarDate: `2026-02-${String(i + 1).padStart(2, '0')}`, somethingNew: 1 }));
  const r = await syncGarmin(new GarminApi('good', fakeGarmin([[/v2\/dailysummaries/, () => days], ...standard()])), { today: '2026-03-02' });
  assert.match(r.warnings.join(), /daily: .*format/);
});

test('rate limits are waited out, an expired token is renewed', async () => {
  reset();
  let limited = 2, expired = 1;
  const g = fakeGarmin([[/weight\/range/, () => (limited-- > 0 ? new Response('', { status: 429 }) : [])], [/hrv\/daily/, () => (expired-- > 0 ? new Response('', { status: 401 }) : [])], ...standard()]);
  const r = await syncGarmin(new GarminApi('good', g), { today: '2026-03-02' });
  assert.deepEqual(r.warnings, []);
  assert.equal(g.calls.filter(c => c.includes('personal-api-key/token')).length, 2);
});

test('a wrong key is refused and never stored; a good one is private to you', async () => {
  const keyFile = path.join(tmp, 'garmin-key');
  await assert.rejects(connectGarmin('bad', fakeGarmin([])), /didn’t accept/);
  assert.equal(fs.existsSync(keyFile), false);
  await connectGarmin(' good ', fakeGarmin([]));
  assert.equal(fs.readFileSync(keyFile, 'utf8'), 'good');
  assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
  assert.equal(garminStatus().connected, true);
  assert.ok(!JSON.stringify(garminStatus()).includes('good'));
  disconnectGarmin();
  assert.equal(garminStatus().connected, false);
});

test('readiness can be scored from Garmin’s HRV', async () => {
  reset();
  const { readinessSeries } = await import('../lib/readiness.js');
  const rows = [];
  for (let i = 1; i <= 12; i++) for (const [metric, v] of [['hrv_rmssd', 45 + (i % 3)], ['resting_hr', 52]]) rows.push({ date: `2026-03-${String(i).padStart(2, '0')}`, metric, value: v });
  writeDaily(rows, 'garmin');
  assert.ok(readinessSeries().at(-1).parts.hrv);
});
