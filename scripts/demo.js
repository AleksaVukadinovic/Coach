// Runs Coach on made-up data, in its own folder, so you can try everything without touching yours.
//   npm run demo            → http://localhost:4343

import fs from 'node:fs';
import path from 'node:path';

process.env.DATA_DIR = process.env.DEMO_DIR || path.join(import.meta.dirname, '..', 'data-demo');
process.env.PORT ||= '4343';
process.env.HOST = '127.0.0.1';

const fresh = !fs.existsSync(path.join(process.env.DATA_DIR, 'health.db'));
if (fresh) await seed();
await import('../server.js');

async function seed() {
  const { writeDaily, writeWorkouts, logImport, setSetting, db } = await import('../lib/db.js');
  const { saveStrengthSessions } = await import('../lib/hevy.js');

  // Small seeded generator, so the demo looks the same every time
  let s = 7;
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const noise = sd => (rand() + rand() + rand() - 1.5) * 2 * sd;
  const pad = n => String(n).padStart(2, '0');
  const day = offset => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - offset); return d; };
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const DAYS = 500;
  const daily = [], workouts = [], sessions = new Map();
  const LIFTS = {
    Push: [['Bench Press (Barbell)', 60], ['Overhead Press (Barbell)', 35], ['Incline Bench Press (Dumbbell)', 22], ['Triceps Pushdown', 25], ['Lateral Raise (Dumbbell)', 8]],
    Pull: [['Deadlift (Barbell)', 100], ['Lat Pulldown (Cable)', 55], ['Seated Cable Row', 50], ['Bicep Curl (Dumbbell)', 12], ['Face Pull', 20]],
    Legs: [['Squat (Barbell)', 80], ['Romanian Deadlift (Barbell)', 70], ['Leg Press (Machine)', 130], ['Leg Curl (Machine)', 40], ['Plank', 0]],
  };
  const split = ['Push', 'Pull', 'Legs'];
  let splitAt = 0, prevTrained = false, prevSleep = 7.3;

  for (let i = DAYS - 1; i >= 0; i--) {
    const d = day(i), date = iso(d), dow = d.getDay(), t = 1 - i / DAYS; // progress 0 → 1
    const add = (metric, value) => daily.push({ date, metric, value });
    const sleep = Math.max(4.5, 7.3 + (dow === 0 || dow === 6 ? 0.5 : 0) + noise(0.6));
    const steps = Math.max(1500, 8200 + (dow === 6 ? 2500 : dow === 0 ? -1500 : 0) + noise(2300));
    add('steps', Math.round(steps));
    add('distance', steps * 0.00074);
    add('active_energy', 180 + steps * 0.035 + (prevTrained ? 60 : 0) + noise(60));
    add('basal_energy', 1750 + noise(40));
    add('exercise_min', Math.max(0, steps / 300 + noise(10)));
    add('stand_hours', Math.round(Math.max(5, Math.min(16, 11 + noise(2)))));
    add('flights', Math.max(0, Math.round(9 + noise(5))));
    add('sleep_total', sleep);
    add('sleep_deep', sleep * (0.15 + noise(0.02)));
    add('sleep_rem', sleep * (0.22 + noise(0.02)));
    add('sleep_core', sleep * 0.62);
    add('sleep_awake', Math.max(0.1, 0.4 + noise(0.15)));
    add('sleep_in_bed', sleep + 0.5);
    add('hrv', Math.max(20, 48 + t * 9 + (sleep - 7.3) * 6 - (prevTrained ? 3 : 0) + noise(6)));
    add('resting_hr', 62 - t * 5 - (sleep - 7.3) * 1.4 + (prevTrained ? 1 : 0) + noise(1.8));
    add('walking_hr', 101 - t * 6 + noise(4));
    add('hr_avg', 74 + noise(4));
    add('hr_max', 142 + noise(14));
    add('resp_rate', 14.6 + noise(0.5));
    add('spo2', Math.min(100, 96.8 + noise(0.8)));
    if (i % 4 === 0) add('vo2max', 40 + t * 5 + noise(0.7));
    if (i % 3 === 0) { add('weight', 84 - t * 5 + noise(0.45)); add('body_fat', 21 - t * 4.5 + noise(0.5)); }
    if (i % 30 === 0) add('waist', 91 - t * 6 + noise(0.4));
    add('calories_in', 2250 + noise(260));
    add('protein', 140 + noise(25));
    add('carbs', 240 + noise(45));
    add('fat', 75 + noise(15));
    add('fiber', 27 + noise(7));
    add('water', Math.max(1, 2.4 + noise(0.6)));
    add('caffeine', Math.max(0, 180 + noise(70)));
    for (const [k, v] of [['vitamin_c', 85], ['vitamin_d', 9], ['calcium', 920], ['iron', 14], ['magnesium', 360], ['potassium', 3100], ['sodium', 2500]]) add(k, Math.max(0, v + noise(v * 0.2)));
    if (rand() < 0.35) add('mindful_min', Math.round(5 + rand() * 12));
    if (i === 0) add('height', 181);

    const lifting = [1, 3, 5].includes(dow) && rand() < 0.88 && i > 0;
    const running = !lifting && [2, 6].includes(dow) && rand() < 0.7 && i > 0;
    const hour = dow === 6 ? 10 : rand() < 0.3 ? 19 : 17;
    const at = min => `${date} ${pad(hour + Math.floor(min / 60))}:${pad(min % 60)}`;
    const hrSeries = (mins, base) => Array.from({ length: Math.floor(mins * 2) }, (_, k) => [k * 30, Math.round(base + Math.min(k, 12) * 2 + Math.sin(k / 5) * 9 + noise(4))]);

    if (lifting) {
      const kind = split[splitAt++ % 3], mins = Math.round(55 + noise(9));
      const sets = [];
      LIFTS[kind].forEach(([name, base], e) => {
        const load = base * (1 + t * 0.28) * (1 + (sleep - 7.3) * 0.02);
        for (let k = 0; k < 4; k++) {
          const warm = k === 0 && e === 0;
          sets.push({
            exercise_index: e, exercise: name, superset_id: null, exercise_notes: null, set_index: k, set_type: warm ? 'warmup' : 'normal',
            weight_kg: base ? Math.round((load * (warm ? 0.6 : 1) + noise(1.5)) / 2.5) * 2.5 : null,
            reps: base ? Math.max(4, Math.round(8 + noise(1.6))) : null, duration_s: base ? null : Math.round(45 + t * 40 + noise(8)),
            distance_km: null, rpe: warm ? null : Math.round(7.5 + noise(0.8)),
          });
        }
      });
      sessions.set(at(0), { id: at(0), start: at(0), end: at(mins), title: `${kind} day`, description: '', sets });
      const hr = hrSeries(mins, 96);
      workouts.push({ start: `${at(0)}:00`, end: `${at(mins)}:00`, type: 'Traditional Strength Training', title: `${kind} day`, source: 'Apple Watch', duration_min: mins, energy_kcal: mins * 6 + noise(30), hr_series: hr, avg_hr: hr.reduce((a, p) => a + p[1], 0) / hr.length, max_hr: Math.max(...hr.map(p => p[1])) });
    } else if (running) {
      const km = 4 + t * 3 + noise(1.2), pace = 6.3 - t * 0.7 + noise(0.2), mins = Math.round(km * pace);
      const hr = hrSeries(mins, 128);
      // A loop around a park, so the map has something to draw
      const route = Array.from({ length: 200 }, (_, k) => {
        const a = (k / 199) * Math.PI * 2, r = (km / (2 * Math.PI)) / 111 * (1 + Math.sin(a * 3) * 0.18);
        return [Math.round((k / 199) * mins * 60), +(44.8176 + Math.sin(a) * r).toFixed(6), +(20.4569 + (Math.cos(a) * r) / 0.71).toFixed(6), +(90 + Math.sin(a * 2) * 14).toFixed(1), +((1000 / (pace * 60)) * (1 + Math.sin(a * 5) * 0.12)).toFixed(2)];
      });
      workouts.push({ start: `${at(0)}:00`, end: `${at(mins)}:00`, type: 'Running', title: null, source: 'Apple Watch', duration_min: mins, distance_km: km, energy_kcal: km * 68 + noise(25), hr_series: hr, avg_hr: hr.reduce((a, p) => a + p[1], 0) / hr.length, max_hr: Math.max(...hr.map(p => p[1])), route, details: { elevation_m: Math.round(40 + noise(15)), temp_c: Math.round(14 + noise(8)), indoor: false, effort: Math.round(5 + noise(1.5)) } });
    }
    prevTrained = lifting || running;
    prevSleep = sleep;
  }

  writeDaily(daily, 'export');
  writeWorkouts(workouts, 'export');
  saveStrengthSessions(sessions, 'Hevy');
  setSetting('profile_dob', `${new Date().getFullYear() - 31}-04-12`);
  setSetting('profile_sex', 'Male');
  setSetting('goals', 'Demo data. Cut to 78 kg, bench 100 kg, run 10 km under 55 minutes.');
  setSetting('calorie_budget', '2300');
  setSetting('daily_goals', JSON.stringify({ steps: 8000, exercise_min: 30, sleep_total: 7.5, water: 2.5 }));
  const note = db.prepare('INSERT INTO journal_entries (start, end, tag, text, updated_at) VALUES (?, ?, ?, ?, ?)');
  note.run(iso(day(40)), iso(day(37)), 'Travel', 'Work trip, hotel gym only', new Date().toISOString());
  note.run(iso(day(12)), iso(day(12)), 'Stress', 'Deadline week', new Date().toISOString());
  logImport('export', 'demo data', DAYS, daily.length, workouts.length);
  console.log(`Demo data created in ${process.env.DATA_DIR}`);
}
