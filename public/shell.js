// App chrome: appearance settings, command palette, keyboard shortcuts, overview layout and sidebar icons.
import { openPhone } from './phone.js';
import { el, esc, download, store, toast, meta, page, range, PAGES, navigate, setRange, setFocus, showPage } from './app.js';

const q = s => document.querySelector(s);
const theme = () => window.coachTheme;

// ---------- sidebar icons (24×24 line icons) ----------
const ICONS = {
  home: '<path d="M4 11 12 4l8 7M6 10v9h12v-9"/>',
  insights: '<path d="M9 17.5h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z"/>',
  explore: '<circle cx="6" cy="17" r="1.6"/><circle cx="11" cy="11" r="1.6"/><circle cx="14.5" cy="14.5" r="1.6"/><circle cx="19" cy="6" r="1.6"/><path d="M3 3v18h18"/>',
  records: '<path d="M7 4h10v5a5 5 0 0 1-10 0Z"/><path d="M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v4M8 20h8"/>',
  profile: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.6 3.9-5.4 7-5.4s5.800 1.8 7 5.4"/>',
  journal: '<path d="M6 3h12v18H6zM9.500 8h5M9.500 12h5M9.500 16h3"/>',
  activity: '<path d="M13 3 5 13.500h6L10 21l8-10.500h-6z"/>',
  heart: '<path d="M12 20s-8-4.800-8-10.500A4.500 4.500 0 0 1 12 7a4.500 4.500 0 0 1 8 2.500C20 15.200 12 20 12 20Z"/>',
  sleep: '<path d="M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500Z"/>',
  nutrition: '<path d="M12 8c-2-2-7-1.500-7 4s3.500 9 5.500 9c.6 0 1-.400 1.500-.400s.900.400 1.500.400c2 0 5.500-3.500 5.500-9s-5-6-7-4ZM12 8c0-3 1.500-4.500 3.500-5"/>',
  mind: '<circle cx="12" cy="12" r="8.500"/><path d="M8 14c1 1.400 2.300 2 4 2s3-.600 4-2M9 9.500h.010M15 9.500h.010"/>',
  workouts: '<circle cx="14" cy="4.500" r="1.800"/><path d="m13 8.500-3 4 3.500 2.700-1.300 5M10 12.500l-4 2M13 8.500l3 2.800 3-.800M13 8.500 8.500 9 7 11.500"/>',
  strength: '<path d="M6.500 7v10M17.500 7v10M3.500 9.500v5M20.500 9.500v5M6.500 12h11"/>',
  reports: '<path d="M5 3h10l4 4v14H5zM15 3v4h4M9 17v-4M12 17v-7M15 17v-2"/>',
};
export const navIcon = key => (ICONS[key] ? `<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[key]}</svg>` : '<span class="ico"></span>');

// ---------- appearance ----------
function renderAppearance() {
  const p = theme().get();
  q('#ap-palettes').innerHTML = theme().PALETTES.map(([id, name, [bg, surface, accent]]) =>
    `<button type="button" class="swatch${p.palette === id ? ' on' : ''}" data-palette-id="${id}" aria-pressed="${p.palette === id}">
      <span class="sw" style="background:${bg}"><i style="background:${surface}"></i><b style="background:${accent}"></b></span>${name}</button>`).join('');
  for (const seg of document.querySelectorAll('#appearance-dialog .seg[data-pref]')) {
    for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-selected', String(p[seg.dataset.pref]) === b.dataset.v);
  }
  q('#ap-privacy').checked = !!p.privacy;
}
function openAppearance() {
  renderAppearance();
  q('#appearance-dialog').showModal();
}
const togglePrivacy = () => {
  theme().set({ privacy: !theme().get().privacy });
  toast(theme().get().privacy ? 'Privacy mode on — hover to reveal' : 'Privacy mode off');
};
const toggleDark = () => theme().set({ mode: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' });

// ---------- overview layout ----------
const SECTIONS = [['goals', 'Daily goals'], ['readiness', 'Readiness'], ['insights', 'Insights'], ['highlights', 'Highlights'], ['month', 'This month'], ['body', 'Body'], ['workouts', 'Recent workouts'], ['records', 'Recent strength records']];
export const DEFAULT_HIGHLIGHTS = ['steps', 'active_energy', 'exercise_min', 'sleep_total', 'resting_hr', 'hrv', 'hrv_rmssd', 'body_battery', 'vo2max', 'calories_in'];
const readList = (key, fallback) => {
  try { return JSON.parse(store.get(key, 'null')) ?? fallback; } catch { return fallback; }
};
export const highlights = () => readList('highlights', DEFAULT_HIGHLIGHTS);
export function applyLayout() {
  const hidden = new Set(readList('hiddenSections', []));
  for (const n of document.querySelectorAll('[data-section]')) n.classList.toggle('user-off', hidden.has(n.dataset.section));
}
function openCustomize() {
  const hidden = new Set(readList('hiddenSections', []));
  const chosen = new Set(highlights());
  const box = (name, value, label, on) => `<label class="check"><input type="checkbox" name="${name}" value="${value}" ${on ? 'checked' : ''}> ${esc(label)}</label>`;
  q('#cu-sections').innerHTML = SECTIONS.map(([k, l]) => box('section', k, l, !hidden.has(k))).join('');
  q('#cu-metrics').innerHTML = meta.metrics.filter(m => m.category !== 'body' && !m.micro).map(m => box('metric', m.key, m.label, chosen.has(m.key))).join('');
  q('#customize-dialog').showModal();
}
function saveCustomize() {
  const all = name => [...document.querySelectorAll(`#customize-dialog input[name="${name}"]`)];
  store.set('hiddenSections', JSON.stringify(all('section').filter(i => !i.checked).map(i => i.value)));
  store.set('highlights', JSON.stringify(all('metric').filter(i => i.checked).map(i => i.value)));
  showPage();
}

// ---------- command palette ----------
const RANGE_NAMES = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days', 182: 'Last 6 months', ytd: 'Year to date', 365: 'Last year', all: 'All time' };

function commands() {
  const hasData = !!meta?.range.last;
  const out = [];
  const add = (group, label, run, extra = '') => out.push({ group, label, run, hay: `${group} ${label} ${extra}`.toLowerCase() });
  if (hasData) {
    for (const [key, p] of Object.entries(PAGES)) add('Go to', p.title, () => navigate(p.path), key);
    for (const m of meta.metrics.filter(m => m.category !== 'body')) add('Metric', m.label, () => { setFocus(m.key); navigate(PAGES[m.category].path); }, m.key);
    for (const [v, label] of Object.entries(RANGE_NAMES)) add('Range', label, () => setRange(v));
    add('Action', 'Customise overview', () => { navigate('/'); openCustomize(); }, 'layout sections highlights');
    add('Action', 'Set daily goals', () => { navigate('/'); q('#btn-goals').click(); }, 'rings targets');
  }
  add('Action', 'Import data', () => q('#btn-import').click(), 'upload file');
  add('Action', 'Share with Claude', () => q('#btn-claude').click(), 'export summary prompt');
  if (!meta?.remote && !window.coachLocal) add('Action', 'On your phone', openPhone, 'iphone mobile qr code pair connect');
  add('Action', 'Appearance', openAppearance, 'theme colour settings');
  add('Action', 'Toggle light / dark', toggleDark, 'theme mode');
  add('Action', 'Toggle privacy mode', togglePrivacy, 'blur hide numbers');
  add('Action', 'Keyboard shortcuts', () => q('#help-dialog').showModal(), 'help keys');
  add('Action', 'Print this page', () => print(), 'pdf save');
  add('Download', 'Workouts calendar (.ics)', () => download('/api/export/workouts.ics'), 'ical google calendar');
  add('Download', 'Database backup', () => download('/api/export/backup.db'), 'sqlite');
  for (const [id, name] of theme().PALETTES) add('Theme', name, () => theme().set({ palette: id }), id);
  return out;
}

let cmdList = [], cmdSel = 0;
function renderCommands() {
  const words = q('#cmd-input').value.toLowerCase().split(/\s+/).filter(Boolean);
  const all = commands();
  cmdList = (words.length ? all.filter(c => words.every(w => c.hay.includes(w))) : all.filter(c => c.group === 'Go to' || c.group === 'Action')).slice(0, 40);
  cmdSel = Math.min(cmdSel, Math.max(0, cmdList.length - 1));
  const ul = q('#cmd-list');
  ul.innerHTML = cmdList.length ? '' : '<li class="muted">Nothing matches.</li>';
  cmdList.forEach((c, i) => {
    const li = el('li', { className: i === cmdSel ? 'sel' : '' }, `<span>${esc(c.label)}</span><span class="muted small">${c.group}</span>`);
    li.addEventListener('click', () => runCommand(i));
    li.addEventListener('mousemove', () => {
      if (cmdSel === i) return;
      ul.children[cmdSel]?.classList.remove('sel');
      cmdSel = i;
      li.classList.add('sel');
    });
    ul.append(li);
  });
  ul.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
function runCommand(i) {
  const c = cmdList[i];
  if (!c) return;
  q('#cmd-dialog').close();
  c.run();
}
function openPalette() {
  if (document.querySelector('dialog[open]')) return;
  q('#cmd-input').value = '';
  cmdSel = 0;
  renderCommands();
  q('#cmd-dialog').showModal();
  q('#cmd-input').focus();
}

// ---------- shortcuts ----------
const GO = { o: '/', i: '/insights', x: '/explore', r: '/records', p: '/profile', j: '/journal', w: '/workouts', s: '/strength', m: '/reports', a: '/activity', h: '/heart', z: '/sleep', n: '/nutrition' };
const RANGE_KEYS = { 1: '7', 2: '30', 3: '90', 4: '182', 5: 'ytd', 6: '365', 7: 'all' };
let goPending = 0;

function onKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return openPalette(); }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  const k = e.key.toLowerCase();
  if (goPending && Date.now() - goPending < 1200 && GO[k]) { goPending = 0; if (meta?.range.last) navigate(GO[k]); return; }
  goPending = 0;
  if (k === 'g') goPending = Date.now();
  else if (k === '/') { e.preventDefault(); openPalette(); }
  else if (e.key === '?') q('#help-dialog').showModal();
  else if (k === 't') toggleDark();
  else if (k === 'b') togglePrivacy();
  else if (RANGE_KEYS[k] && meta?.range.last) setRange(RANGE_KEYS[k]);
}

export function initShell() {
  addEventListener('keydown', onKey);
  q('#btn-search').addEventListener('click', openPalette);
  q('#btn-appearance').addEventListener('click', openAppearance);
  q('#cmd-input').addEventListener('input', () => { cmdSel = 0; renderCommands(); });
  q('#cmd-input').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      cmdSel = (cmdSel + (e.key === 'ArrowDown' ? 1 : -1) + cmdList.length) % (cmdList.length || 1);
      renderCommands();
    } else if (e.key === 'Enter') { e.preventDefault(); runCommand(cmdSel); }
  });
  q('#ap-palettes').addEventListener('click', e => {
    const id = e.target.closest('[data-palette-id]')?.dataset.paletteId;
    if (id) theme().set({ palette: id });
  });
  q('#appearance-dialog').addEventListener('click', e => {
    const b = e.target.closest('.seg[data-pref] button');
    if (b) theme().set({ [b.parentElement.dataset.pref]: b.dataset.v });
  });
  q('#ap-privacy').addEventListener('change', e => theme().set({ privacy: e.target.checked }));
  addEventListener('appearance', renderAppearance);
  q('#btn-customize').addEventListener('click', openCustomize);
  q('#customize-dialog').addEventListener('change', saveCustomize);
  q('#cu-reset').addEventListener('click', () => {
    store.set('hiddenSections', '[]');
    store.set('highlights', JSON.stringify(DEFAULT_HIGHLIGHTS));
    q('#customize-dialog').close();
    showPage();
  });
}
