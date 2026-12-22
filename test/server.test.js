import { tmp } from './helpers.js';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

const PORT = 4500 + (process.pid % 400);
const BASE = `http://127.0.0.1:${PORT}`;
let server;

before(async () => {
  server = spawn(process.execPath, ['--no-warnings', path.join(import.meta.dirname, '..', 'server.js')], { env: { ...process.env, DATA_DIR: tmp, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${BASE}/api/meta`).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => server.kill());

// fetch() won't let a test set Host, so use http directly
const status = (pathname, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject).end();
});

test('only this machine’s own pages may use the API', async () => {
  assert.equal(await status('/api/meta'), 200);
  assert.equal(await status('/api/meta', { host: 'evil.example' }), 403);
  assert.equal(await status('/api/goals', { origin: 'https://evil.example' }, 'PUT'), 403);
  assert.equal(await status('/api/meta', { origin: `http://localhost:${PORT}` }), 200);
});

test('daily goals are validated and saved', async () => {
  const put = goals => fetch(`${BASE}/api/daily-goals`, { method: 'PUT', body: JSON.stringify({ goals }) });
  assert.equal((await put({ steps: 1 })).status, 400);
  assert.equal((await put({ nonsense: 5 })).status, 400);
  assert.deepEqual((await (await put({ steps: 9000 })).json()).goals, { steps: 9000 });
});

test('pages and downloads are served', async () => {
  for (const p of ['/', '/explore', '/records', '/api/records', '/api/export/workouts.ics', '/api/export/backup.db', '/api/export/summary.md']) {
    assert.equal(await status(p), 200, p);
  }
});

test('files outside public/ are not served', async () => {
  assert.equal(await status('/../server.js'), 404);
  assert.equal(await status('/%2e%2e/package.json'), 404);
});
