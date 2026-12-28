// Opening Coach on a phone. Off until it is turned on from this computer; after that, a device has to be
// paired with a short-lived code, and then carries its own token, which can be removed at any time.
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { getSetting, setSetting } from './db.js';
import { qrSvg } from './qr.js';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0 or 1
const CODE_LENGTH = 8;
const CODE_MS = 10 * 60e3;
const MAX_TRIES = 10;
const SEEN_EVERY_MS = 60 * 60e3;
const COOKIE = 'coach_device';

const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const devices = () => JSON.parse(getSetting('phone_devices', '[]'));
const saveDevices = list => setSetting('phone_devices', JSON.stringify(list));

export const phoneEnabled = () => getSetting('phone_enabled') === '1';
export function setPhoneEnabled(on) {
  setSetting('phone_enabled', on ? '1' : '');
  pairing = null;
}

let pairing = null; // { code, expires, tries }
export function newPairingCode() {
  const code = Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  pairing = { code, expires: Date.now() + CODE_MS, tries: 0 };
}
const activePairing = () => (pairing && pairing.expires > Date.now() ? pairing : (pairing = null));

function deviceName(userAgent = '') {
  return /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad' : /Android/.test(userAgent) ? 'Android phone' : /Macintosh/.test(userAgent) ? 'Mac or iPad' : 'Browser';
}

/** Exchanges a pairing code for a device token, or returns null. A code works once. */
export function pairDevice(input, userAgent) {
  const p = activePairing();
  if (!p) return null;
  const code = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!crypto.timingSafeEqual(Buffer.from(hash(code)), Buffer.from(hash(p.code)))) {
    if (++p.tries >= MAX_TRIES) pairing = null;
    return null;
  }
  pairing = null;
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date().toISOString();
  saveDevices([...devices(), { id: crypto.randomUUID(), name: deviceName(userAgent), hash: hash(token), paired: now, seen: now }]);
  return token;
}

export function isPairedToken(token) {
  if (!token) return false;
  const list = devices(), h = hash(token);
  const d = list.find(x => x.hash === h);
  if (!d) return false;
  if (Date.now() - Date.parse(d.seen) > SEEN_EVERY_MS) {
    d.seen = new Date().toISOString();
    saveDevices(list);
  }
  return true;
}
export const removeDevice = id => saveDevices(devices().filter(d => d.id !== id));

export function deviceToken(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === COOKIE) return v;
  }
  return null;
}
export const deviceCookie = (token, secure) => `${COOKIE}=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

// ---------- where the phone finds this computer ----------
function lanAddress() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => list.map(a => ({ name, ...a })));
  const v4 = all.filter(a => a.family === 'IPv4' && !a.internal);
  const isHome = a => /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(a.address);
  return (v4.find(a => /^en\d/.test(a.name) && isHome(a)) || v4.find(isHome) || v4[0])?.address || null;
}
// A Mac's .local name keeps working when the router hands out a new address, so it is used when there is one
let localName;
function bonjourName() {
  if (localName !== undefined) return localName;
  localName = null;
  if (process.platform === 'darwin') {
    try { localName = `${execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000 }).trim()}.local`; } catch {}
  }
  return localName;
}

export function phoneStatus(port, error = null) {
  const enabled = phoneEnabled();
  const out = { enabled, error, devices: devices().map(({ id, name, paired, seen }) => ({ id, name, paired, seen })) };
  if (!enabled || error) return out;
  const ip = lanAddress(), name = bonjourName();
  const url = host => host && `http://${host}:${port}`;
  out.url = url(name || ip);
  out.altUrl = name ? url(ip) : null;
  const p = activePairing();
  if (p && out.url) {
    const link = `${out.url}/pair#${p.code}`;
    out.pairing = { code: p.code, expires: p.expires, qr: qrSvg(link.length > 106 && out.altUrl ? `${out.altUrl}/pair#${p.code}` : link) };
  }
  return out;
}

// Safari and a Home Screen app keep separate cookies, so the installed app starts at a link that carries this
// device's token. It sits after the #, which browsers never send in a request.
export const manifest = token => ({
  name: 'Coach', short_name: 'Coach', id: '/', scope: '/', display: 'standalone',
  start_url: token ? `/pair#t=${token}` : '/',
  background_color: '#f6f6f4', theme_color: '#f6f6f4',
  icons: [{ src: '/icon-180.png', sizes: '180x180', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
});
