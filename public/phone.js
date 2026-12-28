// Phones: the "On your phone" dialog (shown on the computer), the bottom tab bar, and touch on charts.
import { api, el, esc, meta, toast, hideTip } from './app.js';

const q = s => document.querySelector(s);

// ---------- the dialog on the computer ----------
let timer;
function show(s) {
  q('#ph-on').hidden = s.enabled;
  q('#ph-live').hidden = !s.enabled;
  q('#ph-error').hidden = !s.error;
  q('#ph-error').textContent = s.error || '';
  q('#ph-pair').hidden = !s.pairing;
  q('#ph-new').hidden = !!s.pairing || !s.url;
  if (s.pairing) {
    const src = `data:image/svg+xml,${encodeURIComponent(s.pairing.qr)}`;
    if (q('#ph-qr').src !== src) q('#ph-qr').src = src;
    q('#ph-code').textContent = `${s.pairing.code.slice(0, 4)}-${s.pairing.code.slice(4)}`;
  }
  q('#ph-url').textContent = s.url || '';
  q('#ph-alt').textContent = s.altUrl ? ` (or ${s.altUrl})` : '';
  q('#ph-address').hidden = !s.url;
  if (s.enabled && !s.url && !s.error) { q('#ph-error').hidden = false; q('#ph-error').textContent = 'This computer isn’t on a network.'; }
  q('#ph-devices').innerHTML = s.devices.map(d => `<li><span><span class="title">${esc(d.name)}</span><br><span class="subtle">connected ${new Date(d.paired).toLocaleDateString()} · last used ${new Date(d.seen).toLocaleDateString()}</span></span><button class="link-btn" type="button" data-id="${d.id}">Remove</button></li>`).join('');
}
let known = null;
async function request(path = '', method = 'GET') {
  clearTimeout(timer);
  try {
    const s = await api(`/api/phone${path}`, { method });
    if (method === 'GET' && known !== null && s.devices.length > known) toast(`${s.devices.at(-1).name} connected`);
    known = s.devices.length;
    show(s);
    if (s.pairing && q('#phone-dialog').open) timer = setTimeout(request, 2000); // notices when the phone has paired
  } catch (e) {
    q('#ph-error').hidden = false;
    q('#ph-error').textContent = e.message;
  }
}
export function openPhone() {
  known = null;
  q('#phone-dialog').showModal();
  request();
}

// ---------- tab bar ----------
const TABS = ['home', 'workouts', 'strength', 'journal'];
const SHORT = { home: 'Overview', journal: 'Journal' };
export function renderTabs() {
  const bar = q('#tabbar'), all = q('#more-pages');
  bar.innerHTML = all.innerHTML = '';
  for (const link of document.querySelectorAll('#sidebar .nav-link')) {
    const key = link.dataset.page;
    all.append(link.cloneNode(true));
    if (!TABS.includes(key)) continue;
    const tab = link.cloneNode(true);
    tab.querySelector('.count')?.remove();
    if (SHORT[key]) tab.children[1].textContent = SHORT[key];
    bar.append(tab);
  }
  // Same order as TABS, whatever the sidebar's is
  for (const key of TABS) { const t = bar.querySelector(`[data-page="${key}"]`); if (t) bar.append(t); }
  const more = el('button', { type: 'button', className: 'nav-link', id: 'tab-more' }, '<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h14"/></svg><span>More</span>');
  more.addEventListener('click', () => q('#more-dialog').showModal());
  bar.append(more);
}
export const markTab = page => q('#tab-more')?.classList.toggle('active', !TABS.includes(page));

// ---------- touch ----------
// Charts listen for mouse events. Dragging a finger along one moves the readout; a sideways drag never
// scrolls the page because charts have touch-action: pan-y.
function initTouch() {
  let target = null;
  const send = (type, t) => target.dispatchEvent(new MouseEvent(type, { bubbles: type === 'mousemove', clientX: t?.clientX, clientY: t?.clientY }));
  const release = () => {
    if (!target) return;
    const svg = target.ownerSVGElement;
    send('mouseleave');
    svg?.dispatchEvent(new MouseEvent('mouseleave'));
    target = null;
    hideTip();
  };
  document.addEventListener('touchstart', e => {
    release();
    const node = e.target.closest?.('.chart svg *, .lanes svg *');
    if (!node || e.touches.length > 1) return;
    target = node;
    send('mousemove', e.touches[0]);
  }, { passive: true });
  document.addEventListener('touchmove', e => { if (target) send('mousemove', e.touches[0]); }, { passive: true });
  document.addEventListener('touchcancel', release, { passive: true }); // the page started scrolling
  addEventListener('scroll', () => { release(); hideTip(); }, { passive: true });
}

export function initPhone() {
  initTouch();
  q('#btn-phone').addEventListener('click', openPhone);
  q('#ph-enable').addEventListener('click', () => request('', 'PUT'));
  q('#ph-disable').addEventListener('click', () => request('', 'DELETE'));
  q('#ph-newcode').addEventListener('click', () => request('/code', 'POST'));
  q('#ph-devices').addEventListener('click', e => {
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (id) request(`/devices/${id}`, 'DELETE');
  });
  q('#more-dialog').addEventListener('click', e => { if (e.target.closest('a, button[data-run]') || e.target === e.currentTarget) q('#more-dialog').close(); });
  for (const b of document.querySelectorAll('#more-dialog [data-run]')) b.addEventListener('click', () => q(b.dataset.run).click());
}
export function applyDevice() {
  document.documentElement.classList.toggle('remote', !!meta?.remote);
}
