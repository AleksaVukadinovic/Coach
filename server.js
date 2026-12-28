import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { db, DATA_DIR } from './lib/db.js';
import { send, readJson, handleApi } from './lib/api.js';
import { runImport } from './lib/runImport.js';
import { flagSleepOutliers } from './lib/sleep.js';
import { ingestHealthAutoExport } from './lib/ingest.js';
import { garminStatus, connectGarmin, disconnectGarmin, runGarminSync } from './lib/garminSync.js';
import { hevyConnection } from './lib/hevySync.js';
import { phoneEnabled, setPhoneEnabled, newPairingCode, pairDevice, isPairedToken, removeDevice, deviceToken, deviceCookie, phoneStatus, manifest } from './lib/phone.js';
import { writeExports } from './lib/exporter.js';

const PORT = Number(process.env.PORT || 4242);
const PHONE_PORT = Number(process.env.PHONE_PORT || PORT + 1);
const HOST = process.env.HOST || '127.0.0.1';
const SYNC_TOKEN = process.env.SYNC_TOKEN || '';
const PUBLIC = path.join(import.meta.dirname, 'public');
const UPLOADS = path.join(DATA_DIR, 'uploads');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

let importState = { state: 'idle' };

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

const SYNC_EVERY_MS = 3 * 3600e3;
const syncGarminNow = () => { runGarminSync(refreshExports); };

// The key has a file of its own, so database backups don't contain it
const HEVY_KEY = path.join(DATA_DIR, 'hevy-key');
const hevy = hevyConnection({
  read: () => { try { return fs.readFileSync(HEVY_KEY, 'utf8').trim() || null; } catch { return null; } },
  write: key => { fs.writeFileSync(HEVY_KEY, key, { mode: 0o600 }); fs.chmodSync(HEVY_KEY, 0o600); },
  remove: () => fs.rmSync(HEVY_KEY, { force: true }),
}, { changed: refreshExports });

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

// Routes that only make sense with a server; the rest are in lib/api.js, shared with the phone app
async function handleServerApi(req, res, url, local) {
  const p = url.pathname;
  if (local && (p === '/api/phone' || p.startsWith('/api/phone/'))) return handlePhone(req, res, p);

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

  if (p === '/api/hevy') return send(res, 200, await hevy.handle(req.method, () => readJson(req, 1e5)));

  if (p === '/api/ingest' && req.method === 'POST') {
    const result = ingestHealthAutoExport(await readJson(req));
    flagSleepOutliers();
    refreshExports();
    console.log(`[sync] ${result.points} points → ${result.values} daily values, ${result.workouts} workouts`);
    return send(res, 200, { ok: true, ...result });
  }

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

  return handleApi(req, res, url, { remote: !local, changed: refreshExports });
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
    if (url.pathname.startsWith('/api/')) return await handleServerApi(req, res, url, local);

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
  const syncAll = () => { syncGarminNow(); hevy.sync(); };
  syncAll();
  setInterval(syncAll, SYNC_EVERY_MS).unref();
  console.log(`Coach running at http://localhost:${PORT}`);
  console.log(`Data: ${DATA_DIR}`);
  if (HOST !== '127.0.0.1') console.log(`Phone sync endpoint: http://<this-mac-ip>:${PORT}/api/ingest ${SYNC_TOKEN ? '(token required)' : '(disabled: set SYNC_TOKEN)'}`);
});
