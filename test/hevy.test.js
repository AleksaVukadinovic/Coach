process.env.TZ = 'Europe/Belgrade';
const { file } = await import('./helpers.js');
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { db, writeWorkouts, getSetting } = await import('../lib/db.js');
const { runImport } = await import('../lib/runImport.js');
const { HevyApi, syncHevy, hevyConnection } = await import('../lib/hevySync.js');
const all = (sql, ...p) => db.prepare(sql).all(...p).map(r => ({ ...r }));

beforeEach(() => db.exec("DELETE FROM strength_sets; DELETE FROM strength_sessions; DELETE FROM workouts; DELETE FROM hevy_workouts; DELETE FROM settings WHERE key LIKE 'hevy%'"));

const workout = (id, start, { title = 'Push', kg = 80 } = {}) => ({
  id, title, description: null, start_time: start, end_time: new Date(Date.parse(start) + 3600e3).toISOString(),
  exercises: [
    { index: 0, title: 'Bench Press (Barbell)', notes: 'easy', superset_id: 0, sets: [{ index: 0, type: 'warmup', weight_kg: 40, reps: 10 }, { index: 1, type: 'normal', weight_kg: kg, reps: 5, rpe: 8.5 }] },
    { index: 1, title: 'Rowing Machine', notes: '', superset_id: null, sets: [{ index: 0, type: 'normal', weight_kg: null, reps: null, distance_meters: 2000, duration_seconds: 480 }] },
  ],
});

// Answers like Hevy's API: pages of ten, newest first
function fakeHevy({ workouts = [], events = [], before = () => {} } = {}) {
  const calls = [];
  const fetch = async (url, { headers }) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    const early = before(u, calls.length);
    if (early) return early;
    if (headers['api-key'] !== 'good') return new Response('{"error":"Unauthorized"}', { status: 401 });
    if (u.pathname === '/v1/workouts/count') return Response.json({ workout_count: workouts.length });
    const [key, list] = u.pathname === '/v1/workouts/events' ? ['events', events] : ['workouts', workouts];
    const page = +u.searchParams.get('page'), size = +u.searchParams.get('pageSize');
    if (page > 1 && (page - 1) * size >= list.length) return new Response('{"error":"Page not found"}', { status: 404 });
    return Response.json({ page, page_count: Math.ceil(list.length / size), [key]: list.slice((page - 1) * size, page * size) });
  };
  return { calls, fetch, pause: 0 };
}
const sync = fake => syncHevy(new HevyApi('good', fake));
const ids = () => all('SELECT id FROM strength_sessions ORDER BY id').map(s => s.id);

test('the first sync reads every page, in local time', async () => {
  const workouts = Array.from({ length: 23 }, (_, i) => workout(`w${i}`, `2026-01-${String(23 - i).padStart(2, '0')}T17:30:00Z`));
  const fake = fakeHevy({ workouts });
  assert.deepEqual(await sync(fake), { sessions: 23, sets: 69, deleted: 0 });
  assert.equal(fake.calls.length, 3);
  assert.equal(ids()[0], '2026-01-01 18:30');
  const sets = all("SELECT * FROM strength_sets WHERE session_id = '2026-01-01 18:30' ORDER BY exercise_index, set_index");
  assert.deepEqual(sets.map(s => [s.exercise, s.set_type, s.weight_kg, s.reps, s.rpe, s.distance_km, s.duration_s, s.superset_id]), [
    ['Bench Press (Barbell)', 'warmup', 40, 10, null, null, null, '0'],
    ['Bench Press (Barbell)', 'normal', 80, 5, 8.5, null, null, '0'],
    ['Rowing Machine', 'normal', null, null, null, 2, 480, null],
  ]);
  const [w] = all("SELECT * FROM workouts WHERE id = '2026-01-01 18:30'");
  assert.deepEqual([w.title, w.duration_min, w.origin], ['Push', 60, 'hevy']);
});

test('a workout already imported from the CSV is not doubled', async () => {
  await runImport(file('hevy.csv', 'title,start_time,end_time,description,exercise_title,set_index,set_type,weight_kg,reps\nPush,"1 Jul 2026, 19:30","1 Jul 2026, 20:30",,Bench Press (Barbell),0,normal,75,5\n'));
  await sync(fakeHevy({ workouts: [workout('a', '2026-07-01T17:30:00Z')] }));
  assert.deepEqual(ids(), ['2026-07-01 19:30']);
  assert.equal(all('SELECT * FROM workouts').length, 1);
  assert.equal(all('SELECT MAX(weight_kg) kg FROM strength_sets')[0].kg, 80);
});

test('a workout abroad matches the one from Apple Health', async () => {
  writeWorkouts([{ start: '2026-02-10 08:02:00 -0500', end: '2026-02-10 09:00:00 -0500', type: 'Traditional Strength Training', duration_min: 58, source: 'Hevy' }], 'export');
  await sync(fakeHevy({ workouts: [workout('ny', '2026-02-10T13:00:00Z')] }));
  assert.deepEqual(ids(), ['2026-02-10 08:00']);
  assert.equal(all('SELECT * FROM workouts').length, 1);
});

test('later syncs apply edits, moves and deletions', async () => {
  await sync(fakeHevy({ workouts: [workout('a', '2026-01-03T10:00:00Z'), workout('b', '2026-01-02T10:00:00Z'), workout('c', '2026-01-01T10:00:00Z')] }));
  const fake = fakeHevy({ events: [
    { type: 'deleted', id: 'c' },
    { type: 'updated', workout: workout('b', '2026-01-02T12:00:00Z') },
    { type: 'updated', workout: workout('a', '2026-01-03T10:00:00Z', { kg: 90 }) },
    { type: 'updated', workout: workout('c', '2026-01-01T10:00:00Z') }, // older than its deletion
    { type: 'updated', workout: workout('d', '2026-01-04T10:00:00Z') },
    { type: 'deleted', id: 'never-seen' },
  ] });
  assert.deepEqual(await sync(fake), { sessions: 3, sets: 9, deleted: 1 });
  assert.match(fake.calls[0], /events\?since=20/);
  assert.deepEqual(ids(), ['2026-01-02 13:00', '2026-01-03 11:00', '2026-01-04 11:00']);
  assert.deepEqual(all('SELECT id FROM workouts ORDER BY id').map(w => w.id), ids());
  assert.equal(all("SELECT MAX(weight_kg) kg FROM strength_sets WHERE session_id = '2026-01-03 11:00'")[0].kg, 90);
});

test('an empty account is fine; a sync that breaks off starts over next time', async () => {
  assert.equal((await sync(fakeHevy({ before: () => new Response('', { status: 404 }) }))).sessions, 0);
  db.exec("DELETE FROM settings WHERE key = 'hevy_synced'");
  const workouts = Array.from({ length: 12 }, (_, i) => workout(`w${i}`, `2026-01-${10 + i}T10:00:00Z`));
  await assert.rejects(sync(fakeHevy({ workouts, before: u => { if (u.searchParams.get('page') === '2') throw new TypeError('offline'); } })), /reach Hevy/);
  assert.equal(getSetting('hevy_synced'), null);
  let limited = 2;
  assert.equal((await sync(fakeHevy({ workouts, before: () => (limited-- > 0 ? new Response('', { status: 429 }) : null) }))).sessions, 12);
  await assert.rejects(sync(fakeHevy({ before: () => Response.json({ something: 'new' }) })), /format/);
});

test('connecting checks the key, imports, and never shows the key again', async () => {
  let key = null, refreshed = 0;
  const keys = { read: () => key, write: k => { key = k; }, remove: () => { key = null; } };
  const hevy = hevyConnection(keys, { ...fakeHevy({ workouts: [workout('a', '2026-01-03T10:00:00Z')] }), changed: () => refreshed++ });
  await assert.rejects(hevy.connect(''), /Paste/);
  await assert.rejects(hevy.connect('bad'), e => e.status === 400 && /didn’t accept/.test(e.message));
  assert.equal(key, null);

  const first = await hevy.handle('PUT', async () => ({ key: ' good ' }));
  assert.deepEqual([first.connected, first.running], [true, true]);
  while ((await hevy.status()).running) await new Promise(r => setTimeout(r, 5));
  const s = await hevy.status();
  assert.equal(s.result.sessions, 1);
  assert.equal(refreshed, 1);
  assert.ok(s.lastSync);
  assert.ok(!JSON.stringify(s).includes('good'));

  assert.equal((await hevy.handle('DELETE')).connected, false);
  assert.equal(key, null);
  assert.equal(ids().length, 1); // what was imported stays
});

test('workouts alone are enough to open the dashboard', async () => {
  const { handleApi } = await import('../lib/api.js');
  await sync(fakeHevy({ workouts: [workout('a', '2026-01-03T10:00:00Z'), workout('b', '2026-01-01T10:00:00Z')] }));
  let body;
  await handleApi({ method: 'GET' }, { writeHead() {}, end: x => { body = JSON.parse(x); } }, new URL('http://coach/api/meta'));
  assert.deepEqual(body.range, { first: '2026-01-01', last: '2026-01-03', days: 2 });
});
