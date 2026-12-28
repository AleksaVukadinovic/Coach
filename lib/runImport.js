import fs from 'node:fs';
import { importExport } from './importExport.js';
import { importHevyCsv, looksLikeHevyCsv } from './hevy.js';
import { importStrongCsv, looksLikeStrongCsv } from './strong.js';
import { importDailyCsv, looksLikeDailyCsv } from './csvImport.js';
import { importActivityFile } from './activityFile.js';
import { looksLikeFit } from './fit.js';
import { importGarminExport, isGarminZip } from './garmin.js';
import { importGoogleFit, looksLikeGoogleFitCsv, isGoogleFitZip } from './googleFit.js';

// Picks the importer from the file's first bytes: Apple Health zip/xml, Google Fit Takeout zip/CSV,
// Garmin export zip, a Hevy CSV…
export async function runImport(file, onProgress) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(4096);
  const n = fs.readSync(fd, head, 0, 4096, 0);
  fs.closeSync(fd);
  const text = head.subarray(0, n).toString('utf8').replace(/^\uFEFF/, '');
  const firstLine = text.split('\n')[0];
  if (looksLikeFit(head.subarray(0, n))) return { kind: 'activity', ...importActivityFile(file) };
  if (looksLikeHevyCsv(firstLine)) return { kind: 'hevy', ...importHevyCsv(file) };
  // Strong sessions share the strength tables and the 'hevy' result shape
  if (looksLikeStrongCsv(firstLine)) return { kind: 'hevy', app: 'Strong', ...importStrongCsv(file) };
  if (/<gpx\b|<TrainingCenterDatabase/.test(text)) return { kind: 'activity', ...importActivityFile(file) };
  if (looksLikeGoogleFitCsv(firstLine)) return { kind: 'google_fit', ...(await importGoogleFit(file, onProgress)) };
  if (looksLikeDailyCsv(firstLine)) return { kind: 'csv', ...importDailyCsv(file) };
  if (text.startsWith('PK')) {
    if (isGoogleFitZip(file)) return { kind: 'google_fit', ...(await importGoogleFit(file, onProgress)) };
    if (isGarminZip(file)) return { kind: 'garmin', ...(await importGarminExport(file, onProgress)) };
    return { kind: 'export', ...(await importExport(file, onProgress)) };
  }
  if (text.startsWith('<?xml') || text.includes('<HealthData')) return { kind: 'export', ...(await importExport(file, onProgress)) };
  throw new Error('Unrecognised file. Use Apple Health’s export.zip, a Google Fit Takeout zip/CSV, Garmin’s export zip, a Hevy or Strong CSV, a GPX/TCX/FIT activity, or a CSV with a date column.');
}
