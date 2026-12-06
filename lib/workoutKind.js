// What kind of session a workout was, for its list icon: push / pull / legs / core / arms / upper / full
// for strength, walk / run / cycle / swim / cardio / mobility for everything else.
// Strength sessions are read from the title first (English and Serbian), then from the muscles the
// Hevy sets actually worked.

import { loadSessions, muscleFor } from './strength.js';
import { wallMinutes, MATCH_WINDOW_MIN } from './db.js';

// Order matters: "Leg day + ramena" is legs, "Chest & Arms, ACL prep" is push
const TITLE_RULES = [
  [/\bleg|noge|nogic|squat|lower body|donji/i, 'legs'],
  [/push|chest|grudi|prsa|bench/i, 'push'],
  [/pull|back\b|le[dđ]j?a|lats|ledj/i, 'pull'],
  [/\babs\b|core|stomak|trbuh/i, 'core'],
  [/full body|total body|ceo/i, 'full'],
  [/upper body|gornj/i, 'upper'],
  [/\barms?\b|arm day|biceps|triceps|tricpes|2ceps|ruke|ru[cč]erd|shoulder|ramena/i, 'arms'],
  [/acl|quad|prehab|rehab/i, 'legs'],
];

const TYPE_RULES = [
  [/walk|hik/i, 'walk'],
  [/run/i, 'run'],
  [/cycl|bik|spin/i, 'cycle'],
  [/swim|div|water|surf|row(?!.*machine)/i, 'swim'],
  [/yoga|pilates|flexib|stretch|cooldown|mind|tai chi/i, 'mobility'],
  [/hiit|elliptical|stair|cardio|dance|jump|kickbox|boxing|cross/i, 'cardio'],
  [/strength|functional/i, 'strength'],
];

// Dominant movement pattern from working sets per muscle group
function kindFromMuscles(sets) {
  const g = { push: (sets.Chest || 0) + (sets.Shoulders || 0), pull: sets.Back || 0, legs: sets.Legs || 0, core: sets.Core || 0, arms: sets.Arms || 0 };
  const total = Object.values(g).reduce((a, v) => a + v, 0);
  if (!total) return null;
  const [top, n] = Object.entries(g).sort((a, b) => b[1] - a[1])[0];
  return n / total >= 0.45 ? top : 'full';
}

// workouts: rows with { id, start, type, title } → Map(id → kind)
export function workoutKinds(workouts) {
  const out = new Map();
  let sessions = null; // only loaded if some strength workout has no telling title
  for (const w of workouts) {
    const strength = /strength|functional/i.test(w.type);
    let kind = strength ? TITLE_RULES.find(([re]) => re.test(w.title || ''))?.[1] : null;
    if (!kind && strength) {
      sessions ||= loadSessions().map(s => ({ t: wallMinutes(s.start), s }));
      const t = wallMinutes(w.start);
      const match = sessions.find(x => Math.abs(x.t - t) <= MATCH_WINDOW_MIN)?.s;
      if (match) {
        const sets = {};
        for (const [name, list] of match.exercises) {
          const m = muscleFor(name);
          sets[m] = (sets[m] || 0) + list.filter(x => x.set_type !== 'warmup').length;
        }
        kind = kindFromMuscles(sets);
      }
    }
    kind ||= TYPE_RULES.find(([re]) => re.test(w.type || ''))?.[1] || 'other';
    out.set(w.id, kind);
  }
  return out;
}
