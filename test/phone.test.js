import { tmp } from './helpers.js';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { qrMatrix } from '../lib/qr.js';

const PORT = 5000 + (process.pid % 400) * 2;
let server;

// Requests with a foreign Host are treated like another device, even when they arrive over loopback
const call = (pathname, { port = PORT, host = 'mac.local', method = 'GET', body, cookie, origin } = {}) => new Promise((resolve, reject) => {
  const headers = { host, ...(cookie && { cookie }), ...(origin && { origin }), ...(host.startsWith('mac') && { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)' }) };
  http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, r => {
    let text = '';
    r.on('data', c => (text += c)).on('end', () => {
      let json = null;
      try { json = JSON.parse(text); } catch {}
      resolve({ status: r.statusCode, json, text, location: r.headers.location, cookie: r.headers['set-cookie']?.[0].split(';')[0], rawCookie: r.headers['set-cookie']?.[0] });
    });
  }).on('error', reject).end(body && JSON.stringify(body));
});
const local = (pathname, method) => call(pathname, { host: 'localhost', method });
const pairWith = body => call('/api/phone/pair', { method: 'POST', body });

before(async () => {
  server = spawn(process.execPath, ['--no-warnings', path.join(import.meta.dirname, '..', 'server.js')], { env: { ...process.env, DATA_DIR: tmp, PORT: String(PORT), PHONE_PORT: String(PORT + 1), HOST: '127.0.0.1' }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await local('/api/meta').then(r => r.status === 200, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => server.kill());

test('phone access is off until it is turned on', async () => {
  assert.equal((await call('/')).status, 403);
  assert.equal((await pairWith({ code: 'ABCDEFGH' })).status, 403);
  await assert.rejects(call('/', { port: PORT + 1 }));
});

test('a phone pairs with a code that works once', async () => {
  const on = (await local('/api/phone', 'PUT')).json;
  assert.equal(on.enabled, true);
  assert.equal(on.error, null);

  assert.equal((await call('/', { port: PORT + 1 })).location, '/pair');
  assert.equal((await call('/pair')).status, 200);
  for (const p of ['/api/meta', '/api/export/backup.db', '/app.js', '/api/phone']) assert.equal((await call(p)).status, 401, p);

  const code = on.pairing?.code ?? assert.fail('no code: this machine has no network address');
  assert.equal((await pairWith({ code: 'WRONGONE' })).status, 401);
  const paired = await pairWith({ code: `${code.slice(0, 4)}-${code.slice(4).toLowerCase()}` });
  assert.equal(paired.status, 200);
  assert.match(paired.rawCookie, /HttpOnly; SameSite=Lax/);
  assert.equal((await pairWith({ code })).status, 401);

  const { cookie } = paired;
  assert.equal((await call('/api/meta', { cookie, port: PORT + 1 })).json.remote, true);
  assert.equal((await local('/api/meta')).json.remote, false);
  assert.equal((await call('/', { cookie })).status, 200);
  // Another website can't use the phone's cookie, and a phone can't manage phones
  assert.equal((await call('/api/goals', { cookie, method: 'PUT', origin: 'https://evil.example', body: {} })).status, 403);
  assert.equal((await call('/api/goals', { cookie, method: 'PUT', origin: 'http://mac.local', body: { text: 'hi' } })).status, 200);
  assert.equal((await call('/api/phone', { cookie })).status, 404);
  assert.equal((await call('/api/phone/code', { cookie, method: 'POST' })).status, 404);

  // The Home Screen app starts with the token, since it doesn't share Safari's cookies
  const start = (await call('/manifest.webmanifest', { cookie })).json.start_url;
  assert.equal((await pairWith({ token: start.split('#t=')[1] })).cookie, cookie);
  assert.equal((await call('/manifest.webmanifest')).status, 401);

  const { devices } = (await local('/api/phone')).json;
  assert.deepEqual(devices.map(d => d.name), ['iPhone']);
  assert.ok(!JSON.stringify(devices).includes('hash'));
  await local(`/api/phone/devices/${devices[0].id}`, 'DELETE');
  assert.equal((await call('/api/meta', { cookie })).status, 401);
});

test('guessing ends a code early', async () => {
  const { pairing } = (await local('/api/phone/code', 'POST')).json;
  for (let i = 0; i < 10; i++) await pairWith({ code: 'WRONGONE' });
  assert.equal((await pairWith({ code: pairing.code })).status, 401);
});

test('turning phone access off closes the port and locks phones out', async () => {
  const { pairing } = (await local('/api/phone/code', 'POST')).json;
  const { cookie } = await pairWith({ code: pairing.code });
  await local('/api/phone', 'DELETE');
  assert.equal((await call('/api/meta', { cookie })).status, 403);
  await assert.rejects(call('/', { port: PORT + 1 }));
});

test('QR codes grow with the text and refuse what does not fit', () => {
  assert.equal(qrMatrix('x').length, 21);
  assert.equal(qrMatrix('x'.repeat(106)).length, 37);
  assert.throws(() => qrMatrix('x'.repeat(107)), /Too long/);
});
