// Extra workout detail from an Apple Health export: the numbers the Fitness app shows
// (total energy, elevation, weather, effort, heart-rate zones) and the GPS route.

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const decode = s => (s.includes('&') ? s.replace(/&(amp|lt|gt|quot|apos);/g, e => ENTITIES[e]) : s);

function attrs(s) {
  const out = {};
  const re = /([\w:]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(s))) out[m[1]] = m[2];
  return out;
}

// "4032 cm" -> 40.32 (metres); "26.3 degF" -> -3.2 (°C); "7300 %" -> 73 (%)
const num = s => parseFloat(s);
const unitOf = s => String(s).trim().split(/\s+/).slice(1).join(' ');
function metres(v) {
  const u = unitOf(v), n = num(v);
  return u === 'cm' ? n / 100 : u === 'km' ? n * 1000 : u === 'ft' ? n * 0.3048 : n;
}
function celsius(v) {
  const u = unitOf(v), n = num(v);
  return /degF/i.test(u) ? ((n - 32) * 5) / 9 : n;
}
// Apple stores humidity as a percentage ×100 ("7300 %")
const humidity = v => (num(v) > 100 ? num(v) / 100 : num(v));

const round = (v, d = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

// inner: the XML between <Workout ...> and </Workout>
export function parseWorkoutDetails(inner) {
  // Route and nested records carry their own MetadataEntry tags; only the workout's own count here
  const own = inner.replace(/<WorkoutRoute\b[\s\S]*?<\/WorkoutRoute>/g, '').replace(/<Record\b[\s\S]*?(\/>|<\/Record>)/g, '');
  const meta = {};
  for (const m of own.matchAll(/<MetadataEntry key="([^"]+)" value="([^"]*)"/g)) meta[m[1]] = decode(m[2]);

  const d = {};
  if (meta.HKIndoorWorkout != null) d.indoor = meta.HKIndoorWorkout === '1';
  if (meta.HKElevationAscended) d.elevation_m = round(metres(meta.HKElevationAscended), 0);
  if (meta.HKElevationDescended) d.descent_m = round(metres(meta.HKElevationDescended), 0);
  if (meta.HKWeatherTemperature) d.temp_c = round(celsius(meta.HKWeatherTemperature), 0);
  if (meta.HKWeatherHumidity) d.humidity_pct = round(humidity(meta.HKWeatherHumidity), 0);
  if (meta.HKAverageMETs) d.mets = round(num(meta.HKAverageMETs), 1);
  if (meta.HKTimeZone) d.timezone = meta.HKTimeZone;

  for (const m of inner.matchAll(/<WorkoutStatistics\b([^>]*)>/g)) {
    const s = attrs(m[1]);
    if (s.type === 'HKQuantityTypeIdentifierBasalEnergyBurned' && s.sum) d.basal_kcal = round(s.unit === 'kJ' ? num(s.sum) / 4.184 : num(s.sum), 0);
    else if (s.type === 'HKQuantityTypeIdentifierHeartRate' && s.minimum) d.min_hr = round(num(s.minimum), 0);
    else if (s.type === 'HKQuantityTypeIdentifierStepCount' && s.sum) d.steps = round(num(s.sum), 0);
    else if (s.type === 'HKQuantityTypeIdentifierRunningPower' && s.average) d.avg_power_w = round(num(s.average), 0);
    else if (s.type === 'HKQuantityTypeIdentifierFlightsClimbed' && s.sum) d.flights = round(num(s.sum), 0);
  }

  // Heart-rate zones as computed by the Watch: [{ min, max, minutes }]
  const zones = /<WorkoutZoneGroup type="HKQuantityTypeIdentifierHeartRate"[^>]*>([\s\S]*?)<\/WorkoutZoneGroup>/.exec(inner);
  if (zones) {
    d.hr_zones = [...zones[1].matchAll(/<WorkoutZone\b([^>]*)\/>/g)].map(z => {
      const a = attrs(z[1]);
      const mins = a.durationUnit === 's' ? num(a.duration) / 60 : num(a.duration);
      return { min: a.minimum ? num(a.minimum) : null, max: a.maximum ? num(a.maximum) : null, minutes: round(mins, 2) };
    });
  }

  // Effort (1–10): the user's own rating wins over the Watch's estimate
  const effort = (type) => {
    const r = new RegExp(`<Record type="HKQuantityTypeIdentifier${type}"[^>]*value="([\\d.]+)"`).exec(inner);
    return r ? num(r[1]) : null;
  };
  const rated = effort('WorkoutEffortScore'), estimated = effort('EstimatedWorkoutEffortScore');
  if (rated != null || estimated != null) { d.effort = rated ?? estimated; d.effort_estimated = rated == null; }

  const segments = (inner.match(/HKWorkoutEventTypeSegment/g) || []).length;
  if (segments > 1) d.segments = segments;

  const route = /<FileReference path="([^"]+\.gpx)"/.exec(inner);
  return { details: d, routePath: route ? route[1] : null };
}

// GPX -> [[seconds from start, lat, lon, elevation m, speed m/s]], thinned to at most `max` points
export function parseGpx(text, startMs, max = 1500) {
  const pts = [];
  for (const m of text.matchAll(/<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/g)) {
    const a = attrs(m[1]);
    const body = m[2];
    const t = Date.parse(/<time>([^<]+)<\/time>/.exec(body)?.[1]);
    if (!Number.isFinite(t)) continue;
    const ele = parseFloat(/<ele>([^<]+)<\/ele>/.exec(body)?.[1]);
    const speed = parseFloat(/<speed>([^<]+)<\/speed>/.exec(body)?.[1]);
    pts.push([
      Math.round((t - startMs) / 1000),
      round(parseFloat(a.lat), 6), round(parseFloat(a.lon), 6),
      Number.isFinite(ele) ? round(ele, 1) : null,
      Number.isFinite(speed) && speed >= 0 ? round(speed, 2) : null,
    ]);
  }
  if (pts.length <= max) return pts;
  const step = pts.length / max;
  const out = [];
  for (let i = 0; i < max; i++) out.push(pts[Math.floor(i * step)]);
  out.push(pts[pts.length - 1]);
  return out;
}
