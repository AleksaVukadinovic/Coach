import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { db, DATA_DIR, getSetting, setSetting, writeDaily, transaction, VISIBLE } from './lib/db.js';
import { METRICS, CATEGORIES, INFO } from './lib/metrics.js';
import { runImport } from './lib/runImport.js';
import { flagSleepOutliers, ignoredNights, includeNight } from './lib/sleep.js';
import { readinessSeries } from './lib/readiness.js';
import { workoutKinds } from './lib/workoutKind.js';
import { computeInsights } from './lib/insights.js';
import { sessionForWorkout, workoutIdsWithSets, renameExercise } from './lib/hevy.js';
import { strengthOverview, exerciseDetail, setMuscle, monthlyReport, reportMonths, MUSCLES } from './lib/strength.js';
import { ingestHealthAutoExport } from './lib/ingest.js';
import { garminStatus, connectGarmin, disconnectGarmin, runGarminSync } from './lib/garminSync.js';
import { phoneEnabled, setPhoneEnabled, newPairingCode, pairDevice, isPairedToken, removeDevice, deviceToken, deviceCookie, phoneStatus, manifest } from './lib/phone.js';
import { trainingLoad } from './lib/load.js';
import { buildCalendar } from './lib/calendar.js';
import { goalProgress, setDailyGoals, records } from './lib/records.js';
import { buildMarkdown, buildDailyCsv, buildWorkoutsCsv, buildStrengthCsv, writeExports, EXPORT_DIR } from './lib/exporter.js';

const PORT = Number(process.env.PORT || 4242);
const PHONE_PORT = Number(process.env.PHONE_PORT || PORT + 1);
const HOST = process.env.HOST || '127.0.0.1';
const SYNC_TOKEN = process.env.SYNC_TOKEN || '';
const PUBLIC = path.join(import.meta.dirname, 'public');
const UPLOADS = path.join(DATA_DIR, 'uploads');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

let importState = { state: 'idle' };

const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

async function readJson(req, limit = 256 << 20) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Payload too large'), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

// This computer's own pages need no login, so make sure a request really comes from one:
// a foreign Host header means DNS rebinding, a foreign Origin means another website is posting to us.
// Everything else has to come from a paired phone (see lib/phone.js).
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
function isTrustedRequest(req) {
  if (!LOCAL_HOST.test(req.headers.host || '')) return false;
  const origin = req.headers.origin;
  return !origin || LOCAL_HOST.test(origin.replace(/^https?:\/\//, ''));
}

const isLocal = req => isLoopback(req.socket.remoteAddress) && isTrustedRequest(req);
const isSameSite = req => !req.headers.origin || req.headers.origin.replace(/^https?:\/\//, '') === req.headers.host;

// What a phone may load before it is paired: the pairing page and its looks, no data
const PAIR_FILES = new Set(['/pair', '/pair.js', '/theme.js', '/app.css', '/features.css', '/themes.css', '/icon-180.png', '/icon-512.png']);

const syncToken = (req, url) => req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.headers['x-sync-token'] || url.searchParams.get('token');
const isLoopback = addr => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

function refreshExports() {
  try { writeExports(); } catch (e) { console.error('Export refresh failed:', e); }
}

const GARMIN_EVERY_MS = 3 * 3600e3;
const syncGarminNow = () => { runGarminSync(refreshExports); };

function meta(remote) {
  const range = db.prepare('SELECT MIN(date) first, MAX(date) last, COUNT(DISTINCT date) days FROM daily').get();
  const present = new Set(db.prepare('SELECT DISTINCT metric FROM daily').all().map(r => r.metric));
  const last = kind => db.prepare('SELECT at, detail, days, workouts FROM imports WHERE kind = ? ORDER BY at DESC LIMIT 1').get(kind) || null;
  return {
    metrics: METRICS.filter(m => present.has(m.key)).map(({ key, label, unit, category, agg, better, decimals }) => ({ key, label, unit, category, agg, better, decimals })),
    categories: CATEGORIES,
    range,
    remote, // opened from a paired phone rather than on this computer
    workouts: db.prepare('SELECT COUNT(*) n FROM workouts').get().n,
    lastExport: last('export'),
    lastSync: last('sync'),
    lastHevy: last('hevy'),
    lastGarmin: last('garmin'),
    exportDir: EXPORT_DIR,
    info: INFO, // ⓘ tooltip text per metric key
    syncProtected: !!SYNC_TOKEN,
    calorieBudget: Number(getSetting('calorie_budget')) || null,
    micronutrients: METRICS.filter(m => m.micro).map(({ key, label, unit, micro, dv, decimals, better }) => ({ key, label, unit, micro, dv, decimals, better })),
  };
}

// Pairing and managing phones is only possible on this computer
async function handlePhone(req, res, p) {
  const device = /^\/api\/phone\/devices\/([\w-]+)$/.exec(p)?.[1];
  if (p === '/api/phone' && req.method === 'PUT') { setPhoneEnabled(true); newPairingCode(); await listenForPhones(); }
  else if (p === '/api/phone' && req.method === 'DELETE') { setPhoneEnabled(false); stopListeningForPhones(); }
  else if (p === '/api/phone/code' && req.method === 'POST') newPairingCode();
  else if (device && req.method === 'DELETE') removeDevice(device);
  else if (p !== '/api/phone' || req.method !== 'GET') return send(res, 404, { error: 'Not found' });
  return send(res, 200, phoneStatus(PHONE_PORT, phoneError));
}

async function pair(req, res) {
  const { code, token: saved } = await readJson(req, 1e4);
  const token = saved ? (isPairedToken(saved) ? saved : null) : pairDevice(code, req.headers['user-agent']);
  if (!token) return send(res, 401, { error: saved ? 'This phone was disconnected. Enter a new code.' : 'That code is wrong or has expired.' });
  const secure = req.headers['x-forwarded-proto'] === 'https';
  return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': deviceCookie(token, secure) });
}

async function handleApi(req, res, url, local) {
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);

  if (p === '/api/meta') return send(res, 200, meta(!local));
  if (local && (p === '/api/phone' || p.startsWith('/api/phone/'))) return handlePhone(req, res, p);

  if (p === '/api/daily') {
    const rows = db.prepare(`SELECT date, metric, value FROM daily WHERE date BETWEEN ? AND ? AND ${VISIBLE} ORDER BY date`)
      .all(q.from || '0000-00-00', q.to || '9999-99-99');
    const series = {};
    for (const r of rows) (series[r.metric] ||= []).push([r.date, r.value]);
    return send(res, 200, { series });
  }

  if (p === '/api/workouts') {
    const list = db.prepare('SELECT id, date, start, end, type, title, duration_min, distance_km, energy_kcal, avg_hr, max_hr, source, origin FROM workouts WHERE date BETWEEN ? AND ? ORDER BY start DESC')
      .all(q.from || '0000-00-00', q.to || '9999-99-99');
    const withSets = workoutIdsWithSets(list);
    const kinds = workoutKinds(list);
    return send(res, 200, list.map(w => ({ ...w, has_sets: withSets.has(w.id), kind: kinds.get(w.id) })));
  }

  if (p.startsWith('/api/workouts/')) {
    const w = db.prepare('SELECT * FROM workouts WHERE id = ?').get(decodeURIComponent(p.slice('/api/workouts/'.length)));
    if (!w) return send(res, 404, { error: 'Workout not found' });
    const route = db.prepare('SELECT points FROM workout_routes WHERE workout_id = ?').get(w.id);
    return send(res, 200, {
      ...w,
      hr_series: w.hr_series ? JSON.parse(w.hr_series) : [],
      details: w.details ? JSON.parse(w.details) : {},
      route: route ? JSON.parse(route.points) : [],
      strength: sessionForWorkout(w.start),
    });
  }

  if (p === '/api/import' && req.method === 'POST') {
    if (importState.state === 'running' || importState.state === 'uploading') return send(res, 409, { error: 'An import is already running' });
    fs.mkdirSync(UPLOADS, { recursive: true });
    const file = path.join(UPLOADS, `upload-${Date.now()}`);
    importState = { state: 'uploading', bytes: 0 };
    await pipeline(req, fs.createWriteStream(file));
    importState = { state: 'running', bytes: 0, records: 0, started: Date.now() };
    send(res, 202, { ok: true });
    runImport(file, prog => { importState = { ...importState, ...prog }; })
      .then(result => { importState = { state: 'done', ...result }; refreshExports(); })
      .catch(e => { console.error(e); importState = { state: 'error', error: e.message }; })
      .finally(() => fs.rm(file, { force: true }, () => {}));
    return;
  }

  if (p === '/api/import/status') return send(res, 200, importState);

  if (p === '/api/garmin') {
    if (req.method === 'PUT') { await connectGarmin((await readJson(req, 1e5)).key); syncGarminNow(); }
    else if (req.method === 'POST') syncGarminNow();
    else if (req.method === 'DELETE') disconnectGarmin();
    return send(res, 200, garminStatus());
  }

  if (p === '/api/ingest' && req.method === 'POST') {
    const result = ingestHealthAutoExport(await readJson(req));
    flagSleepOutliers();
    refreshExports();
    console.log(`[sync] ${result.points} points → ${result.values} daily values, ${result.workouts} workouts`);
    return send(res, 200, { ok: true, ...result });
  }

  if (p === '/api/strength') {
    const all = { from: q.from || '0000-00-00', to: q.to || '9999-99-99', prevFrom: q.prevFrom || null, prevTo: q.prevTo || null };
    return send(res, 200, strengthOverview(all));
  }
  if (p === '/api/strength/exercise') {
    const d = exerciseDetail(q.name || '');
    return d ? send(res, 200, d) : send(res, 404, { error: 'Exercise not found' });
  }
  if (p === '/api/strength/muscle' && req.method === 'PUT') {
    const { exercise, muscle } = await readJson(req);
    if (!exercise || (muscle && ![...MUSCLES, 'Other', 'Cardio'].includes(muscle))) return send(res, 400, { error: 'Unknown muscle group' });
    setMuscle(exercise, muscle || null);
    refreshExports();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/strength/rename' && req.method === 'PUT') {
    const { from, to } = await readJson(req);
    const name = String(to || '').trim().replace(/\s+/g, ' ');
    if (!from || !name || name.length > 80) return send(res, 400, { error: 'Give the exercise a name (up to 80 characters)' });
    renameExercise(from, name);
    refreshExports();
    return send(res, 200, { ok: true, name });
  }
  if (p === '/api/report') {
    const months = reportMonths();
    const month = /^\d{4}-\d{2}$/.test(q.month || '') ? q.month : months[0];
    return month ? send(res, 200, monthlyReport(month)) : send(res, 200, { months: [] });
  }

  if (p === '/api/profile') {
    const body = METRICS.filter(m => m.category === 'body');
    const series = {};
    // Hidden readings are included (4th element true) so they can be reviewed and unhidden
    for (const r of db.prepare(`SELECT date, metric, value, origin, NOT ${VISIBLE} AS hidden FROM daily WHERE metric IN (${body.map(() => '?').join(',')}) ORDER BY date`).all(...body.map(m => m.key))) {
      (series[r.metric] ||= []).push([r.date, r.value, r.origin, !!r.hidden]);
    }
    return send(res, 200, {
      dob: getSetting('profile_dob'),
      sex: getSetting('profile_sex'),
      metrics: body.map(({ key, label, unit, better, decimals, manual }) => ({ key, label, unit, better, decimals, manual: !!manual })),
      series,
      charts: JSON.parse(getSetting('profile_charts', 'null')), // ordered list of measurements shown as charts
      goals: JSON.parse(getSetting('measurement_goals', '{}')),
    });
  }

  if (p === '/api/profile/charts' && req.method === 'PUT') {
    const { charts } = await readJson(req);
    if (!Array.isArray(charts) || charts.length > 30 || !charts.every(k => /^\w{1,30}$/.test(k))) return send(res, 400, { error: 'Bad chart list' });
    setSetting('profile_charts', JSON.stringify([...new Set(charts)]));
    return send(res, 200, { ok: true });
  }

  // Goal per measurement: { target, by? }. The value at the time the goal was first set is kept as its start.
  const gm = /^\/api\/profile\/goals\/(\w+)$/.exec(p);
  if (gm) {
    const goals = JSON.parse(getSetting('measurement_goals', '{}'));
    if (req.method === 'DELETE') delete goals[gm[1]];
    else if (req.method === 'PUT') {
      const { target, by, start } = await readJson(req);
      const t = Number(target);
      if (!(t > 0) || (by && !/^\d{4}-\d{2}-\d{2}$/.test(by))) return send(res, 400, { error: 'Need a positive target and an optional YYYY-MM-DD date' });
      const prev = goals[gm[1]];
      goals[gm[1]] = {
        target: t, by: by || null,
        start: prev?.start ?? (Number.isFinite(Number(start)) ? Number(start) : null),
        set_at: prev?.set_at ?? new Date().toLocaleDateString('sv'),
      };
    }
    setSetting('measurement_goals', JSON.stringify(goals));
    refreshExports();
    return send(res, 200, { ok: true, goals });
  }

  if (p === '/api/measurements' && req.method === 'PUT') {
    const { date, metric, value } = await readJson(req);
    const m = METRICS.find(x => x.key === metric && x.category === 'body');
    const v = Number(value);
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !(v > 0)) return send(res, 400, { error: 'Need a date, a body measurement and a positive value' });
    writeDaily([{ date, metric, value: v }], 'manual');
    refreshExports();
    return send(res, 200, { ok: true });
  }

  if (p === '/api/daily-goals') {
    if (req.method === 'PUT') {
      setDailyGoals((await readJson(req)).goals);
      refreshExports();
    }
    return send(res, 200, goalProgress());
  }
  if (p === '/api/load') return send(res, 200, trainingLoad(q.from, q.to));
  if (p === '/api/records') return send(res, 200, records());
  if (p === '/api/export/workouts.ics') return send(res, 200, buildCalendar(), 'text/calendar; charset=utf-8', { 'Content-Disposition': 'attachment; filename="coach-workouts.ics"' });
  if (p === '/api/export/backup.db') {
    // VACUUM INTO writes a consistent single-file copy even while the database is in use
    const file = path.join(DATA_DIR, `backup-${Date.now()}.db`);
    db.prepare('VACUUM INTO ?').run(file);
    try {
      return send(res, 200, fs.readFileSync(file), 'application/vnd.sqlite3', { 'Content-Disposition': `attachment; filename="coach-backup-${new Date().toLocaleDateString('sv')}.db"` });
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  if (p === '/api/readiness') return send(res, 200, readinessSeries(q.from, q.to));
  if (p === '/api/insights') return send(res, 200, computeInsights());
  if (p === '/api/sleep/ignored') return send(res, 200, ignoredNights());
  const sk = /^\/api\/sleep\/include\/(\d{4}-\d{2}-\d{2})$/.exec(p);
  if (sk && req.method === 'POST') {
    includeNight(sk[1]);
    refreshExports();
    return send(res, 200, { ok: true });
  }

  // Hide / unhide readings: { items: [{ date, metric }], hidden: true|false }
  if (p === '/api/hidden' && req.method === 'PUT') {
    const { items = [], hidden = true } = await readJson(req);
    const add = db.prepare('INSERT OR IGNORE INTO hidden_readings (date, metric, hidden_at) VALUES (?, ?, ?)');
    const del = db.prepare('DELETE FROM hidden_readings WHERE date = ? AND metric = ?');
    const now = new Date().toISOString();
    transaction(() => {
      for (const { date, metric } of items) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\w+$/.test(metric || '')) continue;
        hidden ? add.run(date, metric, now) : del.run(date, metric);
      }
    });
    refreshExports();
    return send(res, 200, { ok: true });
  }

  const mm = /^\/api\/measurements\/(\d{4}-\d{2}-\d{2})\/(\w+)$/.exec(p);
  if (mm && req.method === 'DELETE') {
    db.prepare("DELETE FROM daily WHERE date = ? AND metric = ? AND origin = 'manual'").run(mm[1], mm[2]);
    refreshExports();
    return send(res, 200, { ok: true });
  }

  if (p === '/api/goals') {
    if (req.method === 'PUT') {
      setSetting('goals', String((await readJson(req)).text ?? ''));
      refreshExports();
    }
    return send(res, 200, { text: getSetting('goals', '') });
  }

  if (p === '/api/nutrition/budget') {
    if (req.method === 'DELETE') {
      setSetting('calorie_budget', '');
      refreshExports();
      return send(res, 200, { ok: true, calorieBudget: null });
    }
    if (req.method === 'PUT') {
      const { budget } = await readJson(req);
      if (budget == null || budget === '') {
        setSetting('calorie_budget', '');
        refreshExports();
        return send(res, 200, { ok: true, calorieBudget: null });
      }
      const n = Math.round(Number(budget));
      if (!Number.isFinite(n) || n < 100 || n > 20000) return send(res, 400, { error: 'Enter a daily calorie budget between 100 and 20,000 kcal' });
      setSetting('calorie_budget', String(n));
      refreshExports();
      return send(res, 200, { ok: true, calorieBudget: n });
    }
    return send(res, 200, { calorieBudget: Number(getSetting('calorie_budget')) || null });
  }

  if (p === '/api/journal' && req.method === 'GET') {
    return send(res, 200, db.prepare('SELECT id, start, end, tag, text FROM journal_entries ORDER BY start DESC, id DESC LIMIT ?').all(Number(q.limit) || 200));
  }

  // Create (POST /api/journal) or edit (PUT /api/journal/:id) an entry: { start, end?, tag?, text? }
  const je = p === '/api/journal' && req.method === 'POST' ? 'new' : /^\/api\/journal\/(\d+)$/.exec(p)?.[1];
  if (je && (req.method === 'POST' || req.method === 'PUT')) {
    const b = await readJson(req);
    const start = b.start, end = b.end || b.start;
    const tag = String(b.tag || '').trim().slice(0, 40) || null, text = String(b.text || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return send(res, 400, { error: 'Need a start date and an end date on or after it' });
    if (!tag && !text) return send(res, 400, { error: 'Add a note or pick a tag' });
    const now = new Date().toISOString();
    if (je === 'new') db.prepare('INSERT INTO journal_entries (start, end, tag, text, updated_at) VALUES (?, ?, ?, ?, ?)').run(start, end, tag, text, now);
    else db.prepare('UPDATE journal_entries SET start = ?, end = ?, tag = ?, text = ?, updated_at = ? WHERE id = ?').run(start, end, tag, text, now, Number(je));
    refreshExports();
    return send(res, 200, { ok: true });
  }
  if (je && je !== 'new' && req.method === 'DELETE') {
    db.prepare('DELETE FROM journal_entries WHERE id = ?').run(Number(je));
    refreshExports();
    return send(res, 200, { ok: true });
  }

  if (p === '/api/export/summary.md') {
    const opts = { dailyDays: Number(q.dailyDays) || 30, weeks: Number(q.weeks) || 26, workoutDays: Number(q.workoutDays) || 90 };
    const disp = q.download ? { 'Content-Disposition': 'attachment; filename="health_summary.md"' } : {};
    return send(res, 200, buildMarkdown(opts), 'text/markdown; charset=utf-8', disp);
  }
  if (p === '/api/export/daily.csv') return send(res, 200, buildDailyCsv(), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="daily.csv"' });
  if (p === '/api/export/strength_sets.csv') return send(res, 200, buildStrengthCsv(), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="strength_sets.csv"' });
  if (p === '/api/export/workouts.csv') return send(res, 200, buildWorkoutsCsv(), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="workouts.csv"' });

  return send(res, 404, { error: 'Not found' });
}

async function onRequest(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const local = isLocal(req);
    const isSync = url.pathname === '/api/ingest' && SYNC_TOKEN && syncToken(req, url) === SYNC_TOKEN;
    if (!local && !isSync) {
      if (!phoneEnabled() || !isSameSite(req)) return send(res, 403, { error: 'Forbidden' });
      if (url.pathname === '/api/phone/pair' && req.method === 'POST') return await pair(req, res);
      if (!PAIR_FILES.has(url.pathname) && !isPairedToken(deviceToken(req))) {
        if (path.extname(url.pathname) || url.pathname.startsWith('/api/')) return send(res, 401, { error: 'This device isn’t connected to Coach' });
        return send(res, 302, '', 'text/plain', { Location: '/pair' });
      }
    }
    if (url.pathname === '/manifest.webmanifest') return send(res, 200, manifest(local ? null : deviceToken(req)), 'application/manifest+json');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url, local);

    // Page URLs like /workouts or /strength are handled by the app's router, so they all get index.html
    const isPage = url.pathname === '/' || !path.extname(url.pathname);
    const rel = url.pathname === '/pair' ? 'pair.html' : isPage ? 'index.html' : path.normalize(url.pathname).replace(/^[/\\]+/, '');
    const file = path.join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.message });
  }
}
const server = http.createServer(onRequest);

// Phones connect to a port of their own, open only while phone access is on
let phoneServer = null, phoneError = null;
function listenForPhones() {
  if (phoneServer) return;
  phoneError = null;
  phoneServer = http.createServer(onRequest);
  return new Promise(resolve => {
    phoneServer.once('error', e => {
      phoneServer = null;
      phoneError = e.code === 'EADDRINUSE' ? `Port ${PHONE_PORT} is in use by another program. Set PHONE_PORT to use a different one.` : e.message;
      console.error(`Phone access: ${phoneError}`);
      resolve();
    });
    phoneServer.listen(PHONE_PORT, () => { console.log(`Phone access is on, port ${PHONE_PORT}`); resolve(); });
  });
}
function stopListeningForPhones() {
  phoneServer?.close();
  phoneServer?.closeAllConnections();
  phoneServer = null;
  phoneError = null;
}

server.listen(PORT, HOST, () => {
  refreshExports();
  if (phoneEnabled()) listenForPhones();
  syncGarminNow();
  setInterval(syncGarminNow, GARMIN_EVERY_MS).unref();
  console.log(`Coach running at http://localhost:${PORT}`);
  console.log(`Data: ${DATA_DIR}`);
  if (HOST !== '127.0.0.1') console.log(`Phone sync endpoint: http://<this-mac-ip>:${PORT}/api/ingest ${SYNC_TOKEN ? '(token required)' : '(disabled: set SYNC_TOKEN)'}`);
});
