// The part of node:fs that the importers use, over files the user picked (read piece by piece, never whole)
// and temporary files kept as Blobs. Needs FileReaderSync, so it only works in a worker.
const files = new Map(); // path -> Blob
const open = new Map(); // descriptor -> Blob
let next = 3;

const get = path => files.get(path) ?? (() => { throw new Error(`No such file: ${path}`); })();
const bytes = blob => new Uint8Array(new FileReaderSync().readAsArrayBuffer(blob));

export const mount = (path, blob) => files.set(path, blob);

const fs = {
  openSync(path) { const fd = next++; open.set(fd, get(path)); return fd; },
  closeSync(fd) { open.delete(fd); },
  fstatSync: fd => ({ size: open.get(fd).size }),
  readSync(fd, buffer, offset, length, position) {
    const data = bytes(open.get(fd).slice(position, position + length));
    buffer.set(data, offset);
    return data.length;
  },
  statSync: path => ({ size: get(path).size }),
  existsSync: path => files.has(path),
  readFileSync(path, encoding) { const b = Buffer.from(bytes(get(path)).buffer); return encoding ? b.toString(encoding) : b; },
  writeFileSync(path, data) { files.set(path, new Blob([data])); },
  createReadStream(path, { start = 0, end = Infinity, highWaterMark = 1 << 20 } = {}) {
    const blob = get(path).slice(start, end + 1);
    return {
      blob,
      on() { return this; },
      pipe: target => target.from(blob),
      async* [Symbol.asyncIterator]() {
        for (let at = 0; at < blob.size; at += highWaterMark) yield Buffer.from(await blob.slice(at, at + highWaterMark).arrayBuffer());
      },
    };
  },
  mkdirSync() {},
  mkdtempSync: prefix => `${prefix}${next++}`,
  rmSync(path) { for (const p of files.keys()) if (p === path || p.startsWith(`${path}/`)) files.delete(p); },
};
export default fs;
