// node:sqlite's DatabaseSync over SQLite's WebAssembly build. The file lives in the browser's private
// storage for this site (OPFS), which is on the phone and nowhere else.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

const sqlite3 = await sqlite3InitModule();
const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'coach', initialCapacity: 6 });

export class DatabaseSync {
  #cache = new Map(); // compiled statements by SQL: the app runs the same few hundred over and over
  constructor(path) { this.path = path; this.db = new pool.OpfsSAHPoolDb(path); }
  exec(sql) { this.db.exec(sql); }
  prepare(sql) {
    const statement = () => {
      let s = this.#cache.get(sql);
      if (!s) this.#cache.set(sql, s = this.db.prepare(sql));
      return s;
    };
    const run = (args, use) => {
      const s = statement();
      try {
        if (args.length) s.bind(args);
        return use(s);
      } finally {
        s.reset();
        s.clearBindings();
      }
    };
    return {
      run: (...args) => run(args, s => { s.step(); }),
      get: (...args) => run(args, s => (s.step() ? s.get({}) : undefined)),
      all: (...args) => run(args, s => { const rows = []; while (s.step()) rows.push(s.get({})); return rows; }),
    };
  }
  close() {
    for (const s of this.#cache.values()) s.finalize();
    this.#cache.clear();
    this.db.close();
  }
}

export const exportFile = path => pool.exportFile(path);

// Swaps in a backup made by Coach, after checking that it is one. The page must reload afterwards.
export function restoreFile(current, bytes) {
  const trial = '/restore.db';
  try {
    pool.importDb(trial, bytes);
    const db = new DatabaseSync(trial);
    try {
      if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('damaged');
      db.prepare('SELECT COUNT(*) FROM daily').get();
      db.prepare('SELECT COUNT(*) FROM settings').get();
    } finally { db.close(); }
  } catch {
    throw new Error('This isn’t a complete Coach backup.');
  } finally {
    pool.unlink(trial);
  }
  current.close();
  pool.importDb(current.path, bytes);
}
