// Streams an Apple Health export (export.zip or export.xml) into daily aggregates.
// Exports can be several GB, so the XML is never held whole: it is decompressed as a stream, cut into
// pieces, and the pieces are parsed on several cores at once (see exportParser.js).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DayAggregator, parseTs } from './aggregate.js';
import { db, writeDaily, writeWorkouts, logImport, setSetting } from './db.js';
import { flagSleepOutliers } from './sleep.js';
import { parseGpx } from './workoutDetails.js';
import { listZip, readEntry, streamEntry } from './zip.js';
import { parsePiece } from './exportParser.js';

const PIECE = 4 << 20;

function openExport(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const magic = Buffer.alloc(2);
  fs.readSync(fd, magic, 0, 2, 0);
  fs.closeSync(fd);

  if (magic.toString() !== 'PK') {
    // A bare export.xml: routes are found only if the workout-routes folder sits beside it
    const readFile = rel => {
      const p = path.join(path.dirname(filePath), rel);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
    };
    return { stream: fs.createReadStream(filePath, { highWaterMark: 1 << 20 }), total: fs.statSync(filePath).size, readFile };
  }
  const entries = new Map(listZip(filePath).map(e => [e.name, e]));
  const entry = [...entries.values()].find(e => /(^|\/)export\.xml$/.test(e.name));
  if (!entry) throw new Error('No export.xml found inside the zip. Is this an Apple Health export?');
  // Route files sit next to export.xml inside the zip ("/workout-routes/route_….gpx")
  const base = entry.name.replace(/export\.xml$/, '').replace(/\/$/, '');
  const readFile = rel => {
    const e = entries.get(`${base}${rel.startsWith('/') ? '' : '/'}${rel}`);
    return e ? readEntry(filePath, e).toString('utf8') : null;
  };
  return { stream: streamEntry(filePath, entry), total: entry.size, readFile };
}

// Regroups the stream into pieces of about `size` bytes, each ending just before a <Record>
async function* pieces(stream, size) {
  let held = [], length = 0, want = size;
  for await (const chunk of stream) {
    held.push(chunk);
    length += chunk.length;
    if (length < want) continue;
    const all = Buffer.concat(held);
    const cut = all.lastIndexOf('<Record ');
    if (cut > 0) {
      // A copy with its own memory, so it can be handed to a worker without copying again
      yield new Uint8Array(all.subarray(0, cut));
      held = [Buffer.from(all.subarray(cut))];
      length = held[0].length;
      want = size;
    } else {
      held = [all];
      want = length + size;
    }
  }
  if (length) yield new Uint8Array(Buffer.concat(held));
}

// A few worker threads; run() resolves with the parsed piece
function workerPool(count) {
  const waiting = new Map();
  let failed = null, next = 0;
  const workers = Array.from({ length: count }, () => {
    const w = new Worker(new URL('./exportWorker.js', import.meta.url));
    w.on('message', ({ id, part }) => { waiting.get(id).resolve(part); waiting.delete(id); });
    const fail = e => { failed ||= e; for (const p of waiting.values()) p.reject(failed); waiting.clear(); };
    w.on('error', fail);
    w.on('exit', code => code && fail(new Error('A parser thread stopped unexpectedly')));
    return w;
  });
  return {
    run(bytes) {
      if (failed) return Promise.reject(failed);
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        workers[id % count].postMessage({ id, bytes }, [bytes.buffer]);
      });
    },
    close: () => Promise.all(workers.map(w => { w.removeAllListeners('exit'); return w.terminate(); })),
  };
}

// Parses every piece, returning the results in file order
async function parseAll(stream, total, { pieceBytes, threads }, onPart) {
  // Small files aren't worth starting threads for
  const pool = threads > 1 && total > pieceBytes ? workerPool(threads) : null;
  const results = [];
  const busy = new Set();
  try {
    for await (const bytes of pieces(stream, pieceBytes)) {
      const size = bytes.length;
      const done = pool ? pool.run(bytes) : Promise.resolve(parsePiece(Buffer.from(bytes.buffer)));
      const job = done.then(part => { onPart(size, part); return part; });
      results.push(job);
      busy.add(job);
      job.then(() => busy.delete(job), () => {});
      // Don't let decompression run far ahead of parsing
      if (busy.size >= threads * 2) await Promise.race(busy);
    }
    return await Promise.all(results);
  } finally {
    for (const job of results) job.catch(() => {});
    await pool?.close();
  }
}

export async function importExport(filePath, onProgress = () => {}, { pieceBytes = PIECE, threads = Math.max(1, Math.min(8, os.availableParallelism() - 2)) } = {}) {
  const { stream, total, readFile } = openExport(filePath);
  let bytes = 0, records = 0;
  const parts = await parseAll(stream, total, { pieceBytes, threads }, (size, part) => {
    bytes += size;
    records += part.records;
    onProgress({ bytes, total, records });
  });

  // Merged in file order, so ties resolve as they would reading straight through
  const agg = new DayAggregator();
  const workouts = [];
  const hrT = new Float64Array(parts.reduce((n, p) => n + p.hrT.length, 0));
  const hrV = new Float32Array(hrT.length);
  let at = 0;
  for (const p of parts) {
    agg.merge(p);
    for (const w of p.workouts) workouts.push(w);
    for (const [k, v] of Object.entries(p.settings)) setSetting(k, v);
    hrT.set(p.hrT, at);
    hrV.set(p.hrV, at);
    at += p.hrT.length;
  }

  attachHeartRate(workouts, hrT, hrV);
  let routes = 0;
  for (const w of workouts) {
    if (!w.routePath) continue;
    try {
      const gpx = readFile(w.routePath);
      if (gpx) { w.route = parseGpx(gpx, parseTs(w.start)); routes++; }
    } catch (e) {
      console.warn(`Skipping route ${w.routePath}: ${e.message}`);
    }
  }
  const rows = agg.rows();
  // The export holds the full history, so sleep is rebuilt from scratch: nights that no longer count
  // (e.g. unstaged-only fragments) disappear instead of lingering from an earlier import.
  db.prepare("DELETE FROM daily WHERE metric LIKE 'sleep\\_%' ESCAPE '\\' AND origin = 'export'").run();
  const days = writeDaily(rows, 'export');
  flagSleepOutliers();
  writeWorkouts(workouts, 'export');
  logImport('export', `${records} records`, days, rows.length, workouts.length);
  return { records, days, values: rows.length, workouts: workouts.length };
}

// Gives each workout its heart-rate trace (≤ 240 points) and fills avg/max HR when the source app didn't record them.
function attachHeartRate(workouts, hrT, hrV) {
  if (!hrT.length) return;
  const order = new Uint32Array(hrT.length).map((_, i) => i).sort((a, b) => hrT[a] - hrT[b]);
  const T = Float64Array.from(order, i => hrT[i]);
  const V = Float32Array.from(order, i => hrV[i]);
  const lowerBound = t => {
    let lo = 0, hi = T.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (T[mid] < t) lo = mid + 1; else hi = mid; }
    return lo;
  };
  for (const w of workouts) {
    const s = parseTs(w.start), e = parseTs(w.end);
    if (!(e > s)) continue;
    const pts = [];
    for (let i = lowerBound(s); i < T.length && T[i] <= e; i++) pts.push([Math.round((T[i] - s) / 1000), V[i]]);
    if (pts.length < 3) continue;
    w.avg_hr ??= pts.reduce((a, p) => a + p[1], 0) / pts.length;
    w.max_hr ??= Math.max(...pts.map(p => p[1]));
    const step = Math.ceil(pts.length / 240);
    w.hr_series = step > 1 ? pts.filter((_, i) => i % step === 0) : pts;
  }
}
