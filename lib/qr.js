// A small QR code encoder: byte mode, error correction level L, versions 1–5 (up to 106 bytes).
// Those versions use a single error-correction block, which keeps this short.

const DATA_WORDS = [19, 34, 55, 80, 108]; // per version
const ECC_WORDS = [7, 10, 15, 20, 26];

const EXP = new Uint8Array(255), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function errorCorrection(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = [...gen, 0];
    gen.forEach((g, j) => { next[j + 1] ^= mul(g, EXP[i]); });
    gen = next;
  }
  const rem = [...data, ...new Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rem[i];
    if (lead) gen.forEach((g, j) => { rem[i + j] ^= mul(g, lead); });
  }
  return rem.slice(data.length);
}

function codewords(bytes, version) {
  const size = DATA_WORDS[version - 1];
  const bits = [];
  const push = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  push(4, 4); // byte mode
  push(bytes.length, 8);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, size * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const words = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; words.length < size; pad ^= 0xec ^ 0x11) words.push(pad);
  return [...words, ...errorCorrection(words, ECC_WORDS[version - 1])];
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  r => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// The standard's four penalty rules: the mask with the lowest score is the easiest to scan
function penalty(m) {
  const n = m.length;
  let score = 0, dark = 0;
  const lines = [...m, ...m.map((_, c) => m.map(row => row[c]))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++;
      else { if (run >= 5) score += run - 2; run = 1; }
    }
    const s = line.map(Number).join('');
    for (let i = 0; i + 11 <= n; i++) if (['10111010000', '00001011101'].includes(s.slice(i, i + 11))) score += 40;
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (m[r][c]) dark++;
    if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) score += 3;
  }
  return score + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

/** Returns the code as rows of booleans (true = dark), without the quiet zone. */
export function qrMatrix(text) {
  const bytes = Buffer.from(text, 'utf8');
  const version = DATA_WORDS.findIndex(n => bytes.length <= n - 2) + 1;
  if (!version) throw new Error('Too long for a QR code');
  const n = 17 + version * 4;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, dark) => { if (r >= 0 && c >= 0 && r < n && c < n) { m[r][c] = dark; fixed[r][c] = true; } };

  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [r0, c0] of [[3, 3], [3, n - 4], [n - 4, 3]]) {
    for (let r = -4; r <= 4; r++) for (let c = -4; c <= 4; c++) {
      const d = Math.max(Math.abs(r), Math.abs(c));
      set(r0 + r, c0 + c, d !== 2 && d !== 4);
    }
  }
  if (version > 1) {
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(n - 7 + r, n - 7 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  }

  const drawFormat = (grid, mask) => {
    const data = (1 << 3) | mask; // 01 = level L
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const bit = i => ((bits >> i) & 1) === 1;
    const put = (r, c, i) => { grid[r][c] = bit(i); fixed[r][c] = true; };
    for (let i = 0; i <= 5; i++) put(i, 8, i);
    put(7, 8, 6); put(8, 8, 7); put(8, 7, 8);
    for (let i = 9; i < 15; i++) put(8, 14 - i, i);
    for (let i = 0; i < 8; i++) put(8, n - 1 - i, i);
    for (let i = 8; i < 15; i++) put(n - 15 + i, 8, i);
    grid[n - 8][8] = true;
    fixed[n - 8][8] = true;
  };
  drawFormat(m, 0); // reserves the cells before the data goes in

  const words = codewords(bytes, version);
  let at = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let v = 0; v < n; v++) for (let j = 0; j < 2; j++) {
      const r = up ? n - 1 - v : v, c = right - j;
      if (fixed[r][c]) continue;
      m[r][c] = at < words.length * 8 && ((words[at >> 3] >> (7 - (at & 7))) & 1) === 1;
      at++;
    }
  }

  let best = null;
  MASKS.forEach((flip, i) => {
    const g = m.map((row, r) => row.map((v, c) => (fixed[r][c] ? v : v !== flip(r, c))));
    drawFormat(g, i);
    const score = penalty(g);
    if (!best || score < best.score) best = { g, score };
  });
  return best.g;
}

export function qrSvg(text) {
  const m = qrMatrix(text), size = m.length + 8;
  const d = m.flatMap((row, r) => row.map((v, c) => (v ? `M${c + 4},${r + 4}h1v1h-1z` : ''))).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0,0h${size}v${size}h-${size}z"/><path d="${d}"/></svg>`;
}
