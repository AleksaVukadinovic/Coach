// Direct import from Hevy through its official API, which needs a Hevy Pro account: the first sync reads every
// workout, later ones only what was added, edited or deleted since.
// You create a key at https://hevy.com/settings?developer. Where it's kept is up to the caller (a file on the
// computer, private storage on the phone), but never in the database, so backups don't contain it.
// Docs: https://api.hevyapp.com/docs/

import { db, getSetting, setSetting, transaction, MATCH_WINDOW_MIN } from './db.js';
import { saveStrengthSessions } from './hevy.js';

const BASE = 'https://api.hevyapp.com';
const PAGE_SIZE = 10;         // the most Hevy allows
const OVERLAP_MS = 10 * 60e3; // in case this clock and Hevy's differ

db.exec(`CREATE TABLE IF NOT EXISTS hevy_workouts (
  id         TEXT PRIMARY KEY, -- Hevy's workout id
  session_id TEXT NOT NULL     -- strength_sessions.id it was saved as
)`);

const pad = n => String(n).padStart(2, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = (message, extra) => Object.assign(new Error(message), extra);

/* ---------- API client ---------- */

export class HevyApi {
  // fetch is wrapped because browsers refuse to run it as another object's method
  constructor(key, { fetch = (...args) => globalThis.fetch(...args), pause = 1000 } = {}) {
    Object.assign(this, { key, fetch, pause });
  }

  // null when Hevy has nothing there
  async get(pathname) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await this.fetch(BASE + pathname, { headers: { 'api-key': this.key }, signal: AbortSignal.timeout(30000) });
      } catch {
        if (attempt < 2) { await sleep(this.pause); continue; }
        throw fail('Couldn’t reach Hevy. Check your internet connection, or import a file instead.');
      }
      if (res.status === 401 || res.status === 403) throw fail('Hevy didn’t accept this API key. It may be mistyped or deleted, or your Hevy Pro may have ended.', { badKey: true });
      if (res.status === 404) return null;
      if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(this.pause * 2 ** attempt); continue; }
      if (res.status === 429) throw fail('Hevy is limiting requests right now. Try again in a while.');
      if (!res.ok) throw fail(`Hevy returned an error (${res.status}). Try again later.`);
      return res.json();
    }
  }

  check() { return this.get('/v1/workouts/count'); }

  async pages(pathname, key, onPage = () => {}) {
    const out = [];
    for (let page = 1, of = 1; page <= of; page++) {
      const doc = await this.get(`${pathname}${pathname.includes('?') ? '&' : '?'}page=${page}&pageSize=${PAGE_SIZE}`);
      if (!doc) break; // an account with nothing in it has no first page
      if (!Array.isArray(doc[key])) throw fail('Hevy’s answer wasn’t in a format Coach knows.');
      out.push(...doc[key]);
      of = doc.page_count;
      onPage(page, of);
    }
    return out;
  }
}

/* ---------- Sync ---------- */

// Hevy's API gives the moment in UTC, but Coach files workouts under the time on the wall. If the same workout is
// already here with its time zone (from Apple Health or Garmin), that one is used, so trips abroad come out right.
function wallClock() {
  const known = db.prepare('SELECT start FROM workouts').all().flatMap(({ start }) => {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-])(\d{2}):?(\d{2})$/.exec(start);
    return m ? [{ at: Date.parse(`${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`), offset: (m[3] === '-' ? -1 : 1) * (m[4] * 60 + +m[5]) }] : [];
  });
  return at => {
    const same = known.find(w => Math.abs(w.at - at) <= MATCH_WINDOW_MIN * 60e3);
    const offset = same ? same.offset : -new Date(at).getTimezoneOffset();
    const d = new Date(at + offset * 60e3);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  };
}

// The same shape as a session from Hevy's CSV export, with the same id, so the two never appear twice
function toSession(w, wall) {
  const from = Date.parse(w.start_time), to = Date.parse(w.end_time);
  if (!Number.isFinite(from)) return null;
  const start = wall(from);
  return {
    id: start, start, end: Number.isFinite(to) ? wall(to) : null, title: w.title || 'Workout', description: w.description || '',
    sets: (w.exercises || []).flatMap((e, i) => (e.sets || []).map((s, j) => ({
      exercise_index: i,
      exercise: e.title || 'Exercise',
      superset_id: e.superset_id != null ? String(e.superset_id) : null,
      exercise_notes: e.notes || null,
      set_index: s.index ?? j,
      set_type: s.type || 'normal',
      weight_kg: s.weight_kg ?? null,
      reps: s.reps ?? null,
      distance_km: s.distance_meters != null ? s.distance_meters / 1000 : null,
      duration_s: s.duration_seconds ?? null,
      rpe: s.rpe ?? null,
    }))),
  };
}

export async function syncHevy(api, { onProgress = () => {} } = {}) {
  const started = new Date();
  const since = getSetting('hevy_synced');
  const onPage = (page, of) => onProgress({ page, of });
  const changed = new Map(); // Hevy id -> workout, or null once deleted
  if (since) {
    const after = new Date(Date.parse(since) - OVERLAP_MS).toISOString();
    const events = await api.pages(`/v1/workouts/events?since=${encodeURIComponent(after)}`, 'events', onPage);
    for (const e of events.reverse()) { // newest came first
      if (e.type === 'deleted') changed.set(e.id, null);
      else if (e.workout) changed.set(e.workout.id, e.workout);
    }
  } else {
    for (const w of await api.pages('/v1/workouts', 'workouts', onPage)) changed.set(w.id, w);
  }

  const wall = wallClock(), sessions = new Map(), ids = new Map();
  for (const [id, w] of changed) {
    const s = w && toSession(w, wall);
    if (!s) continue;
    sessions.set(s.id, s);
    ids.set(id, s.id);
  }
  const savedAs = db.prepare('SELECT session_id FROM hevy_workouts WHERE id = ?');
  let deleted = 0;
  transaction(() => {
    for (const [id, w] of changed) {
      const old = savedAs.get(id)?.session_id;
      if (!old || old === ids.get(id)) continue;
      // Deleted in Hevy, or its start time was edited
      db.prepare('DELETE FROM strength_sets WHERE session_id = ?').run(old);
      db.prepare('DELETE FROM strength_sessions WHERE id = ?').run(old);
      db.prepare("DELETE FROM workouts WHERE id = ? AND origin = 'hevy'").run(old);
      db.prepare('DELETE FROM hevy_workouts WHERE id = ?').run(id);
      if (!w) deleted++;
    }
  });
  const saved = sessions.size ? saveStrengthSessions(sessions, 'Hevy') : { sessions: 0, sets: 0 };
  transaction(() => { for (const [id, session] of ids) db.prepare('INSERT OR REPLACE INTO hevy_workouts (id, session_id) VALUES (?, ?)').run(id, session); });
  setSetting('hevy_synced', started.toISOString());
  return { sessions: saved.sessions, sets: saved.sets, deleted };
}

/* ---------- Connection ---------- */

/** `keys` stores the API key: { read, write, remove }, which may be async. `changed` runs after a sync wrote something. */
export function hevyConnection(keys, { changed = () => {}, ...options } = {}) {
  let state = { running: false };

  const status = async () => ({ connected: !!(await keys.read()), lastSync: getSetting('hevy_synced'), ...state });

  // Runs one sync; does nothing if one is running or Hevy isn't connected
  async function sync() {
    if (state.running) return;
    state = { running: true };
    try {
      const key = await keys.read();
      if (!key) { state = { running: false }; return; }
      const result = await syncHevy(new HevyApi(key, options), { onProgress: progress => { state = { running: true, progress }; } });
      state = { running: false, result };
      if (result.sessions || result.deleted) changed();
    } catch (e) {
      console.error('[hevy]', e.message);
      state = { running: false, error: e.message };
    }
  }

  // Checks the key with Hevy before saving it
  async function connect(key) {
    key = String(key || '').trim();
    if (!key || /[^\x21-\x7e]/.test(key)) throw fail('Paste the API key you created in Hevy.', { status: 400 });
    try { await new HevyApi(key, options).check(); } catch (e) { throw fail(e.message, { status: e.badKey ? 400 : 502 }); }
    await keys.write(key);
    if (!state.running) state = { running: false };
  }

  // Forgets the key and how far it got (another account may come next); workouts that are already here stay
  async function disconnect() {
    if (state.running) throw fail('A sync is running. Try again when it has finished.', { status: 409 });
    await keys.remove();
    db.exec("DELETE FROM settings WHERE key = 'hevy_synced'; DELETE FROM hevy_workouts");
    state = { running: false };
  }

  // /api/hevy: GET status, PUT { key } to connect, POST to sync now, DELETE to disconnect
  async function handle(method, readBody) {
    if (method === 'PUT') { await connect((await readBody()).key); sync(); }
    else if (method === 'POST') sync();
    else if (method === 'DELETE') await disconnect();
    return status();
  }

  return { status, sync, connect, disconnect, handle };
}
