// Import: pick where your data is, then either connect that app once or follow its steps to a file.
import { esc, ago } from './app.js';

const q = s => document.querySelector(s);
const onPhoneApp = !!window.coachLocal; // the app without a server (phone-app/)
const isIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const link = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const plural = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

const GARMIN_STEPS = { daily: 'daily summaries', steps: 'steps', sleep: 'sleep', hrv: 'HRV', stress: 'stress', battery: 'Body Battery', vo2: 'VO₂ max', weight: 'weight', activities: 'activities', recordings: 'heart rate and routes' };
const upToDate = onPhoneApp ? 'Coach checks for new workouts when you open it.' : 'Coach checks again every 3 hours while it runs.';

// Apps Coach can read by itself, once it has a key. `say` describes a running sync, `done` a finished one.
const CONNECTIONS = {
  hevy: {
    intro: `Create a key in ${link('https://hevy.com/settings?developer', 'Hevy’s API settings')} (needs Hevy Pro) and paste it here. Coach then imports all your workouts, and new ones by itself.`,
    kept: onPhoneApp ? 'The key stays on this phone and is only sent to Hevy.' : 'The key stays on this machine and is only sent to Hevy.',
    say: p => (p ? `Reading workouts, page ${p.page} of ${p.of}…` : 'Reading workouts…'),
    done: r => (r.sessions || r.deleted ? `${[r.sessions && `${plural(r.sessions, 'workout')} imported`, r.deleted && `${plural(r.deleted, 'deleted workout')} removed`].filter(Boolean).join(', ')}. ` : '') + upToDate,
    changed: r => r.sessions || r.deleted,
  },
  garmin: {
    intro: `Create a key on ${link('https://connect.garmin.com/app/settings/personalApiToken', 'Garmin’s Personal API Key page')} and paste it here. Coach then imports your whole history, and new data by itself.`,
    kept: 'The key stays on this machine and is only sent to Garmin.',
    say: p => `Reading ${GARMIN_STEPS[p?.step] || 'your data'}${p?.of ? `, ${p.at} of ${p.of}` : ''}… ${plural(p?.values || 0, 'value')} and ${plural(p?.workouts || 0, 'workout')} so far. The first sync can take several minutes.`,
    done: r => [upToDate.replace('new workouts', 'new data'), r.waiting && `Heart rate and routes for ${plural(r.waiting, 'older activity').replace('activitys', 'activities')} follow in the next syncs.`,
      r.warnings?.length && `Some data couldn’t be read (${r.warnings.slice(0, 3).join('; ')}).`].filter(Boolean).join(' '),
    changed: r => r.values || r.workouts,
  },
};
if (onPhoneApp) delete CONNECTIONS.garmin; // needs the server

const save = isIphone ? 'Save it to Files, then choose it here.' : 'Get the file onto this device, then choose it here or drop it on this window.';
const SOURCES = [
  {
    key: 'apple', name: 'Apple Health', hint: 'Everything from your iPhone and Apple Watch', pick: 'Choose export.zip',
    icon: '<path d="M12 19.500 5.200 12.900a4.300 4.300 0 0 1 6.100-6.100l.7.700.7-.700a4.300 4.300 0 0 1 6.100 6.100Z"/>',
    note: 'Apple only lets iPhone apps read Health directly, not web apps like Coach. The export brings over your whole history in one file.',
    steps: isIphone
      ? ['Open Health and tap your picture at the top right.', 'Tap <b>Export All Health Data</b>. It can take a few minutes.', 'Choose <b>Save to Files</b>, come back here and choose <b>export.zip</b>.']
      : ['On your iPhone, open Health and tap your picture at the top right.', 'Tap <b>Export All Health Data</b>. It can take a few minutes.', 'AirDrop <b>export.zip</b> to this computer, then choose it here or drop it on this window.'],
    open: isIphone && ['x-apple-health://', 'Open Health'],
  },
  {
    key: 'hevy', name: 'Hevy', hint: 'Exercises, sets and weights', pick: 'Choose Hevy CSV', without: 'No Hevy Pro? Import a file',
    icon: '<path d="M4 9.500v5M7 7v10M17 7v10M20 9.500v5M7 12h10"/>',
    steps: ['In Hevy, open <b>Profile → Settings → Export &amp; Import Data</b>.', 'Tap <b>Export Workouts</b>.', save],
  },
  {
    key: 'garmin', name: 'Garmin', hint: 'Daily health, sleep and activities', pick: 'Choose Garmin zip', without: 'Import Garmin’s export file',
    icon: '<circle cx="12" cy="12" r="5.500"/><path d="M9.500 7 10 3h4l.500 4M9.500 17l.500 4h4l.500-4M12 9.500V12l1.700 1"/>',
    note: onPhoneApp && 'The direct connection needs Coach on a computer. Here you can import Garmin’s export file.',
    steps: [`Request your archive on Garmin’s ${link('https://www.garmin.com/account/datamanagement/', 'Export Your Data')} page.`, 'Garmin emails you a download link.', save],
  },
  {
    key: 'google', name: 'Google Fit', hint: 'Android phones and Wear OS', pick: 'Choose Takeout zip',
    icon: '<path d="M4 13h3.500l2-5 4 9 2.200-4H20"/>',
    steps: [`Open ${link('https://takeout.google.com', 'Google Takeout')} and select only <b>Fit</b>.`, 'Create the export and download the <b>takeout</b> zip.', 'Choose it here.'],
  },
  {
    key: 'strong', name: 'Strong', hint: 'Exercises, sets and weights', pick: 'Choose Strong CSV',
    icon: '<path d="M9 9a3 3 0 0 1 6 0M8.500 9h7l1.800 8.500a1.500 1.500 0 0 1-1.500 1.800H8.200a1.500 1.500 0 0 1-1.500-1.800Z"/>',
    steps: ['In Strong, open <b>Settings → Export Strong Data</b>.', save],
  },
  {
    key: 'activity', name: 'Strava, Komoot, Polar and others', hint: 'Single activities with route and heart rate', pick: 'Choose activity files',
    icon: '<circle cx="6.500" cy="17.500" r="2"/><circle cx="17.500" cy="6.500" r="2"/><path d="M8.500 17.500H14a3 3 0 0 0 0-6h-4a2.500 2.500 0 0 1 0-5h5.500"/>',
    steps: ['Open an activity on the app’s website and export it as <b>GPX</b>, <b>TCX</b> or <b>FIT</b>.', 'Choose the files here. You can pick several at once.'],
  },
  {
    key: 'file', name: 'Another file', hint: onPhoneApp ? 'A spreadsheet, or a backup from another Coach' : 'A spreadsheet of daily values', pick: 'Choose file',
    icon: '<path d="M7 3.500h6.500L18 8v12.500H7ZM13.500 3.500V8H18"/>',
    note: `A CSV works if it has a <code>date</code> column and columns such as <code>steps</code>, <code>weight [lb]</code> or <code>Resting heart rate</code>.${onPhoneApp ? ' A database backup (<code>.db</code>) from Coach on a computer replaces everything here.' : ''}`,
  },
];
const byKey = Object.fromEntries(SOURCES.map(s => [s.key, s]));

const ico = s => `<svg viewBox="0 0 24 24" aria-hidden="true">${s.icon}</svg>`;
let current = null; // key of the open source, null for the list
let reload = () => {};
const status = {}, timers = {};

/* ---------- The list ---------- */

function hintFor(s) {
  const c = status[s.key];
  if (!c?.connected) return CONNECTIONS[s.key] ? `${s.hint}. Connects directly` : s.hint;
  if (c.running) return 'Importing…';
  if (c.error) return 'Connected, but the last import failed';
  return `Connected${c.lastSync ? `, updated ${ago(c.lastSync)}` : ''}`;
}
function renderList() {
  for (const list of document.querySelectorAll('.source-list')) {
    if (!list.children.length) {
      list.innerHTML = SOURCES.map(s => `<li><button type="button" class="source" data-source="${s.key}"><span class="source-ico">${ico(s)}</span><span class="source-text"><b>${esc(s.name)}</b><span></span></span><svg class="source-go" viewBox="0 0 24 24" aria-hidden="true"><path d="m9.500 6 6 6-6 6"/></svg></button></li>`).join('');
    }
    for (const b of list.querySelectorAll('[data-source]')) b.querySelector('.source-text span').textContent = hintFor(byKey[b.dataset.source]);
  }
}

/* ---------- One source ---------- */

function show(key) {
  current = byKey[key] ? key : null;
  const s = byKey[current];
  q('#import-title').textContent = s ? s.name : 'Import data';
  q('#import-back').hidden = !s;
  q('#import-list').hidden = !!s;
  q('#import-source').hidden = !s;
  if (!s) return;
  const c = CONNECTIONS[key];
  const file = `${s.note ? `<p class="muted small">${s.note}</p>` : ''}
    ${s.steps ? `<ol class="source-steps">${s.steps.map(x => `<li>${x}</li>`).join('')}</ol>` : ''}
    <div class="key-row">${s.open ? `<a class="btn" href="${s.open[0]}">${s.open[1]}</a>` : ''}<button class="btn ${c ? '' : 'primary'}" type="button" data-pick>${s.pick}</button></div>`;
  q('#import-source').innerHTML = c ? `
    <form class="key-form" hidden>
      <p>${c.intro}</p>
      <div class="key-row"><input type="password" name="key" placeholder="${s.name} API key" aria-label="${s.name} API key" autocomplete="off" required><button class="btn primary">Connect</button></div>
      <p class="muted small">${c.kept}</p>
    </form>
    <p class="source-status" role="status"></p>
    <div class="key-row source-actions" hidden>
      <button class="btn primary" type="button" data-do="sync">Import now</button>
      <button class="btn ghost" type="button" data-do="replace">Replace key</button>
      <button class="btn ghost" type="button" data-do="disconnect">Disconnect</button>
    </div>
    <details class="source-file"><summary>${s.without}</summary>${file}</details>` : file;
  if (c) { showConnection(); request(key); }
}

let replacing = false, checking = false;
function showConnection(message) {
  const c = CONNECTIONS[current], s = status[current], box = q('#import-source');
  if (!c) return;
  const form = !s?.connected || replacing;
  box.querySelector('.key-form').hidden = !s || !form;
  box.querySelector('.key-form .btn').disabled = checking;
  box.querySelector('.source-actions').hidden = !s || form;
  for (const b of box.querySelectorAll('.source-actions .btn')) b.disabled = !!s?.running;
  let text = message || '';
  if (!text && s?.connected && !replacing) {
    text = s.running ? c.say(s.progress)
      : s.error ? `The last import failed. ${s.error}`
      : s.result ? c.done(s.result)
      : `Connected${s.lastSync ? `, updated ${ago(s.lastSync)}` : ''}. ${c.done({})}`;
  }
  const p = box.querySelector('.source-status');
  p.textContent = text;
  p.classList.toggle('bad', !s?.running && !checking && !!(message || (!form && s?.error)));
}

// Asks for or changes a connection, and follows a running import until it's done
async function request(key, method = 'GET', body) {
  clearTimeout(timers[key]);
  let message;
  try {
    const r = await fetch(`/api/${key}`, { method, body: body && JSON.stringify(body) });
    const s = await r.json();
    if (!r.ok) throw new Error(s.error);
    const wasRunning = status[key]?.running;
    status[key] = s;
    if (method === 'PUT') replacing = false;
    if (s.running) timers[key] = setTimeout(request, 1000, key);
    else if (wasRunning && s.result && CONNECTIONS[key].changed(s.result)) reload();
  } catch (e) {
    message = e instanceof TypeError ? 'Coach isn’t answering. Check that it’s still running.' : e.message;
    if (status[key]?.running) timers[key] = setTimeout(request, 3000, key);
  }
  renderList();
  if (current === key) { checking = false; showConnection(message); }
}

/* ---------- Dialog ---------- */

const dialog = q('#import-dialog');
export function openImport(key) {
  replacing = checking = false;
  q('#progress').hidden = true;
  renderList();
  show(key);
  if (!dialog.open) dialog.showModal();
  for (const k of Object.keys(CONNECTIONS)) if (k !== key) request(k);
}

// The phone app has no server that keeps going, so it catches up whenever it's opened
const STALE_MS = 3600e3;
async function catchUp() {
  await request('hevy');
  const s = status.hevy;
  if (s?.connected && !s.running && !(Date.now() - new Date(s.lastSync) < STALE_MS)) request('hevy', 'POST');
}

export function initSources({ load, upload }) {
  reload = load;
  renderList();
  // Any button marked data-source opens the import at that source
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-source]');
    if (!b) return;
    if (dialog.contains(b)) { replacing = checking = false; show(b.dataset.source); q('#import-back').focus(); } else openImport(b.dataset.source);
  });
  q('#btn-import').addEventListener('click', () => openImport());
  q('#import-back').addEventListener('click', () => {
    const from = current;
    show(null);
    q(`#import-list [data-source="${from}"]`)?.focus();
  });

  const box = q('#import-source');
  box.addEventListener('submit', e => {
    e.preventDefault();
    checking = true;
    showConnection(`Checking the key with ${byKey[current].name}…`);
    request(current, 'PUT', { key: e.target.elements.key.value });
  });
  box.addEventListener('click', e => {
    if (e.target.closest('[data-pick]')) return q('#file').click();
    const action = e.target.closest('[data-do]')?.dataset.do;
    if (action === 'sync') request(current, 'POST');
    if (action === 'disconnect') request(current, 'DELETE');
    if (action === 'replace') { replacing = true; showConnection(); box.querySelector('input').focus(); }
  });

  if (onPhoneApp) q('#file').removeAttribute('accept'); // iOS greys out .fit and .db files otherwise
  q('#file').addEventListener('change', e => {
    if (e.target.files.length) upload(e.target.files);
    e.target.value = '';
  });
  // Files can be dropped anywhere, whether or not the dialog is open
  const over = on => dialog.classList.toggle('over', on);
  addEventListener('dragover', e => { e.preventDefault(); over(true); });
  addEventListener('dragleave', e => { if (!e.relatedTarget) over(false); });
  addEventListener('drop', e => {
    e.preventDefault();
    over(false);
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    if (!dialog.open) openImport();
    upload(files);
  });

  if (onPhoneApp) {
    catchUp();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUp(); });
  } else for (const key of Object.keys(CONNECTIONS)) request(key); // follows an import that started with Coach
}
