// Usage: npm run import -- ~/Downloads/export.zip   (Apple Health, Google Fit Takeout, Garmin export, or Hevy CSV)
import { runImport } from '../lib/runImport.js';
import { writeExports, EXPORT_DIR } from '../lib/exporter.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run import -- <export.zip | takeout.zip | garmin.zip | workouts.csv (Hevy/Strong) | activity.gpx/.tcx/.fit | daily.csv>');
  process.exit(1);
}

const t0 = Date.now();
const result = await runImport(file, ({ bytes, total, records }) => {
  const pct = total ? ` (${Math.round((bytes / total) * 100)}%)` : '';
  process.stdout.write(`\r${(bytes / 1e6).toFixed(0)} MB${pct} · ${records.toLocaleString()} records`);
});
writeExports();
const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (result.kind === 'activity') {
  console.log(`${result.type} ${result.merged ? 'merged with an existing workout' : 'added'} in ${secs}s`);
} else if (result.kind === 'csv') {
  console.log(`Imported ${result.values} values across ${result.days} days in ${secs}s`);
} else if (result.kind === 'hevy') {
  console.log(`Imported ${result.sessions} ${result.app || 'Hevy'} sessions (${result.sets} sets, ${result.addedWorkouts} not in Apple Health) in ${secs}s`);
} else {
  console.log(`\nImported ${result.records.toLocaleString()} records → ${result.days} days, ${result.values} daily values, ${result.workouts} workouts in ${secs}s`);
}
console.log(`LLM-ready files: ${EXPORT_DIR}`);
