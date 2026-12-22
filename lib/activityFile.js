// Imports single-activity GPX and TCX files (Garmin, Strava, Komoot, Polar…).
// If Apple Health already has a workout starting at the same time, the file only fills in what's
// missing there (route, heart rate, distance); otherwise it becomes a new workout.

import fs from 'node:fs';
import { db, writeWorkouts, logImport, wallMinutes, MATCH_WINDOW_MIN } from './db.js';

const pad = n => String(n).padStart(2, '0');
// Epoch ms -> "YYYY-MM-DD HH:MM:SS +0100" in this computer's timezone, the format Apple Health uses
function localStamp(ms) {
  const d = new Date(ms), off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}${pad(Math.abs(off) % 60)}`;
}

const tag = (body, name) => new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>\\s*([^<]*?)\\s*</(?:\\w+:)?${name}>`).exec(body)?.[1];
const float = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function haversine(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function gpxPoints(text) {
  return [...text.matchAll(/<trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/trkpt>)/g)].map(([, attrs, body = '']) => ({
    t: Date.parse(tag(body, 'time')),
    lat: float(/\blat="([^"]+)"/.exec(attrs)?.[1]),
    lon: float(/\blon="([^"]+)"/.exec(attrs)?.[1]),
    ele: float(tag(body, 'ele')),
    hr: float(tag(body, 'hr')),
  }));
}
function tcxPoints(text) {
  return [...text.matchAll(/<Trackpoint>([\s\S]*?)<\/Trackpoint>/g)].map(([, body]) => ({
    t: Date.parse(tag(body, 'Time')),
    lat: float(tag(body, 'LatitudeDegrees')),
    lon: float(tag(body, 'LongitudeDegrees')),
    ele: float(tag(body, 'AltitudeMeters')),
    hr: float(/<HeartRateBpm[^>]*>\s*<Value>([^<]+)<\/Value>/.exec(body)?.[1]),
  }));
}

const thin = (list, max) => {
  if (list.length <= max) return list;
  const step = list.length / max;
  return [...Array.from({ length: max }, (_, i) => list[Math.floor(i * step)]), list.at(-1)];
};

const typeName = raw => {
  const s = String(raw || '').toLowerCase();
  if (/run/.test(s)) return 'Running';
  if (/bik|cycl|ride/.test(s)) return 'Cycling';
  if (/hik/.test(s)) return 'Hiking';
  if (/walk/.test(s)) return 'Walking';
  if (/swim/.test(s)) return 'Swimming';
  return raw ? raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Workout';
};

export function parseActivity(text) {
  const tcx = text.includes('<TrainingCenterDatabase');
  const points = (tcx ? tcxPoints(text) : gpxPoints(text)).filter(p => Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
  if (points.length < 2) throw new Error('No timed track points found in this file.');
  const t0 = points[0].t, secs = (points.at(-1).t - t0) / 1000;

  const gps = points.filter(p => p.lat != null && p.lon != null);
  let metres = 0, climbed = 0, ref = null;
  const route = [];
  for (let i = 0; i < gps.length; i++) {
    const p = gps[i], prev = gps[i - 1];
    const step = prev ? haversine(prev, p) : 0;
    metres += step;
    // Count climbs only once they exceed 3 m, so altimeter jitter doesn't add up
    if (p.ele != null) {
      if (ref == null || p.ele < ref) ref = p.ele;
      else if (p.ele - ref >= 3) { climbed += p.ele - ref; ref = p.ele; }
    }
    const dt = prev ? (p.t - prev.t) / 1000 : 0;
    route.push([Math.round((p.t - t0) / 1000), +p.lat.toFixed(6), +p.lon.toFixed(6), p.ele == null ? null : +p.ele.toFixed(1), dt > 0 ? +(step / dt).toFixed(2) : null]);
  }
  // TCX records its own distance and calories, which beat estimates from GPS
  const laps = tcx ? [...text.matchAll(/<Lap\b[^>]*>([\s\S]*?)<Track>/g)].map(m => m[1]) : [];
  const lapSum = name => laps.reduce((a, l) => a + (float(tag(l, name)) || 0), 0);
  const distance = lapSum('DistanceMeters') || metres;

  const hr = points.filter(p => p.hr > 0).map(p => [Math.round((p.t - t0) / 1000), p.hr]);
  const sport = tcx ? /<Activity Sport="([^"]+)"/.exec(text)?.[1] : tag(text, 'type');
  const title = tag(/<trk>([\s\S]*?)<trkseg>/.exec(text)?.[1] || '', 'name');

  return {
    start: localStamp(t0),
    end: localStamp(points.at(-1).t),
    type: typeName(sport && !/^\d+$/.test(sport) && sport !== 'Other' ? sport : title),
    title: title ? title.replace(/<!\[CDATA\[|\]\]>/g, '') : null,
    source: tcx ? 'TCX file' : 'GPX file',
    duration_min: secs / 60,
    distance_km: distance ? distance / 1000 : null,
    energy_kcal: lapSum('Calories') || null,
    avg_hr: hr.length ? hr.reduce((a, p) => a + p[1], 0) / hr.length : null,
    max_hr: hr.length ? hr.reduce((a, p) => Math.max(a, p[1]), 0) : null,
    hr_series: hr.length > 2 ? thin(hr, 240) : null,
    route: route.length > 1 ? thin(route, 1500) : null,
    details: climbed ? { elevation_m: Math.round(climbed) } : null,
  };
}

export function importActivityFile(filePath) {
  const w = parseActivity(fs.readFileSync(filePath, 'utf8'));
  const t = wallMinutes(w.start);
  const match = db.prepare('SELECT * FROM workouts WHERE date = ?').all(w.start.slice(0, 10))
    .find(x => Math.abs(wallMinutes(x.start) - t) <= MATCH_WINDOW_MIN);

  if (match) {
    db.prepare(`UPDATE workouts SET distance_km = COALESCE(distance_km, ?), avg_hr = COALESCE(avg_hr, ?), max_hr = COALESCE(max_hr, ?),
      hr_series = COALESCE(hr_series, ?), details = COALESCE(details, ?) WHERE id = ?`)
      .run(w.distance_km, w.avg_hr, w.max_hr, w.hr_series && JSON.stringify(w.hr_series), w.details && JSON.stringify(w.details), match.id);
    if (w.route) db.prepare('INSERT OR IGNORE INTO workout_routes (workout_id, points) VALUES (?, ?)').run(match.id, JSON.stringify(w.route));
  } else writeWorkouts([w], 'file');

  logImport('activity', w.type, null, null, 1);
  return { workouts: 1, merged: !!match, type: w.type };
}
