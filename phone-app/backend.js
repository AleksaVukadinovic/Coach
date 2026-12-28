// Coach's server side, running in a worker in the browser: the same lib/ code, minus HTTP.
import { exportFile, restoreFile } from 'node:sqlite';
import { mount } from 'node:fs';
import fs from 'node:fs';
import { db } from '../lib/db.js';
import { handleApi } from '../lib/api.js';
import { runImport } from '../lib/runImport.js';
import { hevyConnection } from '../lib/hevySync.js';
import { privateFile } from './privateFile.js';

const hevy = hevyConnection(privateFile('hevy-key'));

export async function request({ method, url, body }) {
  const { pathname } = new URL(url, 'http://coach');
  if (pathname === '/api/export/backup.db') {
    return { status: 200, headers: { 'Content-Type': 'application/vnd.sqlite3', 'Content-Disposition': `attachment; filename="coach-backup-${new Date().toLocaleDateString('sv')}.db"` }, body: exportFile(db.path) };
  }
  const answer = {};
  const req = { method, async* [Symbol.asyncIterator]() { if (body) yield Buffer.from(body); } };
  const res = {
    writeHead(status, headers) { Object.assign(answer, { status, headers }); },
    end(content) { answer.body = content; },
  };
  try {
    if (pathname === '/api/hevy') return { status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await hevy.handle(method, () => JSON.parse(body))) };
    await handleApi(req, res, new URL(url, 'http://coach'));
  } catch (e) {
    console.error(e);
    return { status: e.status || 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: e.message }) };
  }
  return answer;
}

export async function importFile(file, onProgress) {
  if (await file.slice(0, 15).text() === 'SQLite format 3') {
    restoreFile(db, new Uint8Array(await file.arrayBuffer()));
    return { kind: 'backup' };
  }
  const path = `/import/${file.name}`;
  mount(path, file);
  try {
    return await runImport(path, onProgress);
  } finally {
    fs.rmSync(path);
  }
}
