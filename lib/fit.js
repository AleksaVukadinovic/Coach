// Reads .fit files, the format Garmin (and Wahoo, Coros, Suunto…) devices record activities in.
// Only what Coach needs: when each session ran, its summary numbers, heart rate and GPS track.

import { localStamp, typeName, thin } from './activityFile.js';

const FIT_EPOCH = 631065600; // seconds from 1970 to 1989-12-31, where FIT time starts
const SEMICIRCLE = 180 / 2 ** 31;

// Base type -> [bytes, reader, value meaning "not recorded"]
const BASE = {
  0x00: [1, 'getUint8', 0xff], 0x01: [1, 'getInt8', 0x7f], 0x02: [1, 'getUint8', 0xff], 0x0a: [1, 'getUint8', 0],
  0x83: [2, 'getInt16', 0x7fff], 0x84: [2, 'getUint16', 0xffff], 0x8b: [2, 'getUint16', 0],
  0x85: [4, 'getInt32', 0x7fffffff], 0x86: [4, 'getUint32', 0xffffffff], 0x8c: [4, 'getUint32', 0],
  0x88: [4, 'getFloat32', NaN], 0x89: [8, 'getFloat64', NaN],
};
const MSG = { file_id: 0, session: 18, record: 20, activity: 34 };
const WANTED = new Set(Object.values(MSG));

export const looksLikeFit = head => head.length >= 12 && head.toString('latin1', 8, 12) === '.FIT';

// Map(message number -> [{ field number: value }]). Stops early if the file isn't an activity, because an
// account export holds thousands of day-monitoring files.
function readMessages(buf) {
  if (!looksLikeFit(buf)) throw new Error('Not a FIT file.');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const end = Math.min(buf.length, buf[0] + view.getUint32(4, true));
  const defs = [], out = new Map([...WANTED].map(n => [n, []]));
  let p = buf[0], clock = 0;
  try {
    while (p < end) {
      const h = buf[p++];
      const compressed = h & 0x80;
      if (!compressed && h & 0x40) {
        const little = buf[p + 1] === 0;
        const def = { num: view.getUint16(p + 2, little), little, fields: [], size: 0 };
        let n = buf[p + 4];
        p += 5;
        for (; n > 0; n--, p += 3) {
          def.fields.push({ id: buf[p], size: buf[p + 1], base: BASE[buf[p + 2]], at: def.size });
          def.size += buf[p + 1];
        }
        // Developer (Connect IQ) fields only matter for their length
        if (h & 0x20) for (n = buf[p++]; n > 0; n--, p += 3) def.size += buf[p + 1];
        defs[h & 0x0f] = def;
        continue;
      }
      const def = defs[compressed ? (h >> 5) & 3 : h & 0x0f];
      if (!def) throw new Error('This FIT file is damaged.');
      const m = {};
      const wanted = WANTED.has(def.num);
      for (const f of def.fields) {
        if ((!wanted && f.id !== 253) || !f.base || f.size !== f.base[0]) continue; // arrays and text aren't needed
        const v = view[f.base[1]](p + f.at, def.little);
        if (!Number.isNaN(v) && v !== f.base[2]) m[f.id] = v;
      }
      if (p + def.size > end) break; // recording was cut off: keep what's complete
      p += def.size;
      if (compressed) {
        const offset = h & 0x1f;
        clock += (offset - (clock & 0x1f) + 32) % 32;
        m[253] = clock;
      } else if (m[253]) clock = m[253];
      if (!wanted) continue;
      out.get(def.num).push(m);
      if (def.num === MSG.file_id && m[0] !== 4) return null;
    }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e; // ran off the end of a truncated file
  }
  return out;
}

const SPORT = {
  1: 'Running', 2: 'Cycling', 4: 'Cardio', 5: 'Swimming', 6: 'Basketball', 7: 'Soccer', 8: 'Tennis', 10: 'Training',
  11: 'Walking', 12: 'Cross Country Skiing', 13: 'Alpine Skiing', 14: 'Snowboarding', 15: 'Rowing', 16: 'Mountaineering',
  17: 'Hiking', 19: 'Paddling', 25: 'Golf', 30: 'Inline Skating', 31: 'Rock Climbing', 33: 'Ice Skating',
  37: 'Stand Up Paddleboarding', 38: 'Surfing', 41: 'Kayaking', 47: 'Boxing', 62: 'HIIT',
};
const SUB_SPORT = { 14: 'Rowing', 15: 'Elliptical', 16: 'Stair Climbing', 19: 'Flexibility', 20: 'Strength Training', 26: 'Cardio', 43: 'Yoga', 44: 'Pilates' };

// One workout per session (a triathlon has several); null when the file is not an activity
export function parseFit(buf) {
  const msgs = readMessages(buf);
  if (!msgs) return null;
  const records = msgs.get(MSG.record).filter(r => r[253]);
  let sessions = msgs.get(MSG.session).filter(s => s[2]);
  if (!sessions.length) {
    if (records.length < 2) return null;
    sessions = [{ 2: records[0][253], 7: (records.at(-1)[253] - records[0][253]) * 1000 }];
  }
  // The watch notes its local time next to UTC, which tells us the timezone the activity happened in
  const act = msgs.get(MSG.activity).find(a => a[253] && a[5]);
  const offset = act ? Math.round((act[5] - act[253]) / 900) * 15 : null;

  return sessions.map(s => {
    const t0 = s[2];
    const t1 = s[7] ? t0 + s[7] / 1000 : s[253] || records.at(-1)?.[253] || t0;
    const pts = records.filter(r => r[253] >= t0 && r[253] <= t1 + 1);
    const hr = pts.filter(r => r[3] > 0).map(r => [r[253] - t0, r[3]]);
    const route = pts.filter(r => r[0] != null && r[1] != null).map(r => {
      const ele = r[78] ?? r[2], speed = r[73] ?? r[6];
      return [r[253] - t0, +(r[0] * SEMICIRCLE).toFixed(6), +(r[1] * SEMICIRCLE).toFixed(6), ele == null ? null : +(ele / 5 - 500).toFixed(1), speed == null ? null : +(speed / 1000).toFixed(2)];
    });
    const details = {};
    if (s[22]) details.elevation_m = s[22];
    if (s[23]) details.descent_m = s[23];
    if (s[20]) details.avg_power_w = s[20];
    const metres = s[9] != null ? s[9] / 100 : (pts.at(-1)?.[5] ?? 0) / 100;
    return {
      start: localStamp((t0 + FIT_EPOCH) * 1000, offset),
      end: localStamp((t1 + FIT_EPOCH) * 1000, offset),
      type: SUB_SPORT[s[6]] || SPORT[s[5]] || typeName(null),
      source: 'FIT file',
      duration_min: (s[8] ?? (t1 - t0) * 1000) / 60000,
      distance_km: metres ? metres / 1000 : null,
      energy_kcal: s[11] || null,
      avg_hr: s[16] ?? (hr.length ? hr.reduce((a, p) => a + p[1], 0) / hr.length : null),
      max_hr: s[17] ?? (hr.length ? hr.reduce((a, p) => Math.max(a, p[1]), 0) : null),
      hr_series: hr.length > 2 ? thin(hr, 240) : null,
      route: route.length > 1 ? thin(route, 1500) : null,
      details: Object.keys(details).length ? details : null,
    };
  });
}
