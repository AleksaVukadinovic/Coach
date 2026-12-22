// Just enough zip reading for health exports, using Node's own zlib (much faster than running `unzip`).

import fs from 'node:fs';
import zlib from 'node:zlib';

function readAt(fd, offset, length) {
  const b = Buffer.alloc(length);
  return b.subarray(0, fs.readSync(fd, b, 0, length, offset));
}

// Every file in the zip: { name, method, packed, size, offset }, from its central directory
export function listZip(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    const tail = readAt(fd, Math.max(0, fileSize - 66000), Math.min(fileSize, 66000));
    const eocd = tail.lastIndexOf('PK\x05\x06');
    if (eocd < 0) throw new Error('Not a complete zip file. Was the download or AirDrop interrupted?');
    let count = tail.readUInt16LE(eocd + 10), dirSize = tail.readUInt32LE(eocd + 12), dirAt = tail.readUInt32LE(eocd + 16);
    // Zip64 (over 4 GB or 65,535 files): the real numbers live in a second record
    if (eocd >= 20 && tail.readUInt32LE(eocd - 20) === 0x07064b50) {
      const z = readAt(fd, Number(tail.readBigUInt64LE(eocd - 12)), 56);
      count = Number(z.readBigUInt64LE(32));
      dirSize = Number(z.readBigUInt64LE(40));
      dirAt = Number(z.readBigUInt64LE(48));
    }
    const dir = readAt(fd, dirAt, dirSize);
    const entries = [];
    for (let p = 0, i = 0; i < count; i++) {
      const nameLen = dir.readUInt16LE(p + 28), extraLen = dir.readUInt16LE(p + 30), commentLen = dir.readUInt16LE(p + 32);
      const e = {
        name: dir.toString('utf8', p + 46, p + 46 + nameLen),
        method: dir.readUInt16LE(p + 10),
        packed: dir.readUInt32LE(p + 20),
        size: dir.readUInt32LE(p + 24),
        offset: dir.readUInt32LE(p + 42),
      };
      for (let x = p + 46 + nameLen, end = x + extraLen; x + 4 <= end; x += 4 + dir.readUInt16LE(x + 2)) {
        if (dir.readUInt16LE(x) !== 1) continue;
        let q = x + 4;
        for (const k of ['size', 'packed', 'offset']) if (e[k] === 0xffffffff) { e[k] = Number(dir.readBigUInt64LE(q)); q += 8; }
      }
      entries.push(e);
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

// Where the entry's compressed bytes start (its local header has its own name and extra lengths)
function dataStart(fd, e) {
  if (e.method !== 0 && e.method !== 8) throw new Error(`Unsupported zip compression in ${e.name}`);
  const h = readAt(fd, e.offset, 30);
  return e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
}

export function readEntry(file, e) {
  const fd = fs.openSync(file, 'r');
  try {
    const data = readAt(fd, dataStart(fd, e), e.packed);
    return e.method ? zlib.inflateRawSync(data) : data;
  } finally {
    fs.closeSync(fd);
  }
}

// The entry's contents as a stream of Buffers
export async function* streamEntry(file, e) {
  const fd = fs.openSync(file, 'r');
  let start;
  try { start = dataStart(fd, e); } finally { fs.closeSync(fd); }
  let out = e.packed ? fs.createReadStream(file, { start, end: start + e.packed - 1, highWaterMark: 1 << 20 }) : [];
  if (e.method && e.packed) {
    const inflate = zlib.createInflateRaw({ chunkSize: 1 << 20 });
    out.on('error', err => inflate.destroy(err));
    out = out.pipe(inflate);
  }
  let size = 0;
  for await (const chunk of out) { size += chunk.length; yield chunk; }
  if (size !== e.size) throw new Error(`The zip is damaged: ${e.name} is incomplete.`);
}
