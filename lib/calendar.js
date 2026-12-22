// Workouts as an iCalendar file, for Apple Calendar, Google Calendar or Outlook.

import { db } from './db.js';
import { parseTs } from './aggregate.js';

const text = s => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
const compact = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
// Timestamps with an offset become UTC; ones without (Hevy, Strong) stay "floating" local time
const stamp = s => (/[+-]\d{2}:?\d{2}$/.test(s)
  ? `:${compact(new Date(parseTs(s)))}`
  : `:${s.slice(0, 19).replace(/[-:]/g, '').replace(' ', 'T').padEnd(15, '0')}`);

export function buildCalendar() {
  const rows = db.prepare('SELECT id, start, end, type, title, duration_min, distance_km, energy_kcal, avg_hr FROM workouts ORDER BY start').all();
  const now = compact(new Date());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Coach//Workouts//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Coach workouts'];
  for (const w of rows) {
    const mins = Math.round(w.duration_min || 0);
    const about = [mins ? `${mins} min` : '', w.distance_km ? `${w.distance_km.toFixed(2)} km` : '', w.energy_kcal ? `${Math.round(w.energy_kcal)} kcal` : '', w.avg_hr ? `avg ${Math.round(w.avg_hr)} bpm` : ''].filter(Boolean).join(' · ');
    lines.push('BEGIN:VEVENT', `UID:${w.id.replace(/[^\dA-Za-z]/g, '')}@coach.local`, `DTSTAMP:${now}`, `DTSTART${stamp(w.start)}`,
      w.end ? `DTEND${stamp(w.end)}` : `DURATION:PT${Math.max(1, mins)}M`,
      `SUMMARY:${text(w.title || w.type)}`, `DESCRIPTION:${text(about)}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
