// Live sync from Garmin Connect through Garmin's official Personal API (read-only, for your own data).
// You create a key at https://connect.garmin.com/app/settings/personalApiToken; it's kept in data/garmin-key,
// not in the database, so database backups never contain it. The key is swapped for a 24-hour access token.
// Docs: https://developer.garmin.com/gc-developer-program/personal/personal-api/

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, DATA_DIR, getSetting, setSetting, addWorkouts, logImport } from './db.js';
import { entries, dailyRows, sleepRows, stressRows, batteryRows, hrvRows, vo2Rows, weightRows, toWorkout, writeGarminDaily } from './garmin.js';
import { parseFit, looksLikeFit } from './fit.js';
import { listZip, readEntry } from './zip.js';
import { flagSleepOutliers } from './sleep.js';

const BASE = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const KEY_FILE = path.join(DATA_DIR, 'garmin-key');
const PAUSE_MS = 300;        // between requests; Garmin limits the rate but doesn't publish it
const OVERLAP_DAYS = 3;      // re-read recent days, which the watch may have completed since
const MAX_YEARS = 15;
const FIT_PER_SYNC = 100;    // heart-rate traces and routes need one download per activity

db.exec(`CREATE TABLE IF NOT EXISTS garmin_activities (
  id    TEXT PRIMARY KEY,    -- Garmin's activity id
  start TEXT NOT NULL,
  fit   INTEGER NOT NULL DEFAULT 0 -- 1 once its .fit file has been read, or turned out not to exist
)`);

// Longest range to ask each service for at once, and how to read its answer. `unless`: only needed when the
// daily summaries didn't include that metric.
const SERVICES = [
  { key: 'daily', days: 90, path: (a, b) => `/usersummary-service/v2/dailysummaries?startDate=${a}&endDate=${b}`, rows: dailyRows },
  { key: 'steps', unless: 'steps', days: 28, path: (a, b) => `/usersummary-service/stats/steps/daily/${a}/${b}`, rows: l => dailyRows(l).filter(r => r.metric === 'steps' || r.metric === 'distance') },
  { key: 'sleep', days: 28, path: (a, b) => `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${a}&endDate=${b}`, rows: sleepRows },
  { key: 'hrv', days: 90, path: (a, b) => `/hrv-service/hrv/daily/${a}/${b}`, rows: hrvRows },
  { key: 'stress', unless: 'stress', days: 28, path: (a, b) => `/usersummary-service/stats/stress/daily/${a}/${b}`, rows: stressRows },
  { key: 'battery', unless: 'body_battery', days: 28, path: (a, b) => `/wellness-service/wellness/bodyBattery/reports/daily?startDate=${a}&endDate=${b}`, rows: batteryRows },
  { key: 'vo2', days: 90, path: (a, b) => `/metrics-service/metrics/maxmet/daily/${a}/${b}`, rows: vo2Rows },
  { key: 'weight', days: 90, path: (a, b) => `/weight-service/weight/range/${a}/${b}?includeAll=true`, rows: weightRows },
];

const pad = n => String(n).padStart(2, '0');
const isoDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const shift = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = (message, extra) => Object.assign(new Error(message), extra);

/* ---------- API client ---------- */

export class GarminApi {
  constructor(key, { fetch = globalThis.fetch, pause = PAUSE_MS } = {}) {
    Object.assign(this, { key, fetch, pause, token: null });
  }

  async authorise() {
    const res = await this.fetch(BASE + TOKEN_PATH, { method: 'POST', headers: { Authorization: `ApiKey ${this.key}` }, signal: AbortSignal.timeout(30000) })
      .catch(() => { throw fail('Couldn’t reach Garmin. Check your internet connection.'); });
    if (res.status === 429) throw fail('Garmin is limiting requests right now. Try again in a while.');
    if (res.status >= 400 && res.status < 500) throw fail('Garmin didn’t accept this API key. It may be mistyped, deleted or expired.', { badKey: true });
    if (!res.ok) throw fail(`Garmin’s sign-in service returned an error (${res.status}). Try again later.`);
    const text = (await res.text()).trim(); // the token itself, as plain text
    this.token = text.startsWith('{') ? JSON.parse(text).access_token : text.replace(/^"|"$/g, '');
    if (!this.token) throw fail('Garmin’s sign-in service returned no token.');
  }

  // null when Garmin has nothing there
  async get(pathname, type = 'json') {
    for (let attempt = 0, renewed = false; ; attempt++) {
      if (!this.token) await this.authorise();
      await sleep(this.pause);
      let res;
      try {
        res = await this.fetch(BASE + pathname, { headers: { Authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(60000) });
      } catch {
        if (attempt < 2) { await sleep(this.pause * 5); continue; }
        throw fail('Lost the connection to Garmin.', { stop: true });
      }
      if (res.status === 204 || res.status === 404) return null;
      if (res.status === 401 && !renewed) { renewed = true; this.token = null; continue; }
      if (res.status === 429 || res.status >= 500) {
        const wait = Number(res.headers.get('retry-after')) * 1000 || this.pause * 10 * 2 ** attempt;
        if (attempt < 3 && wait <= 60000) { await sleep(wait); continue; }
        if (res.status === 429) throw fail('Garmin is limiting requests right now. The next sync carries on from here.', { stop: true });
      }
      if (!res.ok) throw fail(`Garmin returned an error (${res.status})`, { status: res.status });
      if (type === 'bytes') return Buffer.from(await res.arrayBuffer());
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }
  }
}

/* ---------- Sync ---------- */

// Reads one service between two days, newest first. Without `from` it goes back in time until a whole year is empty.
async function readService(api, s, from, to, onRows) {
  let emptyDays = 0, seen = 0, read = 0;
  const first = from || shift(to, -365 * MAX_YEARS);
  for (let end = to; end >= first; ) {
    const start = [shift(end, 1 - s.days), first].sort().at(-1);
    let list;
    try {
      list = entries(await api.get(s.path(start, end)));
    } catch (e) {
      // Some services refuse dates from before you had a Garmin; what's newer is already saved
      if (!from && read && e.status === 400) break;
      throw e;
    }
    const rows = s.rows(list);
    seen += list.length;
    read += rows.length;
    if (rows.length) { onRows(rows); emptyDays = 0; } else emptyDays += s.days;
    if (!from && emptyDays >= 365) break;
    end = shift(start, -1);
  }
  return { seen, read };
}

async function readActivities(api, from, onPage) {
  const LIMIT = 100;
  for (let start = 0; ; start += LIMIT) {
    const doc = await api.get(`/activitylist-service/activities/search/activities?start=${start}&limit=${LIMIT}${from ? `&startDate=${from}` : ''}`);
    const list = entries(doc);
    if (list.length) onPage(list);
    if (list.length < LIMIT) return;
  }
}

// The activity's original recording comes as a zip with a .fit inside
async function readFit(api, id) {
  const zip = await api.get(`/download-service/files/activity/${id}`, 'bytes');
  if (!zip) return [];
  if (looksLikeFit(zip)) return parseFit(zip) || [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-garmin-'));
  try {
    const file = path.join(dir, 'activity.zip');
    fs.writeFileSync(file, zip);
    return listZip(file).filter(e => /\.fit$/i.test(e.name)).flatMap(e => parseFit(readEntry(file, e)) || []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Each part remembers how far it got, so one that fails is retried from there without holding up the others
export async function syncGarmin(api, { today = isoDay(new Date()), onProgress = () => {} } = {}) {
  const done = JSON.parse(getSetting('garmin_synced', '{}'));
  const since = key => (done[key] ? shift(done[key], -OVERLAP_DAYS) : null);
  const finish = key => { done[key] = today; setSetting('garmin_synced', JSON.stringify(done)); };
  const days = new Set(), warnings = [];
  let values = 0, workouts = 0;
  const attempt = async (label, fn) => {
    try { await fn(); } catch (e) {
      if (e.stop || e.badKey) throw e;
      warnings.push(`${label}: ${e.message}`);
    }
  };

  await api.authorise();
  try {
    const got = new Set(); // metrics the daily summaries already covered
    for (const s of SERVICES) {
      if (s.unless && got.has(s.unless)) { finish(s.key); continue; }
      onProgress({ step: s.key, values, workouts });
      await attempt(s.key, async () => {
        const { seen, read } = await readService(api, s, since(s.key), today, rows => {
          for (const r of rows) { days.add(r.date); got.add(r.metric); }
          values += writeGarminDaily(rows).values;
          onProgress({ step: s.key, values, workouts });
        });
        // Vo2, HRV and the like are legitimately blank on many days, daily summaries and sleep aren't
        if (seen > 7 && !read && (s.key === 'daily' || s.key === 'sleep')) throw new Error('Garmin’s answer wasn’t in a format Coach knows');
        finish(s.key);
      });
    }

    await attempt('activities', async () => {
      onProgress({ step: 'activities', values, workouts });
      const remember = db.prepare('INSERT OR IGNORE INTO garmin_activities (id, start) VALUES (?, ?)');
      await readActivities(api, since('activities'), list => {
        const found = list.map(a => [a.activityId, toWorkout(a)]).filter(([, w]) => w);
        workouts += addWorkouts(found.map(([, w]) => w), 'garmin').added;
        for (const [id, w] of found) if (id != null) remember.run(String(id), w.start);
        onProgress({ step: 'activities', values, workouts });
      });
      finish('activities');
    });

    const missing = db.prepare('SELECT id FROM garmin_activities WHERE fit = 0 ORDER BY start DESC LIMIT ?').all(FIT_PER_SYNC);
    const read = db.prepare('UPDATE garmin_activities SET fit = 1 WHERE id = ?');
    for (const [i, { id }] of missing.entries()) {
      onProgress({ step: 'recordings', at: i + 1, of: missing.length, values, workouts });
      await attempt(`activity ${id}`, async () => {
        let list;
        try { list = await readFit(api, id); } catch (e) {
          // A file that's refused or unreadable will be next time too
          if (!e.stop && !e.badKey && !(e.status >= 500)) read.run(id);
          throw e;
        }
        addWorkouts(list.map(w => ({ ...w, source: 'Garmin' })), 'file');
        read.run(id);
      });
    }
  } finally {
    flagSleepOutliers();
    if (values || workouts) logImport('garmin', 'Garmin Connect', days.size, values, workouts);
  }
  const waiting = db.prepare('SELECT COUNT(*) n FROM garmin_activities WHERE fit = 0').get().n;
  return { days: days.size, values, workouts, waiting, warnings };
}

/* ---------- Connection, used by the server ---------- */

const readKey = () => { try { return fs.readFileSync(KEY_FILE, 'utf8').trim() || null; } catch { return null; } };
let state = { running: false };

export function garminStatus() {
  return { connected: !!readKey(), lastSync: getSetting('garmin_last_sync'), ...state };
}

// Checks the key with Garmin before saving it
export async function connectGarmin(key, options) {
  key = String(key || '').trim();
  if (!key || /\s/.test(key)) throw fail('Paste the API key you created in Garmin Connect.', { status: 400 });
  try { await new GarminApi(key, options).authorise(); } catch (e) { throw fail(e.message, { status: e.badKey ? 400 : 502 }); }
  fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
  fs.chmodSync(KEY_FILE, 0o600);
  if (!state.running) state = { running: false };
}

// Forgets the key and how far it got (another account may come next); data that's already here stays
export function disconnectGarmin() {
  if (state.running) throw fail('A sync is running. Try again when it has finished.', { status: 409 });
  fs.rmSync(KEY_FILE, { force: true });
  db.exec("DELETE FROM settings WHERE key IN ('garmin_synced', 'garmin_last_sync')");
  state = { running: false };
}

// Runs one sync in the background; does nothing if one is running or Garmin isn't connected
export async function runGarminSync(onDone = () => {}, options) {
  const key = readKey();
  if (!key || state.running) return;
  state = { running: true };
  try {
    const result = await syncGarmin(new GarminApi(key, options), { onProgress: progress => { state = { running: true, progress }; } });
    setSetting('garmin_last_sync', new Date().toISOString());
    state = { running: false, result };
    if (result.warnings.length) console.warn(`[garmin] ${result.warnings.join('; ')}`);
  } catch (e) {
    console.error('[garmin]', e.message);
    state = { running: false, error: e.message };
  }
  onDone();
}
