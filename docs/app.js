import { initShell, navIcon, applyLayout, highlights } from './shell.js';
import { initPhone, renderTabs, markTab, applyDevice } from './phone.js';
import { initPages, resetPageCaches, renderDailyGoals, renderRecords, renderExplore } from './pages.js';

const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, html = '') => Object.assign(document.createElement(tag), attrs, html ? { innerHTML: html } : {});
const SVG = 'http://www.w3.org/2000/svg';

async function api(path, opts) {
  const r = await fetch(path, opts);
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) location.replace('/pair'); // this phone was removed on the computer
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
}
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

let meta = null;
let journal = []; // journal entries, shaded on charts
let series = {}, prev = {}, workouts = [], prevWorkouts = [];
let range = store.get('range', '30');
let focus = store.get('focus', 'steps');

// ---------- dates & numbers ----------
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const weekStart = d => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5) + 1;
const fmtDay = (d, opts = { month: 'short', day: 'numeric' }) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, opts);
const fmtMonth = d => new Date(d.slice(0, 7) + '-15T12:00:00').toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
const fmtNum = (v, dec = 0) => v == null || !Number.isFinite(v) ? '—' : v.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
const ago = iso => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};
const catColor = cat => `var(--c-${cat})`;

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 2200);
}

// ---------- periods ----------
function bounds() {
  let to = meta.range.last;
  if (range === 'all') return { from: meta.range.first, to, prevFrom: null, prevTo: null, days: daysBetween(meta.range.first, to) };
  let from;
  if (range === 'custom') {
    const c = customRange();
    from = c.from; to = c.to;
  } else if (range === 'ytd') from = `${to.slice(0, 4)}-01-01`;
  else from = addDays(to, -(Number(range) || 30) + 1);
  const n = daysBetween(from, to);
  const prevTo = addDays(from, -1);
  return { from, to, prevFrom: addDays(prevTo, -n + 1), prevTo, days: n };
}
function customRange() {
  const last = meta.range.last;
  const from = store.get('customFrom', addDays(last, -29)), to = store.get('customTo', last);
  return from <= to ? { from, to } : { from: to, to: from };
}

function stat(m, pts) {
  if (!pts?.length) return null;
  if (m.agg === 'last') return pts[pts.length - 1][1];
  return pts.reduce((s, p) => s + p[1], 0) / pts.length;
}

function delta(m, cur, before) {
  if (cur == null || before == null) return null;
  const diff = cur - before;
  const usePct = m.agg === 'sum' && before > 0;
  const mag = usePct ? Math.abs(diff / before) * 100 : Math.abs(diff);
  const flat = usePct ? mag < 1 : mag < 0.5 * 10 ** -m.decimals;
  const cls = flat || !m.better ? 'flat' : (diff > 0) === (m.better === 'up') ? 'good' : 'bad';
  const arrow = flat ? '→' : diff > 0 ? '↑' : '↓';
  const text = usePct ? `${mag.toFixed(0)}%` : `${mag.toFixed(m.decimals)} ${m.unit}`;
  return { cls, html: `<span class="delta ${cls}">${arrow} ${text}</span>` };
}

// Daily points -> day / week / month buckets depending on the span
function bucketUnit(days) { return days <= 120 ? 'day' : days <= 800 ? 'week' : 'month'; }
function bucket(pts, unit) {
  if (unit === 'day') return pts;
  const key = unit === 'week' ? weekStart : d => d.slice(0, 7) + '-01';
  const g = new Map();
  for (const [d, v] of pts) {
    const k = key(d);
    const a = g.get(k) || [0, 0];
    a[0] += v; a[1]++;
    g.set(k, a);
  }
  return [...g].map(([k, [s, n]]) => [k, s / n]);
}
function xKeys(unit, from, to, ...lists) {
  if (unit === 'day') {
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }
  return [...new Set(lists.flat().map(p => p[0]))].sort();
}

function niceTicks(min, max, count = 4) {
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= step0);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return ticks;
}

// ---------- charts ----------
function svg(tag, attrs = {}) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}
function roundedBar(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

const tooltip = $('#tooltip');
function showTip(x, y, html) {
  // Modal dialogs render in the top layer, so the tooltip must live inside the open one to stay visible.
  const host = document.querySelector('dialog[open]') || document.body;
  if (tooltip.parentNode !== host) host.append(tooltip);
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const w = tooltip.offsetWidth / 2;
  tooltip.style.left = Math.min(Math.max(x, w + 8), innerWidth - w - 8) + 'px';
  tooltip.style.top = Math.max(y, tooltip.offsetHeight + 20) + 'px';
}
// Downloads go through a link, which the phone app answers itself
function download(href) {
  const a = el('a', { href, download: '' });
  document.body.append(a);
  a.click();
  a.remove();
}
const hideTip = () => (tooltip.hidden = true);

/**
 * layers: [{ key, label, color, pts:[[date,v]], kind:'bar'|'line', stack?:true, thin?:true }]
 */
function drawChart(container, { layers, keys, unit, m, zeroBased, refLine }) {
  container.innerHTML = '';
  const W = container.clientWidth, H = container.clientHeight;
  if (W < 100) return;
  const pad = { l: 44, r: 8, t: 10, b: 26 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${m.label} chart` });
  container.append(root);
  if (!keys.length) return;

  const idx = new Map(keys.map((k, i) => [k, i]));
  const maps = layers.map(l => new Map(l.pts));
  const stacks = layers.filter(l => l.stack);
  let lo = Infinity, hi = -Infinity;
  for (const k of keys) {
    let s = 0;
    for (const l of stacks) s += new Map(l.pts).get(k) || 0;
    if (stacks.length) hi = Math.max(hi, s);
  }
  layers.forEach((l, i) => { if (!l.stack) for (const [, v] of l.pts) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
  if (refLine && Number.isFinite(refLine.value)) { lo = Math.min(lo, refLine.value); hi = Math.max(hi, refLine.value); }
  if (zeroBased || stacks.length) lo = 0;
  else { const padv = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 1; lo -= padv; hi += padv; }
  if (!Number.isFinite(hi)) return;
  const ticks = niceTicks(lo, hi);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const Y = v => pad.t + ih - ((v - y0) / (y1 - y0)) * ih;
  const band = iw / keys.length;
  const X = i => pad.l + band * i + band / 2;

  const axis = svg('g', { class: 'axis' });
  for (const t of ticks) {
    axis.append(svg('line', { class: 'gridline', x1: pad.l, x2: W - pad.r, y1: Y(t), y2: Y(t) }));
    const tx = svg('text', { x: pad.l - 8, y: Y(t) + 4, 'text-anchor': 'end' });
    tx.textContent = Math.abs(t) >= 10000 ? `${t / 1000}k` : fmtNum(t, Number.isInteger(t) ? 0 : 1);
    axis.append(tx);
  }
  const labelEvery = Math.max(1, Math.ceil(keys.length / Math.max(2, Math.floor(iw / 80))));
  keys.forEach((k, i) => {
    if ((keys.length - 1 - i) % labelEvery) return;
    const tx = svg('text', { x: X(i), y: H - 6, 'text-anchor': 'middle' });
    tx.textContent = unit === 'month' ? fmtMonth(k) : fmtDay(k);
    axis.append(tx);
  });
  root.append(axis);

  // Shade the days (weeks, months) a journal entry touches, behind the data
  const spanEnd = k => (unit === 'week' ? addDays(k, 6) : unit === 'month' ? addDays(addDays(k, 31).slice(0, 7) + '-01', -1) : k);
  const events = keys.map(k => journal.filter(e => e.start <= spanEnd(k) && e.end >= k));
  events.forEach((list, i) => {
    // In weekly and monthly views a one-off note would shade almost everything, so only mark longer periods there
    if (!list.some(e => unit === 'day' || daysBetween(e.start, e.end) > 2)) return;
    root.append(svg('rect', { class: 'event-band', x: pad.l + band * i, y: pad.t, width: band, height: ih }));
  });

  const barW = Math.max(2, Math.min(28, band - 2));
  const base = new Array(keys.length).fill(0);
  layers.forEach((l, li) => {
    const g = svg('g');
    if (l.kind === 'bar') {
      for (const [k, v] of l.pts) {
        const i = idx.get(k);
        if (i == null || !(v > 0)) continue;
        const b = l.stack ? base[i] : 0;
        const top = Y(b + v), bottom = Y(b);
        // 2px surface gap between stacked segments; only the topmost segment is rounded
        const isTop = !l.stack || !stacks.slice(stacks.indexOf(l) + 1).some(s => (maps[layers.indexOf(s)].get(k) || 0) > 0);
        const h = bottom - top - (l.stack && b > 0 ? 2 : 0);
        g.append(svg('path', { d: isTop ? roundedBar(X(i) - barW / 2, top, barW, h) : `M${X(i) - barW / 2},${top}h${barW}v${h}h${-barW}Z`, fill: l.color, opacity: l.faded ? 0.35 : 1 }));
        if (l.stack) base[i] += v;
      }
    } else {
      let d = '', pen = false;
      keys.forEach((k, i) => {
        const v = maps[li].get(k);
        if (v == null) { pen = l.bridge ? pen : false; return; }
        d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`;
        pen = true;
      });
      g.append(svg('path', { d, fill: 'none', stroke: l.color, 'stroke-width': l.thin ? 1.5 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'stroke-dasharray': l.dashed ? '4 3' : '' }));
      if (l.dots) {
        for (const [k, v] of l.pts) {
          const i = idx.get(k);
          if (i != null) g.append(svg('circle', { cx: X(i), cy: Y(v), r: 3, fill: l.color, stroke: 'var(--surface)', 'stroke-width': 2 }));
        }
      }
    }
    root.append(g);
  });

  if (refLine && Number.isFinite(refLine.value)) {
    const ry = Y(refLine.value);
    const rg = svg('g', { class: 'refline' });
    rg.append(svg('line', { x1: pad.l, x2: W - pad.r, y1: ry, y2: ry, stroke: refLine.color || 'var(--text-2)', 'stroke-width': 1.5, 'stroke-dasharray': '5 4' }));
    if (refLine.label) {
      const rl = svg('text', { x: W - pad.r - 4, y: Math.max(pad.t + 10, ry - 5), 'text-anchor': 'end', fill: refLine.color || 'var(--text-2)' });
      rl.textContent = refLine.label;
      rg.append(rl);
    }
    root.append(rg);
  }

  // hover layer
  const cross = svg('line', { class: 'crosshair', y1: pad.t, y2: pad.t + ih, visibility: 'hidden' });
  const marker = svg('circle', { r: 5, fill: layers.find(l => !l.stack && l.kind === 'line' && !l.thin)?.color || 'none', stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
  root.append(cross, marker);
  const hit = svg('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' });
  root.append(hit);
  hit.addEventListener('mousemove', e => {
    const r = root.getBoundingClientRect();
    const i = Math.max(0, Math.min(keys.length - 1, Math.floor((e.clientX - r.left - pad.l) / band)));
    const k = keys[i];
    const vals = layers.map((l, li) => [l, maps[li].get(k)]).filter(([, v]) => v != null);
    cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
    const main = layers.findIndex(l => l.kind === 'line' && !l.thin);
    const mv = main >= 0 ? maps[main].get(k) : null;
    if (mv != null) { marker.setAttribute('cx', X(i)); marker.setAttribute('cy', Y(mv)); marker.setAttribute('visibility', 'visible'); }
    else marker.setAttribute('visibility', 'hidden');
    const label = unit === 'day' ? fmtDay(k, { weekday: 'short', month: 'short', day: 'numeric' })
      : unit === 'week' ? `Week of ${fmtDay(k)}` : fmtMonth(k);
    const rows = vals.length
      ? vals.map(([l, v]) => `<div class="tt-row"><span>${l.label}</span><b>${fmtNum(v, m.decimals)} ${m.unit}</b></div>`).join('')
      : '<div>No data</div>';
    const total = stacks.length > 1 ? stacks.reduce((s, l) => s + (maps[layers.indexOf(l)].get(k) || 0), 0) : null;
    const notes = events[i].slice(0, 3).map(e => `<div class="tt-note">● ${esc([e.tag, e.text.length > 40 ? `${e.text.slice(0, 40)}…` : e.text].filter(Boolean).join(': '))}</div>`).join('');
    showTip(r.left + X(i) * (r.width / W), r.top + pad.t, `<div class="tt-date">${label}${unit !== 'day' && !m.total ? ' · daily avg' : ''}</div>${rows}${total ? `<div class="tt-row"><span>Total</span><b>${fmtNum(total, m.decimals)} ${m.unit}</b></div>` : ''}${notes}`);
  });
  hit.addEventListener('mouseleave', () => { hideTip(); cross.setAttribute('visibility', 'hidden'); marker.setAttribute('visibility', 'hidden'); });
}

function sparkline(pts, color) {
  const w = 200, h = 34;
  const s = svg('svg', { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  if (pts.length < 2) return s;
  const vs = pts.map(p => p[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * (w - 4) + 2).toFixed(1)},${(h - 3 - ((p[1] - lo) / span) * (h - 6)).toFixed(1)}`).join('');
  s.append(svg('path', { d, fill: 'none', stroke: color, 'stroke-width': 1.75, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  return s;
}

function rolling(pts, keys, n = 7) {
  const map = new Map(pts);
  const out = [];
  keys.forEach((k, i) => {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - n + 1); j <= i; j++) { const v = map.get(keys[j]); if (v != null) { s += v; c++; } }
    if (c >= Math.min(3, i + 1)) out.push([k, s / c]);
  });
  return out;
}

// ---------- rendering ----------
const metricByKey = () => Object.fromEntries(meta.metrics.map(m => [m.key, m]));

function renderFocus() {
  const M = metricByKey();
  if (!M[focus] || M[focus].category === 'body') {
    focus = M.steps ? 'steps' : (meta.metrics.find(m => m.category !== 'body') || meta.metrics[0]).key;
  }
  const m = M[focus];
  const b = bounds();
  const unit = bucketUnit(b.days);
  const cat = meta.categories.find(c => c.key === m.category);
  const color = catColor(m.category);
  const pts = series[m.key] || [];
  const cur = stat(m, pts), before = stat(m, prev[m.key]);
  const dl = delta(m, cur, before);

  $('#focus-cat').textContent = cat?.label || '';
  $('#focus-title').innerHTML = `${esc(m.label)}${infoIcon(m.key, m.label)}`;
  $('#focus-value').textContent = fmtNum(cur, m.decimals);
  $('#focus-unit').textContent = m.unit;
  $('#focus-delta').innerHTML = `${m.agg === 'last' ? 'latest' : m.agg === 'sum' ? 'daily average' : 'average'}${dl ? ` · ${dl.html} vs previous ${range === 'all' ? '' : b.days + ' days'}` : ''}`;

  let layers, keys, legend = [];
  if (m.key === 'sleep_total' && (series.sleep_deep?.length || series.sleep_rem?.length)) {
    const stages = [
      { key: 'sleep_deep', label: 'Deep', color: 'var(--sleep-deep)' },
      { key: 'sleep_core', label: 'Core', color: 'var(--sleep-core)' },
      { key: 'sleep_rem', label: 'REM', color: 'var(--sleep-rem)' },
    ].map(s => ({ ...s, kind: 'bar', stack: true, pts: bucket(series[s.key] || [], unit) }));
    // Sleep without stage data (older nights / other apps)
    const staged = new Map();
    for (const s of stages) for (const [k, v] of s.pts) staged.set(k, (staged.get(k) || 0) + v);
    const other = bucket(pts, unit).map(([k, v]) => [k, v - (staged.get(k) || 0)]).filter(([, v]) => v > 0.05);
    if (other.length) stages.push({ key: 'other', label: 'Unstaged', color: 'var(--text-3)', kind: 'bar', stack: true, pts: other });
    keys = xKeys(unit, b.from, b.to, ...stages.map(s => s.pts));
    layers = stages;
    legend = stages.map(s => [s.label, s.color]);
  } else if (m.agg === 'sum') {
    const bp = bucket(pts, unit);
    keys = xKeys(unit, b.from, b.to, bp);
    layers = [{ key: m.key, label: unit === 'day' ? m.label : 'Daily avg', color, kind: 'bar', pts: bp }];
    if (unit === 'day' && b.days > 14) {
      layers.push({ key: 'avg', label: '7-day avg', color: 'var(--text-2)', kind: 'line', thin: true, pts: rolling(pts, keys) });
      legend = [[m.label, color], ['7-day average', 'var(--text-2)']];
    }
  } else {
    const bp = bucket(pts, unit);
    keys = xKeys(unit, b.from, b.to, bp);
    layers = [{ key: m.key, label: m.label, color, kind: 'line', bridge: true, dots: bp.length <= 45, pts: bp }];
  }
  const refLine = m.key === 'calories_in' && meta.calorieBudget
    ? { value: meta.calorieBudget, label: `Budget ${fmtNum(meta.calorieBudget, 0)} kcal`, color: 'var(--text-2)' }
    : null;
  if (refLine) legend.push([`Budget (${fmtNum(meta.calorieBudget, 0)} kcal)`, 'var(--text-2)']);
  $('#focus-legend').innerHTML = legend.map(([l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join('');
  drawChart($('#focus-chart'), { layers, keys, unit, m, zeroBased: m.agg === 'sum', refLine });
  if (!pts.length) {
    $('#focus-chart').innerHTML = `<div class="chart-empty">No ${esc(m.label.toLowerCase())} data in this period.${range !== 'all' ? ' Try a longer range above.' : ''}</div>`;
  }
}

function renderCards() {
  const wrap = $('#sections');
  wrap.innerHTML = '';
  for (const cat of meta.categories) {
    if (cat.key === 'body') continue; // lives in the Profile section
    const ms = meta.metrics.filter(m => m.category === cat.key);
    if (!ms.length) continue;
    const sec = el('section', { className: 'section', id: `sec-${cat.key}` });
    sec.dataset.pages = cat.key;
    sec.append(el('h2', { className: 'section-title' }, `<span class="dot" style="background:${catColor(cat.key)}"></span>${cat.label}`));
    const grid = el('div', { className: 'grid' });
    for (const m of ms) {
      const card = metricCard(m, () => {
        setFocus(m.key);
        renderFocus();
        document.querySelectorAll('.metric.active').forEach(c => c.classList.remove('active'));
        card.classList.add('active');
        $('#focus').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      card.classList.toggle('active', m.key === focus);
      grid.append(card);
    }
    sec.append(grid);
    wrap.append(sec);
  }
  applyVisibility();
}

function setFocus(key) {
  focus = key;
  store.set('focus', key);
  const cat = metricByKey()[key]?.category;
  if (cat) store.set(`focus:${cat}`, key);
}

// A metric card (used on health pages and the overview)
function metricCard(m, onClick) {
  const b = bounds();
  const unit = bucketUnit(b.days);
  const pts = series[m.key] || [];
  const cur = stat(m, pts);
  const dl = delta(m, cur, stat(m, prev[m.key]));
  const card = el('button', { className: 'metric', type: 'button' });
  card.innerHTML = `
    <span class="label">${m.label}${infoIcon(m.key, m.label)}</span>
    <span class="value">${fmtNum(cur, m.decimals)}<span class="unit">${m.unit}</span></span>
    <span class="meta"><span>${m.agg === 'last' ? 'latest' : m.agg === 'sum' ? 'avg / day' : 'average'}</span>${dl ? dl.html : ''}</span>`;
  card.append(sparkline(bucket(pts, unit === 'day' && b.days > 60 ? 'week' : unit), catColor(m.category)));
  card.addEventListener('click', onClick);
  return card;
}

// Per-metric table for a health page: average, extremes and change for the selected period
function renderCategorySummary() {
  const M = meta.metrics.filter(m => m.category === page);
  const b = bounds();
  $('#cat-summary-sub').textContent = range === 'all' ? 'all time' : `${b.days} days vs the ${b.days} before`;
  const head = `<thead><tr><th>Metric</th><th>Average</th><th>Lowest</th><th>Highest</th>${range === 'all' ? '' : '<th>Previous</th><th>Change</th>'}<th>Days with data</th></tr></thead>`;
  const rows = M.map(m => {
    const pts = series[m.key] || [];
    if (!pts.length) return `<tr data-k="${m.key}"><td>${m.label}${infoIcon(m.key, m.label)}</td><td colspan="${range === 'all' ? 4 : 6}" class="muted">No data in this period</td></tr>`;
    const avg = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const lo = pts.reduce((a, p) => (p[1] < a[1] ? p : a)), hi = pts.reduce((a, p) => (p[1] > a[1] ? p : a));
    const pv = prev[m.key]?.length ? prev[m.key].reduce((a, p) => a + p[1], 0) / prev[m.key].length : null;
    const d = delta({ ...m, agg: m.agg === 'sum' ? 'sum' : 'avg' }, avg, pv);
    const u = m.unit ? ` ${m.unit}` : '';
    const cellAt = p => `${fmtNum(p[1], m.decimals)}${u}<span class="sub">${fmtDay(p[0], { month: 'short', day: 'numeric' })}</span>`;
    return `<tr data-k="${m.key}"><td>${m.label}${infoIcon(m.key, m.label)}</td><td><b>${fmtNum(avg, m.decimals)}</b>${u}</td><td>${cellAt(lo)}</td><td>${cellAt(hi)}</td>
      ${range === 'all' ? '' : `<td>${pv == null ? '—' : fmtNum(pv, m.decimals) + u}</td><td>${d ? d.html : '—'}</td>`}<td>${pts.length} / ${b.days}</td></tr>`;
  }).join('');
  const t = $('#cat-table');
  t.innerHTML = `${head}<tbody>${rows}</tbody>`;
  t.querySelectorAll('tbody tr').forEach(tr => tr.addEventListener('click', () => {
    setFocus(tr.dataset.k);
    renderFocus();
    renderCards();
    $('#focus').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
}

// Nutrition page: calorie budget + micronutrient breakdown
function renderNutrition() {
  const budget = meta.calorieBudget;
  const calPts = series.calories_in || [];
  const avgCal = calPts.length ? calPts.reduce((a, p) => a + p[1], 0) / calPts.length : null;

  // Estimate average total daily burn (resting + active) as context for setting a budget
  const basal = series.basal_energy || [], active = series.active_energy || [];
  const avgBurn = basal.length && active.length
    ? (basal.reduce((a, p) => a + p[1], 0) / basal.length) + (active.reduce((a, p) => a + p[1], 0) / active.length)
    : null;

  $('#btn-budget-edit').textContent = budget ? 'Edit budget' : 'Set budget';
  $('#btn-budget-clear').hidden = !budget;
  $('#budget-sub').textContent = avgBurn ? `Est. daily burn ~${fmtNum(avgBurn, 0)} kcal` : 'Daily calorie target';

  const body = $('#budget-body');
  if (!budget) {
    body.innerHTML = `<p class="muted small" style="margin:6px 0 0">No calorie budget set. Set a daily target to track your intake against it and display a budget line on the Calories eaten chart.</p>`;
  } else if (avgCal == null) {
    body.innerHTML = `<div class="budget-summary">
      <div class="budget-main"><b>${fmtNum(budget, 0)}</b> <span class="muted">kcal / day target</span></div>
      <span class="muted small">No calories logged in this period</span>
    </div>`;
  } else {
    const diff = avgCal - budget;
    const pct = Math.round((avgCal / budget) * 100);
    const within = calPts.filter(([, v]) => v <= budget).length;
    const over = diff > 0;
    const statusCls = Math.abs(diff) <= budget * 0.05 ? 'good' : over ? 'bad' : 'good';
    const statusTxt = Math.abs(diff) < 1 ? 'Right on budget' : `${fmtNum(Math.abs(diff), 0)} kcal ${over ? 'over' : 'under'} budget`;
    body.innerHTML = `
      <div class="budget-summary">
        <div class="budget-main">
          <span class="budget-cur">${fmtNum(avgCal, 0)}</span>
          <span class="muted">/ ${fmtNum(budget, 0)} kcal avg</span>
          <span class="budget-pill ${statusCls}">${statusTxt}</span>
        </div>
        <span class="muted small">${within} / ${calPts.length} logged day${calPts.length === 1 ? '' : 's'} within budget</span>
      </div>
      <div class="budget-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
        <i class="${statusCls}" style="width:${Math.min(100, pct)}%"></i>
      </div>`;
  }

  // Micronutrient breakdown
  const micros = meta.micronutrients || [];
  const presentKeys = new Set(meta.metrics.map(m => m.key));
  const withData = micros.filter(n => (series[n.key] || []).length > 0);
  $('#micros-empty-note').hidden = withData.length > 0;
  $('#micros-sub').textContent = withData.length
    ? `${withData.length} of ${micros.length} tracked in this period · vs standard Daily Value`
    : 'daily average vs standard Daily Value';

  const groups = [
    ['Vitamins', micros.filter(n => n.micro === 'vitamin')],
    ['Minerals', micros.filter(n => n.micro === 'mineral')],
  ];
  const grid = $('#micros-grid');
  grid.innerHTML = groups.map(([title, list]) => {
    const rows = list.map(n => {
      const pts = series[n.key] || [];
      const avg = pts.length ? pts.reduce((a, p) => a + p[1], 0) / pts.length : null;
      const pct = avg != null && n.dv ? Math.round((avg / n.dv) * 100) : null;
      const barCls = pct == null ? '' : n.better === 'down' ? (pct > 100 ? 'bad' : 'good') : (pct >= 80 ? 'good' : 'warn');
      const clickable = presentKeys.has(n.key) && pts.length > 0;
      const valTxt = avg != null
        ? `<b>${fmtNum(avg, n.decimals)}</b> <span class="muted">/ ${fmtNum(n.dv, n.decimals)} ${n.unit}</span>`
        : `<span class="muted">— / ${fmtNum(n.dv, n.decimals)} ${n.unit}</span>`;
      const pctTxt = pct != null ? `<span class="micro-pct ${barCls}">${pct}%</span>` : `<span class="micro-pct muted">—</span>`;
      return `<div class="micro-row${clickable ? ' clickable' : ''}"${clickable ? ` data-k="${n.key}" tabindex="0" role="button"` : ''}>
        <div class="micro-top">
          <span class="micro-name">${esc(n.label)}${infoIcon(n.key, n.label)}</span>
          <span class="micro-val">${valTxt}${pctTxt}</span>
        </div>
        <div class="micro-bar"><i class="${barCls}" style="width:${pct != null ? Math.min(100, pct) : 0}%"></i></div>
      </div>`;
    }).join('');
    return `<div class="micro-group"><h4>${title}</h4>${rows}</div>`;
  }).join('');

  grid.querySelectorAll('.micro-row.clickable').forEach(row => {
    const open = () => {
      setFocus(row.dataset.k);
      renderFocus();
      renderCards();
      $('#focus').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

$('#btn-budget-edit').addEventListener('click', () => {
  const form = $('#budget-form');
  form.hidden = false;
  $('#budget-input').value = meta.calorieBudget ?? '';
  $('#budget-input').focus();
  $('#budget-input').select();
});
$('#btn-budget-cancel').addEventListener('click', () => { $('#budget-form').hidden = true; });
$('#btn-budget-clear').addEventListener('click', async () => {
  try {
    const r = await api('/api/nutrition/budget', { method: 'DELETE' });
    meta.calorieBudget = r.calorieBudget;
    $('#budget-form').hidden = true;
    renderNutrition();
    if (focus === 'calories_in') renderFocus();
    toast('Calorie budget removed');
  } catch (e) { toast(e.message); }
});
$('#budget-form').addEventListener('submit', async e => {
  e.preventDefault();
  const val = Number($('#budget-input').value);
  if (!(val >= 100 && val <= 20000)) return toast('Enter a budget between 100 and 20,000 kcal');
  try {
    const r = await api('/api/nutrition/budget', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ budget: val }) });
    meta.calorieBudget = r.calorieBudget;
    $('#budget-form').hidden = true;
    renderNutrition();
    if (focus === 'calories_in') renderFocus();
    toast(`Calorie budget set to ${fmtNum(r.calorieBudget, 0)} kcal/day`);
  } catch (err) { toast(err.message); }
});

// Nights the automatic sleep check left out, with a way to put each back
const IGNORE_REASON = {
  'auto:short': v => `Only ${fmtNum(v, 1)} h of staged sleep, likely the watch came off`,
  'auto:long': v => `${fmtNum(v, 1)} h is longer than a night's sleep`,
  'auto:low': v => `${fmtNum(v, 1)} h, far below your usual sleep around then`,
  'auto:high': v => `${fmtNum(v, 1)} h, far above your usual sleep around then`,
};
async function renderIgnoredNights() {
  const nights = await api('/api/sleep/ignored');
  $('#sleep-ignored-card').hidden = !nights.length;
  $('#sleep-ignored-sub').textContent = nights.length ? `${nights.length} night${nights.length === 1 ? '' : 's'}` : '';
  const ul = $('#sleep-ignored');
  ul.innerHTML = '';
  for (const n of nights) {
    const why = IGNORE_REASON[n.reason]?.(n.total ?? 0) ?? 'Hidden by you';
    const li = el('li', {}, `<div><div class="title">${fmtDay(n.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</div><div class="subtle"></div></div><div class="right"><button class="link-btn" type="button">Include</button></div>`);
    li.querySelector('.subtle').textContent = why;
    li.querySelector('button').addEventListener('click', async () => {
      await api(`/api/sleep/include/${n.date}`, { method: 'POST' });
      toast('Night included');
      await loadRange();
    });
    ul.append(li);
  }
}

// ---------- ⓘ metric explanations ----------
// infoIcon(key) renders a small "i"; hovering (or focusing) it shows what the metric is and how to read it.
const infoIcon = (key, label = '') => (meta?.info?.[key] ? `<span class="info" data-info="${key}" data-label="${esc(label)}" role="img" aria-label="About ${esc(label || key)}">i</span>` : '');

document.addEventListener('mouseover', e => {
  const i = e.target.closest?.('.info');
  if (!i) return;
  const [what, read] = meta.info[i.dataset.info] || [];
  const r = i.getBoundingClientRect();
  tooltip.classList.add('wide');
  showTip(r.left + r.width / 2, r.top, `${i.dataset.label ? `<div class="tt-date">${i.dataset.label}</div>` : ''}<div>${esc(what)}</div>${read ? `<div class="info-read">${esc(read)}</div>` : ''}`);
});
document.addEventListener('mouseout', e => {
  if (!e.target.closest?.('.info')) return;
  hideTip();
  tooltip.classList.remove('wide');
});
// The icon sits inside clickable cards and labels; hovering it shouldn't also open or toggle them
document.addEventListener('click', e => { if (e.target.closest?.('.info')) { e.preventDefault(); e.stopPropagation(); } }, true);

// ---------- readiness ----------
const levelColor = score => (score >= 80 ? 'var(--good)' : score >= 60 ? 'var(--c-strength)' : score >= 45 ? 'var(--c-nutrition)' : 'var(--bad)');

async function renderReadiness() {
  const today = new Date().toLocaleDateString('sv');
  const days = await api(`/api/readiness?from=${addDays(today, -45)}`);
  const card = $('#readiness-card');
  const r = days[days.length - 1];
  const hasLastNightSleep = r && r.date === today && Boolean(r.parts?.sleep);
  card.hidden = !hasLastNightSleep;
  if (!hasLastNightSleep) return;
  const color = levelColor(r.score);
  card.style.setProperty('--rd', color);

  const C = 2 * Math.PI * 46;
  $('#rd-ring').innerHTML = `
    <svg viewBox="0 0 112 112" aria-hidden="true">
      <circle cx="56" cy="56" r="46" fill="none" stroke="var(--surface-2)" stroke-width="10"/>
      <circle cx="56" cy="56" r="46" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${(C * r.score) / 100} ${C}"/>
    </svg>
    <div class="num"><div><b>${r.score}</b><span>of 100</span></div></div>`;
  const age = daysAgo(r.date);
  $('#rd-when').innerHTML = (age <= 0 ? 'Readiness today' : `Readiness · ${fmtDay(r.date, { weekday: 'short', month: 'short', day: 'numeric' })}${age > 1 ? ` (${age} days ago, import newer data to update)` : ''}`) + infoIcon('readiness', 'Readiness');
  $('#rd-level').textContent = r.level;
  $('#rd-advice').textContent = r.advice;
  $('#rd-yesterday').textContent = r.yesterday ? `Day before: ${r.yesterday.what} · ${r.yesterday.minutes} min` : 'Day before: rest day';

  const PART_ORDER = [['hrv', 'HRV', 0, 'hrv'], ['rhr', 'Resting HR', 0, 'resting_hr'], ['sleep', 'Sleep', 1, 'sleep_total']];
  $('#rd-parts').innerHTML = PART_ORDER.map(([k, label, dec, metric]) => {
    const p = r.parts[k];
    if (!p) return `<div class="rd-part"><div class="top"><span>${label}${infoIcon(metric, label)}</span><span class="muted">no data</span></div><div class="sub">Not counted today</div></div>`;
    const diff = p.value - p.baseline;
    const sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
    const f = Math.max(-1, Math.min(1, p.z / 2.5));
    const bar = `left:${f < 0 ? 50 + f * 50 : 50}%;width:${Math.abs(f) * 50}%;background:${p.z >= 0 ? 'var(--good)' : 'var(--bad)'}`;
    return `<div class="rd-part">
      <div class="top"><span>${label}${infoIcon(metric, label)}</span><b>${fmtNum(p.value, dec)} ${p.unit}</b></div>
      <div class="track"><i style="${bar}"></i></div>
      <div class="sub">usual ${fmtNum(p.baseline, dec)} ${p.unit} · ${sign}${fmtNum(Math.abs(diff), dec || 1)} ${p.unit} · ${p.z >= 0.3 ? 'helping' : p.z <= -0.3 ? 'holding you back' : 'normal'}</div>
    </div>`;
  }).join('');

  // Last 30 scored days as small bars, coloured by level
  const recent = days.slice(-30);
  const box = $('#rd-bars');
  box.innerHTML = '';
  const W = box.clientWidth, H = box.clientHeight;
  if (W < 100) return;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Readiness over the last 30 scored days' });
  const bw = W / 30;
  recent.forEach((d, i) => {
    const h = Math.max(3, (d.score / 100) * (H - 4));
    const x = i * bw + 1.5, y = H - h;
    const bar = svg('path', { d: roundedBar(x, y, Math.max(2, bw - 3), h, 3), fill: levelColor(d.score), opacity: d === r ? 1 : 0.7 });
    const hit = svg('rect', { x: i * bw, y: 0, width: bw, height: H, fill: 'transparent' });
    hit.addEventListener('mouseenter', () => {
      const rr = root.getBoundingClientRect();
      showTip(rr.left + (x + bw / 2) * (rr.width / W), rr.top + y * (rr.height / H), `<div class="tt-date">${fmtDay(d.date, { weekday: 'short', month: 'short', day: 'numeric' })}</div><b>${d.score}</b> · ${d.level}`);
    });
    hit.addEventListener('mouseleave', hideTip);
    root.append(bar, hit);
  });
  box.append(root);
}

// ---------- insights ----------
let insightsCache = null;
const loadInsights = async (fresh = false) => (insightsCache = !fresh && insightsCache ? insightsCache : await api('/api/insights'));

function insightCard(i) {
  const CONF = { solid: 'Solid', moderate: 'Moderate', early: 'Early signal' };
  const n = i.groups && i.n.every(x => x != null) ? `${i.n[0]} ${i.groups[0]} vs ${i.n[1]} ${i.groups[1]}` : '';
  const c = el('article', { className: `insight${i.good === true ? ' good' : i.good === false ? ' bad' : ''}` }, `
    <div class="top"><span class="eyebrow" style="margin:0">${esc(i.category)}</span><span class="conf ${i.confidence}" title="How much data backs this">${CONF[i.confidence]}</span></div>
    <h4>${esc(i.title)}</h4>
    <p>${esc(i.text)}</p>
    ${n ? `<div class="foot">Based on ${esc(n)}</div>` : ''}`);
  return c;
}

async function renderHomeInsights() {
  const list = await loadInsights();
  $('#home-insights-card').hidden = !list.length;
  const box = $('#home-insights');
  box.innerHTML = '';
  for (const i of list.slice(0, 3)) box.append(insightCard(i));
}

async function renderInsights() {
  const list = await loadInsights(true);
  const box = $('#insight-list');
  box.innerHTML = '';
  if (!list.length) box.innerHTML = '<div class="empty-note">Not enough data for any patterns yet. They appear as more nights, workouts and readings come in.</div>';
  for (const i of list) box.append(insightCard(i));
}

// ---------- consistency calendar ----------
let allWorkouts = null, consYear = null;
const consTarget = () => Number(store.get('consTarget', '3'));

async function renderConsistency() {
  allWorkouts ||= await api('/api/workouts');
  const byDate = new Map();
  for (const w of allWorkouts) (byDate.get(w.date) || byDate.set(w.date, []).get(w.date)).push(w);
  const today = new Date().toLocaleDateString('sv');
  const years = [...new Set(allWorkouts.map(w => +w.date.slice(0, 4)))].sort();
  if (!years.length) { $('#consistency-card').hidden = true; return; }
  consYear ??= Math.max(...years);
  const target = consTarget();
  $('#cons-target').value = String(target);
  $('#cons-year').textContent = consYear;
  $('#cons-prev').disabled = consYear <= years[0];
  $('#cons-next').disabled = consYear >= Number(today.slice(0, 4));

  // Weekly counts over all history, for streaks
  const weekCount = new Map();
  for (const w of allWorkouts) { const k = weekStart(w.date); weekCount.set(k, (weekCount.get(k) || 0) + 1); }
  const thisWeek = weekStart(today);
  let current = 0;
  for (let wk = thisWeek; ; wk = addDays(wk, -7)) {
    const met = (weekCount.get(wk) || 0) >= target;
    if (met) current++;
    else if (wk !== thisWeek) break; // the running week can still be completed
    if (wk < weekStart(allWorkouts[allWorkouts.length - 1]?.date || today)) break;
  }
  let longest = 0, run = 0;
  const firstWeek = weekStart([...weekCount.keys()].sort()[0]);
  for (let wk = firstWeek; wk <= thisWeek; wk = addDays(wk, 7)) {
    if ((weekCount.get(wk) || 0) >= target) { run++; longest = Math.max(longest, run); } else if (wk !== thisWeek) run = 0;
  }

  const yFrom = `${consYear}-01-01`, yTo = `${consYear}-12-31`;
  const yearWs = allWorkouts.filter(w => w.date >= yFrom && w.date <= yTo);
  const activeDays = new Set(yearWs.map(w => w.date)).size;
  const end = today < yTo ? today : yTo;
  const weeks = [];
  for (let wk = weekStart(yFrom); wk <= end; wk = addDays(wk, 7)) weeks.push(wk);
  const metWeeks = weeks.filter(wk => (weekCount.get(wk) || 0) >= target).length;
  const elapsed = Math.max(1, weeks.length - (weeks.at(-1) === thisWeek && (weekCount.get(thisWeek) || 0) < target ? 1 : 0));
  const tile = (k, v, sub = '') => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
  $('#cons-stats').innerHTML = [
    tile('Current streak', `${current}<small>wk</small>`, `weeks with ${target}+ workouts`),
    tile('Longest streak', `${longest}<small>wk</small>`, 'all time'),
    tile(`Goal weeks ${consYear}`, `${metWeeks}<small>/ ${elapsed}</small>`),
    tile(`Active days ${consYear}`, activeDays),
    tile('Per week', fmtNum(yearWs.length / Math.max(1, weeks.length), 1), `${yearWs.length} workouts`),
  ].join('');

  // Heatmap: one column per week (Monday first), one square per day, shade = training minutes
  const allWeeks = [];
  for (let wk = weekStart(yFrom); wk <= yTo; wk = addDays(wk, 7)) allWeeks.push(wk);
  // Squares grow to fill the card (10–18 px), and scroll sideways on narrow screens
  const gap = 3, left = 28, top = 18;
  const avail = $('#cons-heatmap').parentElement.clientWidth || 700;
  const cell = Math.max(10, Math.min(18, Math.floor((avail - left) / allWeeks.length) - gap));
  const Wfull = left + allWeeks.length * (cell + gap);
  const H = top + 7 * (cell + gap);
  const root = svg('svg', { width: Wfull, height: H, viewBox: `0 0 ${Wfull} ${H}`, role: 'img', 'aria-label': `Training days in ${consYear}` });
  ['Mon', '', 'Wed', '', 'Fri', '', ''].forEach((t, i) => {
    if (!t) return;
    const tx = svg('text', { class: 'hm-lbl', x: 0, y: top + i * (cell + gap) + cell - 2 });
    tx.textContent = t;
    root.append(tx);
  });
  const shade = min => (min <= 0 ? 0 : min < 30 ? 1 : min < 60 ? 2 : min < 90 ? 3 : 4);
  let lastMonth = -1;
  allWeeks.forEach((wk, c) => {
    for (let r = 0; r < 7; r++) {
      const d = addDays(wk, r);
      if (d < yFrom || d > yTo) continue;
      const m = +d.slice(5, 7);
      if (r === 0 || d.endsWith('-01')) {
        if (m !== lastMonth && (d.slice(8) <= '07' || c === 0)) {
          lastMonth = m;
          const tx = svg('text', { class: 'hm-lbl', x: left + c * (cell + gap), y: 11 });
          tx.textContent = new Date(d + 'T12:00:00').toLocaleDateString(undefined, { month: 'short' });
          root.append(tx);
        }
      }
      const ws = byDate.get(d) || [];
      const min = ws.reduce((a, w) => a + (w.duration_min || 0), 0);
      const lvl = shade(min);
      const future = d > today;
      const rect = svg('rect', {
        class: 'day' + (ws.length ? ' has' : ''), x: left + c * (cell + gap), y: top + r * (cell + gap), width: cell, height: cell, rx: 3,
        fill: lvl ? 'var(--c-strength)' : 'var(--surface-2)', 'fill-opacity': lvl ? [0, 0.3, 0.55, 0.8, 1][lvl] : future ? 0.4 : 1,
      });
      rect.addEventListener('mouseenter', () => {
        const rr = rect.getBoundingClientRect();
        const list = ws.map(w => `<div class="tt-row"><span>${esc(w.title || w.type)}</span><b>${Math.round(w.duration_min || 0)} min</b></div>`).join('');
        showTip(rr.left + rr.width / 2, rr.top, `<div class="tt-date">${fmtDay(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</div>${list || (future ? 'Upcoming' : 'Rest day')}`);
      });
      rect.addEventListener('mouseleave', hideTip);
      if (ws.length) rect.addEventListener('click', () => { hideTip(); openWorkout(ws[0].id); });
      root.append(rect);
    }
  });
  const hm = $('#cons-heatmap');
  hm.innerHTML = '';
  hm.append(root);
  const sq = o => `<i class="sq" style="background:${o ? 'var(--c-strength)' : 'var(--surface-2)'};opacity:${o || 1}"></i>`;
  $('#cons-legend').innerHTML = `<span>Rest</span><span class="scale">${sq(0)}${sq(0.3)}${sq(0.55)}${sq(0.8)}${sq(1)}</span><span>90+ min</span><span class="muted" style="margin-left:auto">Click a day to open its workout</span>`;
}
$('#cons-target').addEventListener('change', e => { store.set('consTarget', e.target.value); renderConsistency(); });
$('#cons-prev').addEventListener('click', () => { consYear--; renderConsistency(); });
$('#cons-next').addEventListener('click', () => { consYear++; renderConsistency(); });

// ---------- overview ----------
function renderHome() {
  const M = metricByKey();
  const grid = $('#home-cards');
  grid.innerHTML = '';
  for (const k of highlights().filter(k => M[k] && series[k]?.length).slice(0, 8)) {
    grid.append(metricCard(M[k], () => { setFocus(k); navigate(PAGES[M[k].category].path); }));
  }

  // This month, from the monthly report
  const hm = $('#home-month');
  if (latestReport) {
    const t = latestReport.totals, p = latestReport.prevTotals;
    const tile = (k, v, pv, unit = '', dec = 0, show = fmtNum(v, dec)) => {
      const d = delta({ agg: 'sum', better: 'up', unit, decimals: dec }, v, pv);
      return `<div class="stat"><div class="k">${k}</div><div class="v">${show}${unit ? `<small>${unit}</small>` : ''}</div><div class="d">${d && pv ? d.html : '<span class="muted">—</span>'}</div></div>`;
    };
    hm.innerHTML = `<div class="muted small" style="grid-column:1/-1;margin-bottom:-2px">${monthName(latestReport.month)} vs ${monthName(latestReport.prevMonth, 'short')}</div>` + [
      tile('Workouts', t.workouts, p.workouts),
      tile('Hours', t.hours, p.hours, 'h', 1),
      tile('New records', t.prs, p.prs),
    ].join('');
  } else {
    const n = workouts.length;
    hm.innerHTML = `<div class="stat"><div class="k">Workouts</div><div class="v">${n}</div></div>`;
  }

  // Body
  const hb = $('#home-body');
  hb.innerHTML = '';
  if (profile) {
    for (const k of ['weight', 'body_fat', 'lean_mass'].filter(k => profile.series[k]?.length)) {
      const m = profile.P[k], pts = profile.series[k];
      const [date, v] = pts[pts.length - 1];
      const tile = el('a', { className: 'measure', href: '/profile' }, `<span class="label">${m.label}${infoIcon(k, m.label)}</span><span class="value">${fmtNum(v, m.decimals)}<span class="unit">${m.unit}</span></span><span class="meta"><span>${agoText(date)}</span></span>`);
      tile.dataset.link = '';
      tile.style.textDecoration = 'none';
      hb.append(tile);
    }
    if (!hb.children.length) hb.innerHTML = '<div class="muted small">No body measurements yet.</div>';
  }

  // Recent workouts
  const hw = $('#home-workouts');
  hw.innerHTML = workouts.length ? '' : '<li class="muted">No workouts in this period.</li>';
  for (const w of workouts.slice(0, 5)) hw.append(workoutItem(w));

  // Recent records
  const hp = $('#home-prs');
  $('#home-prs-card').hidden = !meta.lastHevy;
  if (strength) {
    hp.innerHTML = strength.prs.length ? '' : '<li class="muted">No new records in this period.</li>';
    for (const pr of strength.prs.slice(0, 5)) hp.append(prItem(pr));
  }
}

// Minimal line icons (24×24, stroked) for each kind of workout, with the colour of its family
const WORKOUT_KINDS = {
  push: ['Push', 'var(--c-activity)', '<path d="M5 4.5h14"/><path d="M12 20V8.5"/><path d="m7.5 12.5 4.5-4.5 4.5 4.5"/>'],
  pull: ['Pull', 'var(--c-strength)', '<path d="M5 4.5h14"/><path d="M12 8.5V20"/><path d="m7.5 15.5 4.5 4.5 4.5-4.5"/>'],
  legs: ['Legs', 'var(--c-body)', '<circle cx="12" cy="3.8" r="1.7"/><path d="M4.5 7.5h15"/><path d="M12 7.5v5l-3.8 2.3 1.6 5.4M12 12.5l3.8 2.3-1.6 5.4"/>'],
  core: ['Core', 'var(--c-nutrition)', '<circle cx="5" cy="8.6" r="1.7"/><path d="m7 10.3 12.5 3.2M7.4 10.6 6.8 16H9.5M19.5 13.5v2.7"/><path d="M3 18.5h18"/>'],
  arms: ['Arms', 'var(--c-mind)', '<path d="M4 19.5c0-5 1.8-8.6 5.8-9.6L11.3 5h4.2l-1.1 3.7c3.9.5 5.9 3.2 5.9 6.2 0 2.8-2.3 4.6-5.6 4.6H4Z"/><path d="M8.6 14.6c1.7-1.8 4.6-2 6.8-.3"/>'],
  upper: ['Upper body', 'var(--c-sleep)', '<path d="M8.5 4.5 4 8l2.2 3.2 2.3-1.4V20h7v-10.2l2.3 1.4L20 8l-4.5-3.5h-7Z"/><path d="M10 4.5a2 2 0 0 0 4 0"/>'],
  full: ['Full body', 'var(--c-sleep)', '<circle cx="12" cy="4.5" r="1.9"/><path d="M12 8v6.5M6 10.5h12M12 14.5 8.5 20.5M12 14.5l3.5 6"/>'],
  walk: ['Walk', 'var(--c-heart)', '<circle cx="13" cy="4.3" r="1.8"/><path d="m12.2 8-2.4 4.6 3 2.4v5.5M9.8 12.6 7.6 20.5M12.2 8l3 3.5h3M12.2 8 8.7 10l-1.4 2.8"/>'],
  run: ['Run', 'var(--c-heart)', '<circle cx="15" cy="4.3" r="1.8"/><path d="m13.5 8.2-3.2 4 3.6 2.6-1.4 5.7M10.3 12.2l-3.8 2M13.5 8.2l2.8 2.8 3.2-.8M13.5 8.2 9.2 8.7 7.4 11"/>'],
  cycle: ['Cycle', 'var(--c-heart)', '<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="m6 16 4-7h5.5L18 16M10 9l2.5 7H6M14 5.5h2.2"/>'],
  swim: ['Swim', 'var(--c-heart)', '<path d="M3 15.5c1.5 1.2 3 1.2 4.5 0s3-1.2 4.5 0 3 1.2 4.5 0 3-1.2 4.5 0M3 19.5c1.5 1.2 3 1.2 4.5 0s3-1.2 4.5 0 3 1.2 4.5 0 3-1.2 4.5 0"/><circle cx="16" cy="6" r="1.8"/><path d="m6 11.5 4.5-3.2 3.5 3"/>'],
  cardio: ['Cardio', 'var(--c-heart)', '<path d="M3 12h4l2-5 4 10 2-5h6"/>'],
  mobility: ['Mobility', 'var(--c-mind)', '<circle cx="12" cy="4.5" r="1.8"/><path d="M12 8v5.5M6.5 10.5 12 13l5.5-2.5"/><path d="M4.5 18.5c2.2-2.6 4.7-3.8 7.5-3.8s5.3 1.2 7.5 3.8M4.5 18.5h15"/>'],
  strength: ['Strength', 'var(--text-2)', '<path d="M6.5 7v10M17.5 7v10M4 9.5v5M20 9.5v5M6.5 12h11"/>'],
  other: ['Workout', 'var(--text-2)', '<circle cx="12" cy="13" r="7"/><path d="M12 13V9.5M10 3h4"/>'],
};
const workoutIcon = kind => {
  const [label, color, paths] = WORKOUT_KINDS[kind] || WORKOUT_KINDS.other;
  return `<span class="wk-ico" style="--k:${color}" title="${label}" aria-label="${label}" role="img"><svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg></span>`;
};

function workoutItem(w) {
  const bits = [
    w.duration_min ? `${Math.round(w.duration_min)} min` : null,
    w.distance_km ? `${w.distance_km.toFixed(1)} km` : null,
    w.energy_kcal ? `${Math.round(w.energy_kcal)} kcal` : null,
  ].filter(Boolean).join(' · ');
  const hr = w.avg_hr ? `♥ ${Math.round(w.avg_hr)}${w.max_hr ? ` / ${Math.round(w.max_hr)}` : ''} bpm` : '';
  const li = el('li', { className: 'clickable wk-item', tabIndex: 0 }, `${workoutIcon(w.kind)}<div class="main"><div class="title"></div><div class="subtle"></div></div><div class="right">${bits}<div class="subtle">${hr}</div></div>`);
  li.querySelector('.title').textContent = w.title || w.type;
  if (w.has_sets) li.querySelector('.title').append(el('span', { className: 'badge', textContent: 'SETS' }));
  li.querySelector('.subtle').textContent = `${w.title ? w.type + ' · ' : ''}${fmtDay(w.date, { weekday: 'short', month: 'short', day: 'numeric' })} · ${w.start.slice(11, 16)}`;
  li.addEventListener('click', () => openWorkout(w.id));
  li.addEventListener('keydown', e => e.key === 'Enter' && openWorkout(w.id));
  return li;
}

let workoutType = null; // type filter on the workouts page

function renderWorkoutsPage() {
  const b = bounds();
  const types = new Map();
  for (const w of workouts) types.set(w.type, (types.get(w.type) || 0) + 1);
  if (workoutType && !types.has(workoutType)) workoutType = null;
  const list = workoutType ? workouts.filter(w => w.type === workoutType) : workouts;
  const prevList = workoutType ? prevWorkouts.filter(w => w.type === workoutType) : prevWorkouts;

  const sum = (ws, f) => ws.reduce((a, w) => a + (f(w) || 0), 0);
  const withHr = ws => ws.filter(w => w.avg_hr);
  const avgHr = ws => (withHr(ws).length ? sum(withHr(ws), w => w.avg_hr) / withHr(ws).length : null);
  const tile = (k, v, pv, unit, dec, better = 'up', agg = 'sum') => {
    const d = range === 'all' ? null : delta({ agg, better, unit, decimals: dec }, v, pv);
    return `<div class="stat"><div class="k">${k}</div><div class="v">${fmtNum(v, dec)}${unit ? `<small>${unit}</small>` : ''}</div><div class="d">${d && pv ? `${d.html} <span class="muted">vs prev.</span>` : '<span class="muted">—</span>'}</div></div>`;
  };
  const minutes = sum(list, w => w.duration_min), pMinutes = sum(prevList, w => w.duration_min);
  $('#wo-stats').innerHTML = [
    tile('Sessions', list.length, prevList.length, '', 0),
    tile('Training time', minutes / 60, pMinutes / 60, 'h', 1),
    tile('Avg session', list.length ? minutes / list.length : null, prevList.length ? pMinutes / prevList.length : null, 'min', 0, null, 'avg'),
    tile('Active energy', sum(list, w => w.energy_kcal), sum(prevList, w => w.energy_kcal), 'kcal', 0),
    tile('Avg heart rate', avgHr(list), avgHr(prevList), 'bpm', 0, null, 'avg'),
    tile('Active days', new Set(list.map(w => w.date)).size, new Set(prevList.map(w => w.date)).size, '', 0),
  ].join('');

  // Minutes per day / week / month, split into strength and everything else
  const unit = bucketUnit(b.days);
  const keyOf = unit === 'day' ? d => d : unit === 'week' ? weekStart : d => d.slice(0, 7) + '-01';
  const strengthMin = new Map(), otherMin = new Map();
  for (const w of list) {
    const k = keyOf(w.date), target = /strength|functional/i.test(w.type) ? strengthMin : otherMin;
    target.set(k, (target.get(k) || 0) + (w.duration_min || 0));
  }
  let keys;
  if (unit === 'day') keys = xKeys('day', b.from, b.to);
  else {
    keys = [];
    for (let d = keyOf(b.from); d <= b.to; d = unit === 'week' ? addDays(d, 7) : (() => { const [y, m] = d.split('-').map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; })()) keys.push(d);
  }
  const layers = [
    { key: 'strength', label: 'Strength', color: 'var(--c-strength)', kind: 'bar', stack: true, pts: [...strengthMin] },
    { key: 'other', label: 'Other', color: 'var(--c-activity)', kind: 'bar', stack: true, pts: [...otherMin] },
  ].filter(l => l.pts.length);
  $('#wo-chart-sub').textContent = `minutes per ${unit}`;
  $('#wo-legend').innerHTML = layers.length > 1 ? layers.map(l => `<span><i style="background:${l.color}"></i>${l.label}</span>`).join('') : '';
  drawChart($('#wo-chart'), { layers, keys, unit, m: { label: 'Training time', unit: 'min', decimals: 0, total: true }, zeroBased: true });

  const totalMin = sum(list, w => w.duration_min);
  $('#workout-summary').textContent = list.length ? `${list.length} sessions · ${(totalMin / 60).toFixed(1)} h` : '';
  const chips = $('#workout-mix');
  chips.innerHTML = '';
  const chip = (label, n, value) => {
    const c = el('button', { className: 'chip' + ((workoutType ?? null) === value ? ' on' : ''), type: 'button' }, `${n != null ? `<b>${n}</b> ` : ''}${esc(label)}`);
    c.addEventListener('click', () => { workoutType = value; renderWorkoutsPage(); });
    chips.append(c);
  };
  if (types.size > 1) chip('All', workouts.length, null);
  for (const [t, n] of [...types].sort((a, b) => b[1] - a[1])) chip(t, n, t);

  renderSessionList(list);
  renderExerciseCards();
}

let sessionPool = [];
function renderSessionList(list = sessionPool) {
  sessionPool = list;
  const words = $('#workout-search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? list.filter(w => words.every(t => `${w.title || ''} ${w.type} ${w.source || ''}`.toLowerCase().includes(t))) : list;
  const ul = $('#workout-list');
  ul.innerHTML = found.length ? '' : `<li class="muted">${words.length ? 'No session matches. Try a longer period above.' : 'No workouts in this period.'}</li>`;
  for (const w of found.slice(0, 400)) ul.append(workoutItem(w));
}
$('#workout-search').addEventListener('input', () => renderSessionList());

async function renderTrainingLoad() {
  const b = bounds();
  const { series: points, current } = await api(`/api/load?from=${b.from}&to=${b.to}`);
  $('#load-card').hidden = !current;
  if (!current) return;
  const status = $('#load-status');
  status.textContent = current.label;
  status.className = `load-status ${current.ratio > 1.5 ? 'bad' : current.ratio > 1.3 ? 'warn' : current.ratio < 0.8 ? 'low' : 'good'}`;
  $('#load-note').textContent = `${current.note} Last 7 days: ${fmtNum(current.week)} vs a usual ${fmtNum(current.usual)} (${current.ratio.toFixed(2)}×).`;
  const layers = [
    { key: 'week', label: 'Last 7 days', color: 'var(--c-strength)', kind: 'line', bridge: true, pts: points.map(p => [p[0], p[1]]) },
    { key: 'usual', label: 'Usual week (28 days)', color: 'var(--text-3)', kind: 'line', thin: true, dashed: true, bridge: true, pts: points.map(p => [p[0], p[2]]) },
  ];
  $('#load-legend').innerHTML = layers.map(l => `<span><i style="background:${l.color}"></i>${l.label}</span>`).join('');
  drawChart($('#load-chart'), { layers, keys: points.map(p => p[0]), unit: 'day', m: { label: 'Training load', unit: '', decimals: 0 }, zeroBased: true });
}

// Exercise cards at the bottom of the workouts page, most sets first, for the selected period
let woExShowAll = false;
function renderExerciseCards() {
  const exercises = strength?.exercises || [];
  $('#wo-exercises-card').hidden = !exercises.length;
  if (!exercises.length) return;
  const grid = $('#wo-exercises');
  grid.innerHTML = '';
  for (const e of woExShowAll ? exercises : exercises.slice(0, 12)) {
    const best = e.best == null ? '—'
      : e.kind === 'weight' ? `${fmtKg(e.best)}<span class="unit">kg</span>`
      : e.kind === 'reps' ? `${e.best}<span class="unit">reps</span>`
      : fmtDur(e.best);
    const bestLabel = e.kind === 'weight' ? 'best 1RM' : e.kind === 'reps' ? 'best set' : 'best';
    const card = el('button', { className: 'ex-card', type: 'button' }, `
      <span class="eyebrow">${esc(e.muscle)}</span>
      <span class="name"></span>
      <span class="value">${best}</span>
      <span class="meta"><span>${e.sets} sets · ${e.sessions}×</span><span>${bestLabel}</span></span>`);
    card.querySelector('.name').textContent = e.name;
    card.title = e.name;
    card.append(sparkline(e.spark, 'var(--c-strength)'));
    card.addEventListener('click', () => openExercise(e.name));
    grid.append(card);
  }
  const more = $('#wo-ex-more');
  more.hidden = exercises.length <= 12;
  more.textContent = woExShowAll ? 'Show fewer' : `Show all ${exercises.length}`;
}
$('#wo-ex-more').addEventListener('click', () => { woExShowAll = !woExShowAll; renderExerciseCards(); });

// Close any modal dialog when clicking its backdrop. The press must start outside too,
// so selecting text inside a dialog and releasing outside doesn't close it.
let pressedOutside = false;
const outside = (dlg, e) => {
  const r = dlg.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
};
document.addEventListener('mousedown', e => { pressedOutside = e.target instanceof HTMLDialogElement && outside(e.target, e); });
document.addEventListener('click', e => {
  if (e.target instanceof HTMLDialogElement && pressedOutside && outside(e.target, e)) e.target.close();
  pressedOutside = false;
});

// ---------- workout detail ----------
const SET_TAG = { warmup: 'W', dropset: 'D', failure: 'F' };
const e1rm = (kg, reps) => (kg > 0 && reps > 0 ? (reps === 1 ? kg : kg * (1 + reps / 30)) : null);
const fmtKg = v => (v == null ? '' : fmtNum(v, Number.isInteger(+v.toFixed(1)) ? 0 : 1));
const statBox = (k, v, unit = '') => v == null || v === '' ? '' : `<div class="stat"><div class="k">${k}</div><div class="v">${v}${unit ? `<small>${unit}</small>` : ''}</div></div>`;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let openWorkoutId = null;
async function openWorkout(id) {
  openWorkoutId = id;
  const w = await api(`/api/workouts/${encodeURIComponent(id)}`);
  const dlg = $('#workout-dialog');
  const s = w.strength;
  $('#wd-type').textContent = w.type;
  $('#wd-title').textContent = w.title || s?.title || w.type;
  $('#wd-when').textContent = `${fmtDay(w.date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · ${w.start.slice(11, 16)}${w.end ? `–${w.end.slice(11, 16)}` : ''} · ${w.source || ''}`;

  let volume = null, workSets = null;
  if (s) {
    const work = s.exercises.flatMap(e => e.sets).filter(x => x.type !== 'warmup');
    workSets = work.length;
    volume = work.reduce((a, x) => a + (x.weight_kg || 0) * (x.reps || 0), 0);
  }
  const d = w.details || {};
  const cycling = /cycl|bik/i.test(w.type);
  const paced = !cycling && w.distance_km > 0.2 && w.duration_min;
  $('#wd-conditions').innerHTML = [
    d.temp_c != null ? `<span class="cond">🌡 ${fmtNum(d.temp_c)}°</span>` : '',
    d.humidity_pct != null ? `<span class="cond">💧 ${fmtNum(d.humidity_pct)}% humidity</span>` : '',
    d.indoor != null ? `<span class="cond">${d.indoor ? 'Indoor' : 'Outdoor'}</span>` : '',
  ].join('');
  const effortLabel = e => (e <= 3 ? 'Easy' : e <= 6 ? 'Moderate' : e <= 8 ? 'Hard' : 'All out');
  $('#wd-stats').innerHTML = [
    statBox('Workout time', w.duration_min ? fmtClock(w.duration_min * 60) : null),
    statBox('Distance', w.distance_km ? fmtNum(w.distance_km, 2) : null, 'km'),
    statBox('Active energy', w.energy_kcal ? Math.round(w.energy_kcal) : null, 'kcal'),
    statBox('Total energy', w.energy_kcal && d.basal_kcal ? Math.round(w.energy_kcal + d.basal_kcal) : null, 'kcal'),
    statBox('Elevation gain', d.elevation_m ? fmtNum(d.elevation_m) : null, 'm'),
    paced ? statBox('Avg pace', fmtPace((w.duration_min * 60) / w.distance_km), '/km') : '',
    cycling && w.distance_km ? statBox('Avg speed', fmtNum(w.distance_km / (w.duration_min / 60), 1), 'km/h') : '',
    statBox('Avg heart rate', w.avg_hr ? Math.round(w.avg_hr) : null, 'bpm'),
    statBox('Max heart rate', w.max_hr ? Math.round(w.max_hr) : null, 'bpm'),
    d.effort != null ? `<div class="stat"><div class="k">Effort${d.effort_estimated ? ' (est.)' : ''}</div><div class="v">${fmtNum(d.effort)}<small>/10</small></div><div class="s">${effortLabel(d.effort)}</div></div>` : '',
    d.steps ? statBox('Steps', fmtNum(d.steps)) : '',
    s ? statBox('Exercises', s.exercises.length) : '',
    s ? statBox('Working sets', workSets) : '',
    s && volume ? statBox('Volume', fmtNum(volume), 'kg') : '',
  ].join('');

  // Heart-rate zones
  const zones = (d.hr_zones || []).filter(z => z.minutes != null);
  $('#wd-zones-wrap').hidden = !zones.some(z => z.minutes > 0);
  if (zones.length) {
    const total = zones.reduce((a, z) => a + z.minutes, 0) || 1;
    $('#wd-zone-bar').innerHTML = zones.map((z, i) => `<span style="flex:${z.minutes / total};background:${ZONE_COLORS[i]}" title="Zone ${i + 1}: ${fmtClock(z.minutes * 60)}"></span>`).join('');
    $('#wd-zone-list').innerHTML = zones.map((z, i) => `<div><i style="background:${ZONE_COLORS[i]}"></i>Zone ${i + 1} · ${z.min == null ? `<${z.max}` : z.max == null ? `${z.min}+` : `${z.min}–${z.max}`} bpm<b>${fmtClock(z.minutes * 60)}</b></div>`).join('');
  }

  // Series for the multi-metric chart, from the heart-rate trace and the GPS route
  workoutSeries = buildWorkoutSeries(w, cycling);
  const hasHr = workoutSeries.length > 0;
  $('#wd-hr-wrap').hidden = !hasHr;
  if (!workoutSeries.some(x => wdSelected.has(x.key))) wdSelected = new Set(workoutSeries.slice(0, 3).map(x => x.key));
  renderSeriesChips();

  const box = $('#wd-strength');
  if (s) {
    box.innerHTML = `<div class="card-head" style="margin:20px 0 10px"><h3>Exercises</h3><span class="muted small">${s.description ? esc(s.description) : 'from Hevy'}</span></div><div class="exercises"></div>`;
    const grid = box.querySelector('.exercises');
    for (const e of s.exercises) {
      let n = 0;
      const rows = e.sets.map(x => {
        const label = SET_TAG[x.type] ? `<span class="tag ${x.type}">${SET_TAG[x.type]}</span>` : ++n;
        const main = x.weight_kg != null && x.reps != null ? `${fmtKg(x.weight_kg)} kg × ${x.reps}`
          : x.reps != null ? `${x.reps} reps`
          : x.duration_s != null ? `${Math.floor(x.duration_s / 60)}:${String(Math.round(x.duration_s % 60)).padStart(2, '0')}${x.distance_km ? ` · ${x.distance_km.toFixed(2)} km` : ''}`
          : x.distance_km != null ? `${x.distance_km.toFixed(2)} km` : '—';
        const right = [x.rpe ? `RPE ${x.rpe}` : '', x.type !== 'warmup' && e1rm(x.weight_kg, x.reps) && x.reps > 1 ? `~${fmtKg(e1rm(x.weight_kg, x.reps))} 1RM` : ''].filter(Boolean).join(' · ');
        return `<tr class="${x.type}"><td>${label}</td><td>${main}</td><td class="r">${right}</td></tr>`;
      }).join('');
      const work = e.sets.filter(x => x.type !== 'warmup');
      const vol = work.reduce((a, x) => a + (x.weight_kg || 0) * (x.reps || 0), 0);
      const best = Math.max(0, ...work.map(x => e1rm(x.weight_kg, x.reps) || 0));
      const card = el('div', { className: 'exercise' }, `
        ${e.superset_id ? '<div class="ss">SUPERSET</div>' : ''}
        <h4>${esc(e.name)}</h4>
        ${e.notes ? `<div class="note">${esc(e.notes)}</div>` : ''}
        <table class="sets">${rows}</table>
        ${vol || best ? `<div class="foot"><span>${vol ? `${fmtNum(vol)} kg volume` : ''}</span><span>${best ? `best e1RM ${fmtKg(best)} kg` : ''}</span></div>` : ''}`);
      const h4 = card.querySelector('h4');
      h4.classList.add('link');
      h4.title = 'Show progress';
      h4.addEventListener('click', () => openExercise(e.name));
      grid.append(card);
    }
  } else if (/strength|functional|core|hiit|cross/i.test(w.type) || /hevy/i.test(w.source || '')) {
    box.innerHTML = `<div class="callout"><b>No exercise details yet.</b> Hevy only shares the summary with Apple Health. To see exercises and sets, export from Hevy (Profile → Settings → Export &amp; Import Data → Export Workouts) and drop the CSV on <b>Import</b>.</div>`;
  } else box.innerHTML = '';

  if (!dlg.open) dlg.showModal();
  if (hasHr) drawLanes();
  drawRouteMap(w.route || []);
}

// ---------- workout map & multi-metric chart ----------
const ZONE_COLORS = ['#3987e5', '#1baf7a', '#eda100', '#eb6834', '#e34948'];
const fmtClock = s => {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};
const fmtPace = secPerKm => (secPerKm > 0 && Number.isFinite(secPerKm) ? `${Math.floor(secPerKm / 60)}'${String(Math.round(secPerKm % 60)).padStart(2, '0')}"` : '—');

let workoutSeries = [], wdSelected = new Set(), wdMap = null, wdMarker = null, wdRoute = [];

// Rolling mean over a time window (seconds), skipping nulls
function smooth(pts, window) {
  const out = [];
  let j = 0, sum = 0, n = 0;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i][1] != null) { sum += pts[i][1]; n++; }
    while (pts[j][0] < pts[i][0] - window) { if (pts[j][1] != null) { sum -= pts[j][1]; n--; } j++; }
    out.push([pts[i][0], n ? sum / n : null]);
  }
  return out;
}

function buildWorkoutSeries(w, cycling) {
  const out = [];
  // `summary` is the workout's own figure (e.g. pace = time ÷ distance), not an average of the plotted points
  const secs = (w.duration_min || 0) * 60;
  if (w.hr_series?.length > 2) out.push({ key: 'hr', label: 'Heart rate', unit: 'bpm', color: 'var(--c-heart)', decimals: 0, pts: w.hr_series, summary: w.avg_hr ? `avg ${Math.round(w.avg_hr)} bpm` : null });
  const r = w.route || [];
  wdRoute = r;
  if (r.length > 10) {
    const speed = smooth(r.map(p => [p[0], p[4]]), 20);
    if (cycling) out.push({ key: 'speed', label: 'Speed', unit: 'km/h', color: 'var(--c-strength)', decimals: 1, pts: speed.map(([t, v]) => [t, v == null ? null : v * 3.6]), summary: w.distance_km && secs ? `avg ${fmtNum(w.distance_km / (secs / 3600), 1)} km/h` : null });
    else out.push({
      key: 'pace', label: 'Pace', unit: '/km', color: 'var(--c-strength)', invert: true, format: fmtPace,
      // Standing still has no meaningful pace; leave a gap instead of a spike
      pts: speed.map(([t, v]) => [t, v != null && v > 0.5 ? 1000 / v : null]),
      summary: w.distance_km && secs ? `avg ${fmtPace(secs / w.distance_km)} /km` : null,
    });
    if (r.some(p => p[3] != null)) out.push({ key: 'ele', label: 'Elevation', unit: 'm', color: 'var(--c-body)', decimals: 0, pts: smooth(r.map(p => [p[0], p[3]]), 8), summary: w.details?.elevation_m ? `+${w.details.elevation_m} m gained` : null });
  }
  return out;
}

function renderSeriesChips() {
  const box = $('#wd-series');
  box.innerHTML = '';
  if (workoutSeries.length < 2) return;
  for (const s of workoutSeries) {
    const on = wdSelected.has(s.key);
    const c = el('button', { className: 'chip' + (on ? ' on' : ''), type: 'button' }, `<i style="background:${s.color}"></i>${s.label}`);
    c.setAttribute('aria-pressed', on);
    c.addEventListener('click', () => {
      if (on && wdSelected.size === 1) return; // keep at least one
      on ? wdSelected.delete(s.key) : wdSelected.add(s.key);
      renderSeriesChips();
      drawLanes();
    });
    box.append(c);
  }
}

// One lane per metric, stacked over a shared time axis with a single crosshair.
// Separate lanes keep each metric on its own honest scale instead of two y-axes on one plot.
function drawLanes() {
  const container = $('#wd-lanes');
  container.innerHTML = '';
  const lanes = workoutSeries.filter(s => wdSelected.has(s.key));
  const W = container.clientWidth;
  if (W < 100 || !lanes.length) return;
  const laneH = lanes.length === 1 ? 170 : 96, gap = 18, top = 4, axisH = 22;
  const H = top + lanes.length * laneH + (lanes.length - 1) * gap + axisH;
  const pad = { l: 46, r: 10 };
  const iw = W - pad.l - pad.r;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': lanes.map(l => l.label).join(', ') + ' during the workout' });
  container.append(root);
  const tMax = Math.max(...lanes.map(l => l.pts[l.pts.length - 1][0])) || 1;
  const X = t => pad.l + (t / tMax) * iw;

  const geo = lanes.map((l, i) => {
    const y0 = top + i * (laneH + gap) + 16, y1 = top + i * (laneH + gap) + laneH;
    const vals = l.pts.map(p => p[1]).filter(v => v != null && Number.isFinite(v));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (l.key === 'pace') { // clip GPS spikes so the walk itself fills the lane
      const s = [...vals].sort((a, b) => a - b);
      lo = s[Math.floor(s.length * 0.02)]; hi = s[Math.floor(s.length * 0.98)];
    }
    const padv = (hi - lo) * 0.12 || 1;
    lo -= padv; hi += padv;
    const Y = v => {
      const f = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
      return l.invert ? y0 + f * (y1 - y0) : y1 - f * (y1 - y0);
    };
    const show = v => (l.format ? l.format(v) : fmtNum(v, l.decimals));
    // label, min/max guides
    const lab = svg('text', { class: 'lane-label', x: pad.l, y: y0 - 5 });
    lab.textContent = `${l.label}`;
    const avg = vals.reduce((a, v) => a + v, 0) / vals.length;
    const sub = svg('text', { class: 'lane-sub', x: W - pad.r, y: y0 - 5, 'text-anchor': 'end' });
    sub.textContent = l.summary ?? `avg ${show(avg)} ${l.unit}`;
    root.append(lab, sub);
    for (const v of [lo + padv, hi - padv]) {
      root.append(svg('line', { class: 'gridline', x1: pad.l, x2: W - pad.r, y1: Y(v), y2: Y(v) }));
      const tx = svg('text', { x: pad.l - 6, y: Y(v) + 4, 'text-anchor': 'end', class: 'lane-sub' });
      tx.textContent = show(v);
      root.append(tx);
    }
    // line with gaps where data is missing
    let d = '', pen = false;
    for (const [t, v] of l.pts) {
      if (v == null || !Number.isFinite(v)) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${X(t).toFixed(1)},${Y(v).toFixed(1)}`;
      pen = true;
    }
    root.append(svg('path', { d, fill: 'none', stroke: l.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const dot = svg('circle', { r: 4.5, fill: l.color, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
    root.append(dot);
    return { l, Y, show, dot };
  });

  // time axis
  const mins = tMax / 60, step = [1, 2, 5, 10, 15, 30, 60].find(s => mins / s <= 8) || 60;
  for (let m = 0; m <= mins + 1e-9; m += step) {
    const tx = svg('text', { x: X(m * 60), y: H - 6, 'text-anchor': 'middle', class: 'lane-sub' });
    tx.textContent = `${m}′`;
    root.append(tx);
  }

  const cross = svg('line', { class: 'crosshair', y1: top, y2: H - axisH, visibility: 'hidden' });
  const hit = svg('rect', { x: pad.l, y: top, width: iw, height: H - axisH - top, fill: 'transparent' });
  root.append(cross, hit);
  const nearest = (pts, t) => {
    let lo = 0, hi = pts.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid][0] < t) lo = mid + 1; else hi = mid; }
    const a = pts[Math.max(0, lo - 1)], b = pts[lo];
    return Math.abs(a[0] - t) < Math.abs(b[0] - t) ? a : b;
  };
  hit.addEventListener('mousemove', e => {
    const r = root.getBoundingClientRect();
    const t = Math.max(0, Math.min(tMax, (((e.clientX - r.left) * (W / r.width)) - pad.l) / iw * tMax));
    cross.setAttribute('x1', X(t)); cross.setAttribute('x2', X(t)); cross.setAttribute('visibility', 'visible');
    const rows = geo.map(g => {
      const p = nearest(g.l.pts, t);
      if (p[1] == null || Math.abs(p[0] - t) > 60) { g.dot.setAttribute('visibility', 'hidden'); return `<div class="tt-row"><span>${g.l.label}</span><b>—</b></div>`; }
      g.dot.setAttribute('cx', X(p[0])); g.dot.setAttribute('cy', g.Y(p[1])); g.dot.setAttribute('visibility', 'visible');
      return `<div class="tt-row"><span>${g.l.label}</span><b>${g.show(p[1])} ${g.l.unit}</b></div>`;
    });
    showTip(r.left + X(t) * (r.width / W), r.top + top * (r.height / H), `<div class="tt-date">${fmtClock(t)} in</div>${rows.join('')}`);
    moveMapMarker(t);
  });
  hit.addEventListener('mouseleave', () => {
    hideTip();
    cross.setAttribute('visibility', 'hidden');
    geo.forEach(g => g.dot.setAttribute('visibility', 'hidden'));
    moveMapMarker(null);
  });
}

// Route colour: red (slower) → amber → green (faster), relative to this workout's own speeds
function speedColor(f) {
  const stops = [[227, 73, 72], [237, 161, 0], [27, 175, 122]];
  const x = Math.max(0, Math.min(1, f)) * 2, i = Math.min(1, Math.floor(x)), k = x - i;
  const c = stops[i].map((v, j) => Math.round(v + (stops[i + 1][j] - v) * k));
  return `rgb(${c.join(',')})`;
}

let leafletLoading = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  // The map is only built once both the script and its stylesheet have loaded
  const load = (tag, attrs) => new Promise((resolve, reject) => {
    const n = el(tag, attrs);
    n.onload = resolve;
    n.onerror = () => reject(new Error('offline'));
    document.head.append(n);
  });
  leafletLoading ||= Promise.all([
    load('link', { rel: 'stylesheet', href: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css' }),
    load('script', { src: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js' }),
  ]).catch(e => { leafletLoading = null; throw e; });
  return leafletLoading;
}

async function drawRouteMap(route) {
  const wrap = $('#wd-map-wrap'), box = $('#wd-map');
  if (wdMap) { wdMap.remove(); wdMap = null; wdMarker = null; }
  box.innerHTML = '';
  wrap.hidden = route.length < 2;
  if (route.length < 2) return;
  const speeds = smooth(route.map(p => [p[0], p[4]]), 20).map(p => p[1]).filter(v => v != null).sort((a, b) => a - b);
  const sLo = speeds[Math.floor(speeds.length * 0.05)] ?? 0, sHi = speeds[Math.floor(speeds.length * 0.95)] ?? 1;
  const sm = smooth(route.map(p => [p[0], p[4]]), 20);
  const colorAt = i => speedColor(((sm[i][1] ?? sLo) - sLo) / ((sHi - sLo) || 1));
  $('#wd-map-legend').innerHTML = '<span>Slower</span><i></i><span>Faster</span>';

  try {
    await loadLeaflet();
  } catch {
    return drawRouteSvg(box, route, colorAt); // no internet: plain route without map tiles
  }
  if (!$('#workout-dialog').open) return; // closed while the map library loaded
  wdMap = L.map(box, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
  wdMap.attributionControl.setPrefix(false);
  // Standard OpenStreetMap tiles (no key needed); darkened with a CSS filter in dark mode
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(wdMap);
  const ll = route.map(p => [p[1], p[2]]);
  for (let i = 1; i < ll.length; i++) L.polyline([ll[i - 1], ll[i]], { color: colorAt(i), weight: 5, opacity: 0.95, lineCap: 'round' }).addTo(wdMap);
  const dotStyle = fill => ({ radius: 7, color: '#fff', weight: 2.5, fillColor: fill, fillOpacity: 1 });
  L.circleMarker(ll[0], dotStyle('#1baf7a')).addTo(wdMap).bindTooltip('Start');
  L.circleMarker(ll[ll.length - 1], dotStyle('#e34948')).addTo(wdMap).bindTooltip('End');
  wdMarker = L.circleMarker(ll[0], { radius: 6, color: '#fff', weight: 3, fillColor: '#0b0b0b', fillOpacity: 0, opacity: 0, interactive: false }).addTo(wdMap);
  // Measure once the dialog has laid out, then zoom to the route
  const fit = () => { wdMap?.invalidateSize(); wdMap?.fitBounds(L.latLngBounds(ll), { padding: [28, 28], maxZoom: 17 }); };
  fit();
  requestAnimationFrame(() => requestAnimationFrame(fit));
}

function drawRouteSvg(box, route, colorAt) {
  const W = box.clientWidth || 600, H = box.clientHeight || 300, P = 20;
  const lats = route.map(p => p[1]), lons = route.map(p => p[2]);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const kx = Math.cos((midLat * Math.PI) / 180);
  const x0 = Math.min(...lons) * kx, x1 = Math.max(...lons) * kx, y0 = Math.min(...lats), y1 = Math.max(...lats);
  const s = Math.min((W - 2 * P) / ((x1 - x0) || 1e-9), (H - 2 * P) / ((y1 - y0) || 1e-9));
  const X = lon => P + (lon * kx - x0) * s + (W - 2 * P - (x1 - x0) * s) / 2;
  const Y = lat => H - P - (lat - y0) * s - (H - 2 * P - (y1 - y0) * s) / 2;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Workout route' });
  for (let i = 1; i < route.length; i++) root.append(svg('line', { x1: X(route[i - 1][2]), y1: Y(route[i - 1][1]), x2: X(route[i][2]), y2: Y(route[i][1]), stroke: colorAt(i), 'stroke-width': 4, 'stroke-linecap': 'round' }));
  root.append(svg('circle', { cx: X(route[0][2]), cy: Y(route[0][1]), r: 6, fill: '#1baf7a', stroke: '#fff', 'stroke-width': 2 }));
  root.append(svg('circle', { cx: X(route.at(-1)[2]), cy: Y(route.at(-1)[1]), r: 6, fill: '#e34948', stroke: '#fff', 'stroke-width': 2 }));
  box.append(root);
  $('#wd-map-legend').innerHTML += '<span style="margin-left:auto">Map tiles need an internet connection</span>';
}

// Chart hover → position on the map
function moveMapMarker(t) {
  if (!wdMarker || !wdRoute.length) return;
  if (t == null) return wdMarker.setStyle({ opacity: 0, fillOpacity: 0 });
  let best = wdRoute[0];
  for (const p of wdRoute) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
  wdMarker.setLatLng([best[1], best[2]]).setStyle({ opacity: 1, fillOpacity: 1 });
}

async function renderJournal() {
  journal = await api('/api/journal?limit=5000');
  const entries = journal.slice(0, 200);
  const list = $('#journal-list');
  list.innerHTML = entries.length ? '' : '<li class="muted">Notes give Claude context the numbers can’t: illness, stress, travel.</li>';
  const short = d => fmtDay(d, { month: 'short', day: 'numeric', year: '2-digit' });
  for (const e of entries) {
    const days = Math.round((Date.parse(e.end) - Date.parse(e.start)) / 864e5) + 1;
    const when = days > 1 ? `${short(e.start)} – ${short(e.end)}<span class="days">${days} days</span>` : short(e.start);
    const li = el('li', {}, `<span class="date">${when}</span><span class="text">${e.tag ? `<span class="tag-pill">${esc(e.tag)}</span>` : ''}<span></span></span><button class="icon-btn" title="Delete" aria-label="Delete">✕</button>`);
    li.querySelector('.text > span:last-child').textContent = e.text;
    li.querySelector('.text').title = 'Edit';
    li.querySelector('.text').addEventListener('click', () => editJournal(e));
    li.querySelector('button').addEventListener('click', async () => {
      await api(`/api/journal/${e.id}`, { method: 'DELETE' });
      if (journalEditing === e.id) resetJournalForm();
      renderJournal();
    });
    list.append(li);
  }
}

// ---------- profile ----------
let profile = null;
const TILE_ORDER = ['weight', 'body_fat', 'lean_mass', 'fat_mass', 'bmi', 'waist', 'chest', 'hips', 'neck', 'arm', 'thigh', 'calf'];

async function loadProfile() {
  profile = await api('/api/profile');
  const P = Object.fromEntries(profile.metrics.map(m => [m.key, m]));
  // profile.all keeps hidden readings for the history list; everything else uses visible ones only
  profile.all = profile.series;
  const S = {};
  for (const [k, pts] of Object.entries(profile.all)) S[k] = pts.filter(p => !p[3]);
  profile.series = S;
  profile.flags = [];
  for (const [k, pts] of Object.entries(S)) for (const p of suspicious(k, pts)) profile.flags.push({ metric: k, date: p[0], value: p[1] });
  // Derived series: fat mass from same-day weight × body fat; BMI from weight and height when Health has none
  const weights = new Map((S.weight || []).map(p => [p[0], p[1]]));
  P.fat_mass = { key: 'fat_mass', label: 'Fat mass', unit: 'kg', better: 'down', decimals: 1, derived: true };
  S.fat_mass = (S.body_fat || []).filter(p => weights.has(p[0])).map(p => [p[0], weights.get(p[0]) * p[1] / 100, 'calc']);
  const height = S.height?.at(-1)?.[1];
  if (!S.bmi?.length && height) {
    P.bmi = { ...P.bmi, derived: true };
    S.bmi = (S.weight || []).map(p => [p[0], p[1] / (height / 100) ** 2, 'calc']);
  }
  profile.P = P;
  profile.charts ??= ['weight'];
  profile.goals ||= {};
  renderProfile();
  if (page === 'profile') renderProfileCharts();
  if (page === 'home') renderHome();
}

// Readings far from the median of their neighbours (up to 3 either side), e.g. a 3.8% body fat weigh-in
function suspicious(metric, pts) {
  const limit = metric === 'body_fat' ? 0.25 : 0.15;
  return pts.filter((p, i) => {
    const near = [...pts.slice(Math.max(0, i - 3), i), ...pts.slice(i + 1, i + 4)].map(q => q[1]).sort((a, b) => a - b);
    if (near.length < 2) return false;
    const med = near.length % 2 ? near[near.length >> 1] : (near[near.length / 2 - 1] + near[near.length / 2]) / 2;
    return med > 0 && Math.abs(p[1] - med) / med > limit;
  });
}
const isFlagged = (metric, date) => profile.flags.some(f => f.metric === metric && f.date === date);

async function setHidden(items, hidden) {
  await api('/api/hidden', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items, hidden }) });
  await loadProfile();
  if (historyDlg.open) openHistory(historyKey);
}

const age = dob => {
  const d = new Date(dob + 'T12:00:00'), n = new Date();
  return n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0);
};
const daysAgo = d => Math.round((Date.now() - new Date(d + 'T12:00:00')) / 864e5);
const agoText = d => { const n = daysAgo(d); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 60 ? `${n} days ago` : n < 730 ? `${Math.round(n / 30)} months ago` : `${Math.round(n / 365)} years ago`; };

// Change vs the last reading at least ~90 days older than the latest (or the first reading)
function measureDelta(m, pts) {
  if (pts.length < 2) return null;
  const [lastDate, lastV] = pts[pts.length - 1];
  const cutoff = addDays(lastDate, -90);
  const ref = [...pts].reverse().find(p => p[0] <= cutoff) || pts[0];
  if (ref[0] === lastDate) return null;
  const d = delta({ ...m, agg: 'last' }, lastV, ref[1]);
  return d && { ...d, since: ref[0] };
}

function renderProfile() {
  const { P, series: S, dob, sex } = profile;
  const facts = [];
  if (sex) facts.push(sex === 'Male' ? 'Male' : sex === 'Female' ? 'Female' : sex);
  if (dob) facts.push(`<b>${age(dob)}</b> years`);
  const h = S.height?.at(-1);
  facts.push(h ? `<b>${fmtNum(h[1], 0)}</b> cm` : '<a href="#" id="add-height">add height</a>');
  $('#profile-facts').innerHTML = facts.join(' · ');
  $('#add-height')?.addEventListener('click', e => { e.preventDefault(); openMeasure('height'); });

  const grid = $('#measure-grid');
  grid.innerHTML = '';
  const shown = TILE_ORDER.filter(k => S[k]?.length);
  if (!shown.length) grid.innerHTML = '<div class="measure-empty">No measurements yet. Weigh in with a smart scale that syncs to Apple Health, or add one by hand.</div>';
  for (const k of shown) {
    const m = P[k], pts = S[k];
    const [date, v] = pts[pts.length - 1];
    const d = measureDelta(m, pts);
    const g = goalProgress(k);
    const on = profile.charts.includes(k);
    // A label, so clicking anywhere on the tile toggles its chart checkbox
    const tile = el('label', { className: 'measure' + (m.derived ? ' derived' : '') + (on ? ' active' : '') });
    tile.innerHTML = `
      <input type="checkbox" class="m-check" ${on ? 'checked' : ''} aria-label="Show ${esc(m.label)} chart">
      <span class="label">${m.label}${infoIcon(k, m.label)}</span>
      <span class="value">${fmtNum(v, m.decimals)}<span class="unit">${m.unit}</span></span>
      <span class="meta"><span>${agoText(date)}</span>${d ? `<span title="since ${fmtDay(d.since, { month: 'short', day: 'numeric', year: 'numeric' })}">${d.html}</span>` : ''}</span>
      ${g ? `<span class="goal-mini" title="Goal ${fmtNum(g.target, m.decimals)} ${m.unit}"><span class="track"><i style="width:${g.pct}%"></i></span><span>${g.done ? 'Goal reached' : `${fmtNum(g.left, m.decimals)} ${m.unit} to goal`}</span></span>` : ''}`;
    tile.append(sparkline(pts.slice(-40), catColor('body')));
    tile.querySelector('input').addEventListener('change', e => toggleChart(k, e.target.checked));
    grid.append(tile);
  }

  // Offer to hide readings that look like measurement errors
  document.querySelector('.flag-box')?.remove();
  if (profile.flags.length) {
    const byDate = new Map();
    for (const f of profile.flags) (byDate.get(f.date) || byDate.set(f.date, []).get(f.date)).push(f);
    const items = [...byDate].sort((a, b) => b[0].localeCompare(a[0])).map(([d, fs]) =>
      `<li><b>${fmtDay(d, { month: 'short', day: 'numeric', year: 'numeric' })}</b> — ${fs.map(f => { const u = P[f.metric].unit; return `${esc(P[f.metric].label)} ${fmtNum(f.value, P[f.metric].decimals)}${u === '%' ? '%' : u ? ` ${u}` : ''}`; }).join(', ')}</li>`).join('');
    const box = el('div', { className: 'flag-box' }, `
      <div><b>${profile.flags.length === 1 ? '1 reading looks' : `${profile.flags.length} readings look`} off</b>
        <span class="muted">— far from your readings either side, likely a bad weigh-in.</span>
        <ul>${items}</ul></div>
      <div class="flag-actions"><button class="btn" type="button">Hide ${profile.flags.length === 1 ? 'it' : 'them'}</button></div>`);
    box.querySelector('button').addEventListener('click', async () => {
      await setHidden(profile.flags.map(({ date, metric }) => ({ date, metric })), true);
      toast('Hidden from charts and the Claude export');
    });
    grid.after(box);
  }
}

// ---------- profile charts & goals ----------
// Chart selection and order, and goals, are stored on the server so they survive restarts and browsers.
const saveCharts = () => api('/api/profile/charts', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ charts: profile.charts }) });

function toggleChart(k, on) {
  profile.charts = on ? [...profile.charts.filter(x => x !== k), k] : profile.charts.filter(x => x !== k);
  saveCharts();
  renderProfile();
  renderProfileCharts();
  if (on) document.querySelector(`.chart-card[data-k="${k}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function moveChart(k, dir) {
  const i = profile.charts.indexOf(k), j = i + dir;
  if (i < 0 || j < 0 || j >= profile.charts.length) return;
  [profile.charts[i], profile.charts[j]] = [profile.charts[j], profile.charts[i]];
  saveCharts();
  renderProfileCharts();
}

// Progress from where the goal started (or the first reading since it was set) towards the target
function goalProgress(k) {
  const g = profile.goals[k], pts = profile.series[k];
  if (!g || !pts?.length) return null;
  const cur = pts[pts.length - 1][1];
  const start = g.start ?? (pts.find(p => p[0] >= g.set_at) || pts[pts.length - 1])[1];
  const span = g.target - start;
  const pct = span === 0 ? 100 : Math.max(0, Math.min(100, ((cur - start) / span) * 100));
  const done = span === 0 || (span > 0 ? cur >= g.target : cur <= g.target);
  return { ...g, start, cur, pct: done ? 100 : pct, left: Math.abs(g.target - cur), done };
}

function goalSummary(k, m) {
  const g = goalProgress(k);
  if (!g) return '';
  const u = m.unit ? ` ${m.unit}` : '';
  const by = g.by ? ` by ${fmtDay(g.by, { month: 'short', day: 'numeric', year: 'numeric' })}` : '';
  let pace = '';
  if (g.by && !g.done) {
    const weeks = (Date.parse(g.by) - Date.now()) / (7 * 864e5);
    pace = weeks > 0 ? ` · ${fmtNum(g.left / weeks, m.decimals === 0 ? 1 : 2)}${u}/week needed` : ' · past the date';
  }
  return `<span class="goal-sum"><span class="track"><i style="width:${g.pct}%"></i></span><b>Goal ${fmtNum(g.target, m.decimals)}${u}</b>${by} · ${g.done ? 'reached' : `${fmtNum(g.left, m.decimals)}${u} to go`}${pace}</span>`;
}

function renderProfileCharts() {
  const wrap = $('#profile-charts');
  if (!profile || !wrap) return;
  const { P, series: S } = profile;
  const keys = profile.charts.filter(k => P[k] && S[k]?.length);
  wrap.innerHTML = keys.length ? '' : '<div class="chart-hint muted small">Tick a measurement above to chart it here.</div>';
  keys.forEach((k, i) => {
    const m = P[k], pts = S[k];
    const card = el('section', { className: 'card block chart-card' });
    card.dataset.k = k;
    card.innerHTML = `
      <div class="card-head cc-head">
        <div class="cc-title"><span class="handle" title="Drag to reorder" aria-hidden="true">⠿</span><h3>${esc(m.label)}${m.unit ? ` <span class="muted">(${m.unit})</span>` : ''}${infoIcon(k, m.label)}</h3><span class="muted small">${pts.length} reading${pts.length === 1 ? '' : 's'}</span></div>
        <div class="cc-actions">
          <button class="link-btn" data-act="goal" type="button">${profile.goals[k] ? 'Edit goal' : 'Set goal'}</button>
          ${m.derived ? '' : '<button class="link-btn" data-act="entries" type="button">Entries</button>'}
          <button class="icon-btn" data-act="up" type="button" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn" data-act="down" type="button" title="Move down" ${i === keys.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="icon-btn" data-act="remove" type="button" title="Hide chart">✕</button>
        </div>
      </div>
      ${goalSummary(k, m)}
      <div class="chart timeline tall"></div>`;
    card.querySelector('[data-act="goal"]').addEventListener('click', () => openGoal(k));
    card.querySelector('[data-act="entries"]')?.addEventListener('click', () => openHistory(k));
    card.querySelector('[data-act="up"]').addEventListener('click', () => moveChart(k, -1));
    card.querySelector('[data-act="down"]').addEventListener('click', () => moveChart(k, 1));
    card.querySelector('[data-act="remove"]').addEventListener('click', () => toggleChart(k, false));
    enableDrag(card);
    wrap.append(card);
    drawTimeline(card.querySelector('.chart'), pts, m, catColor('body'), profile.goals[k]);
  });
}

// Drag a chart by its handle; cards shift live and the new order is saved on drop
let dragCard = null;
function enableDrag(card) {
  const handle = card.querySelector('.handle');
  handle.addEventListener('mousedown', () => (card.draggable = true));
  card.addEventListener('dragstart', e => {
    dragCard = card;
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', card.dataset.k);
  });
  card.addEventListener('dragend', () => {
    card.draggable = false;
    card.classList.remove('dragging');
    dragCard = null;
    const order = [...document.querySelectorAll('#profile-charts .chart-card')].map(c => c.dataset.k);
    if (order.join() !== profile.charts.filter(k => order.includes(k)).join()) {
      profile.charts = [...order, ...profile.charts.filter(k => !order.includes(k))];
      saveCharts();
      renderProfileCharts();
    }
  });
  card.addEventListener('dragover', e => {
    if (!dragCard || dragCard === card) return;
    e.preventDefault();
    const r = card.getBoundingClientRect();
    card.parentNode.insertBefore(dragCard, e.clientY < r.top + r.height / 2 ? card : card.nextSibling);
  });
  card.addEventListener('drop', e => e.preventDefault());
}
document.addEventListener('mouseup', () => document.querySelectorAll('.chart-card[draggable="true"]').forEach(c => { if (c !== dragCard) c.draggable = false; }));

// Goal dialog
const goalDlg = $('#goal-dialog');
let goalKey = null;
function openGoal(k) {
  goalKey = k;
  const m = profile.P[k], g = profile.goals[k];
  const cur = profile.series[k]?.at(-1)?.[1];
  $('#goal-title').textContent = `${g ? 'Edit' : 'Set'} goal · ${m.label}`;
  $('#goal-unit').textContent = m.unit;
  $('#goal-target').value = g?.target ?? '';
  $('#goal-target').placeholder = cur != null ? fmtNum(cur, m.decimals) : '';
  $('#goal-by').value = g?.by ?? '';
  $('#goal-by').min = new Date().toLocaleDateString('sv');
  $('#goal-remove').hidden = !g;
  $('#goal-hint').textContent = g
    ? `Started at ${fmtNum(g.start, m.decimals)} ${m.unit} on ${fmtDay(g.set_at, { month: 'short', day: 'numeric', year: 'numeric' })}. Now ${fmtNum(cur, m.decimals)} ${m.unit}.`
    : `You're at ${fmtNum(cur, m.decimals)} ${m.unit} now; progress is measured from here.`;
  goalDlg.showModal();
  $('#goal-target').focus();
}
async function saveGoal() {
  const target = Number($('#goal-target').value);
  if (!(target > 0)) return toast('Enter a target value');
  const start = profile.series[goalKey]?.at(-1)?.[1];
  const r = await api(`/api/profile/goals/${goalKey}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, by: $('#goal-by').value || null, start }) });
  profile.goals = r.goals;
  if (!profile.charts.includes(goalKey)) { profile.charts.push(goalKey); saveCharts(); }
  goalDlg.close();
  toast('Goal saved');
  renderProfile();
  renderProfileCharts();
}
$('#goal-save').addEventListener('click', saveGoal);
$('#goal-target').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveGoal(); } });
$('#goal-remove').addEventListener('click', async () => {
  const r = await api(`/api/profile/goals/${goalKey}`, { method: 'DELETE' });
  profile.goals = r.goals;
  goalDlg.close();
  toast('Goal removed');
  renderProfile();
  renderProfileCharts();
});

// add measurement
const measureDlg = $('#measure-dialog');
function openMeasure(metric = 'weight') {
  const sel = $('#m-metric');
  sel.innerHTML = profile.metrics.map(m => `<option value="${m.key}">${m.label}${m.unit ? ` (${m.unit})` : ''}</option>`).join('');
  sel.value = metric;
  $('#m-date').value = new Date().toLocaleDateString('sv');
  $('#m-value').value = '';
  syncUnit();
  measureDlg.showModal();
  $('#m-value').focus();
}
function syncUnit() {
  const m = profile.P[$('#m-metric').value];
  $('#m-unit').textContent = m?.unit || '';
  const last = profile.series[m.key]?.at(-1)?.[1];
  $('#m-value').placeholder = last != null ? fmtNum(last, m.decimals) : '';
}
$('#m-metric').addEventListener('change', syncUnit);
$('#btn-measure').addEventListener('click', () => openMeasure());
$('#measure-form').addEventListener('submit', async e => {
  e.preventDefault();
  const metric = $('#m-metric').value;
  await api('/api/measurements', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ metric, date: $('#m-date').value, value: Number($('#m-value').value) }) });
  measureDlg.close();
  toast(`${profile.P[metric].label} saved`);
  await loadProfile();
  if (historyDlg.open) openHistory(historyKey);
});

// history
const historyDlg = $('#history-dialog');
let historyKey = null;
function openHistory(k) {
  historyKey = k;
  const m = profile.P[k], pts = profile.series[k] || [];
  $('#h-title').textContent = `${m.label}${m.unit ? ` (${m.unit})` : ''}`;
  $('#h-add').hidden = !!m.derived;
  const list = $('#h-list');
  list.innerHTML = '';
  const entries = m.derived ? pts : (profile.all[k] || []);
  for (const [date, v, origin, hidden] of [...entries].reverse()) {
    const flagged = !hidden && isFlagged(k, date);
    const li = el('li', { className: hidden ? 'is-hidden' : '' }, `
      <div><div class="title">${fmtNum(v, m.decimals)} ${m.unit}${hidden ? '<span class="badge">HIDDEN</span>' : flagged ? '<span class="badge warn">LOOKS OFF</span>' : ''}</div>
        <div class="subtle">${fmtDay(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</div></div>
      <div class="right"><span class="origin">${origin === 'manual' ? 'added by you' : origin === 'calc' ? 'calculated' : origin === 'csv' ? 'CSV import' : 'Apple Health'}</span>
        ${m.derived ? '' : `<button class="link-btn" data-act="toggle">${hidden ? 'Unhide' : 'Hide'}</button>`}
        ${origin === 'manual' ? '<button class="icon-btn" data-act="delete" title="Delete" aria-label="Delete">✕</button>' : ''}</div>`);
    li.querySelector('[data-act="toggle"]')?.addEventListener('click', () => setHidden([{ date, metric: k }], !hidden));
    li.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
      await api(`/api/measurements/${date}/${k}`, { method: 'DELETE' });
      await loadProfile();
      openHistory(k);
    });
    list.append(li);
  }
  if (!historyDlg.open) historyDlg.showModal();
  drawTimeline($('#h-chart'), pts, m);
}
$('#h-add').addEventListener('click', () => openMeasure(historyKey));

// Line over real time (measurements are irregular), with a dot per reading
// goal: optional { target } drawn as a dashed target line, kept inside the y-range
function drawTimeline(container, pts, m, color = catColor('body'), goal = null) {
  container.innerHTML = '';
  const W = container.clientWidth, H = container.clientHeight;
  if (W < 100 || !pts.length) return;
  const pad = { l: 44, r: 12, t: 12, b: 24 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${m.label} over time` });
  container.append(root);
  const ts = pts.map(p => new Date(p[0] + 'T12:00:00').getTime());
  let t0 = ts[0], t1 = ts[ts.length - 1];
  if (t1 - t0 < 864e5 * 14) { t0 -= 864e5 * 7; t1 += 864e5 * 7; }
  const vs = [...pts.map(p => p[1]), ...(goal ? [goal.target] : [])];
  const span = Math.max(...vs) - Math.min(...vs);
  const ticks = niceTicks(Math.min(...vs) - (span * 0.15 || 1), Math.max(...vs) + (span * 0.15 || 1), 4);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const X = t => pad.l + ((t - t0) / (t1 - t0)) * iw;
  const Y = v => pad.t + ih - ((v - y0) / (y1 - y0)) * ih;
  const axis = svg('g', { class: 'axis' });
  for (const t of ticks) {
    axis.append(svg('line', { class: 'gridline', x1: pad.l, x2: W - pad.r, y1: Y(t), y2: Y(t) }));
    const tx = svg('text', { x: pad.l - 8, y: Y(t) + 4, 'text-anchor': 'end' });
    tx.textContent = fmtNum(t, Number.isInteger(t) ? 0 : 1);
    axis.append(tx);
  }
  const nLabels = Math.max(2, Math.floor(iw / 110));
  const longSpan = t1 - t0 > 864e5 * 300;
  for (let i = 0; i <= nLabels; i++) {
    const t = t0 + ((t1 - t0) * i) / nLabels;
    const d = new Date(t).toLocaleDateString('sv');
    const tx = svg('text', { x: X(t), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === nLabels ? 'end' : 'middle' });
    tx.textContent = longSpan ? fmtMonth(d) : fmtDay(d);
    axis.append(tx);
  }
  root.append(axis);
  if (goal) {
    const gy = Y(goal.target);
    root.append(svg('line', { x1: pad.l, x2: W - pad.r, y1: gy, y2: gy, stroke: 'var(--text-2)', 'stroke-width': 1.5, 'stroke-dasharray': '5 4' }));
    const gl = svg('text', { x: W - pad.r - 4, y: gy - 6, 'text-anchor': 'end', fill: 'var(--text-2)', 'font-size': 11, 'font-weight': 600 });
    gl.textContent = `Goal ${fmtNum(goal.target, m.decimals)}${m.unit ? ` ${m.unit}` : ''}`;
    root.append(gl);
  }
  root.append(svg('path', { d: pts.map((p, i) => `${i ? 'L' : 'M'}${X(ts[i]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(''), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  const dots = pts.map((p, i) => {
    const c = svg('circle', { cx: X(ts[i]), cy: Y(p[1]), r: pts.length > 60 ? 2 : 3.5, fill: color, stroke: 'var(--surface)', 'stroke-width': 2 });
    root.append(c);
    return c;
  });
  const hit = svg('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' });
  root.append(hit);
  let hot = null;
  hit.addEventListener('mousemove', e => {
    const r = root.getBoundingClientRect();
    const x = (e.clientX - r.left) * (W / r.width);
    let bi = 0;
    ts.forEach((t, i) => { if (Math.abs(X(t) - x) < Math.abs(X(ts[bi]) - x)) bi = i; });
    if (hot) hot.setAttribute('r', pts.length > 60 ? 2 : 3.5);
    hot = dots[bi];
    hot.setAttribute('r', 5.5);
    showTip(r.left + X(ts[bi]) * (r.width / W), r.top + Y(pts[bi][1]) * (r.height / H), `<div class="tt-date">${fmtDay(pts[bi][0], { month: 'short', day: 'numeric', year: 'numeric' })}</div><b>${fmtNum(pts[bi][1], m.decimals)} ${m.unit}</b>`);
  });
  hit.addEventListener('mouseleave', () => { hideTip(); if (hot) hot.setAttribute('r', pts.length > 60 ? 2 : 3.5); });
}

// ---------- strength ----------
const HEX = ['Chest', 'Shoulders', 'Arms', 'Core', 'Legs', 'Back']; // clockwise from the top
const MUSCLE_CHOICES = ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs', 'Core', 'Cardio', 'Other'];
const EX_METRICS = {
  weight: [['heaviest', 'Heaviest weight', 'kg', 1], ['e1rm', 'One rep max', 'kg', 1], ['best_set_volume', 'Best set volume', 'kg', 0], ['session_volume', 'Session volume', 'kg', 0], ['total_reps', 'Total reps', 'reps', 0]],
  reps: [['most_reps', 'Most reps', 'reps', 0], ['total_reps', 'Total reps', 'reps', 0], ['sets', 'Sets', 'sets', 0]],
  duration: [['best_duration', 'Best time', 's', 0], ['total_duration', 'Total time', 's', 0]],
  other: [['sets', 'Sets', 'sets', 0]],
};
const METRIC_NOTES = {
  e1rm: 'Estimated with the Epley formula from your best set of 15 reps or fewer',
  best_set_volume: 'Heaviest weight × reps in a single set',
  session_volume: 'Weight × reps summed over all working sets',
};
const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const fmtVal = (v, unit) => unit === 's' ? fmtDur(v) : unit === 'kg' ? `${fmtKg(v)} kg` : `${fmtNum(v)} ${unit}`;
const monthName = (m, month = 'long') => new Date(m + '-15T12:00:00').toLocaleDateString(undefined, { month, year: 'numeric' });

let strength = null, exShowAll = false, prShowAll = false;

async function loadStrength(b) {
  strength = await api(`/api/strength?from=${b.from}&to=${b.to}${b.prevFrom ? `&prevFrom=${b.prevFrom}&prevTo=${b.prevTo}` : ''}`);
  $('#strength').hidden = false;
  renderStrength();
}
const reloadStrength = () => { loadStrength(bounds()); loadReport(report?.month); };

async function assignMuscle(exercise, muscle) {
  await api('/api/strength/muscle', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ exercise, muscle }) });
  toast(`${exercise} → ${muscle}`);
  reloadStrength();
}

function levelHtml(l) {
  const th = l.thresholds;
  let pos;
  if (l.e1rm < th[0]) pos = (l.e1rm / th[0]) * 4;
  else {
    const i = th.findIndex((t, k) => k < 4 && l.e1rm < th[k + 1]);
    pos = i >= 0 ? (i + (l.e1rm - th[i]) / (th[i + 1] - th[i])) * 20 : 80 + Math.min(1, (l.e1rm - th[4]) / (th[4] - th[3])) * 20;
  }
  const idx = th.filter(t => l.e1rm >= t).length - 1;
  const segs = [0, 1, 2, 3, 4].map(i => `<i class="${i <= idx ? 'on' : ''}" style="${i <= idx ? `opacity:${0.45 + i * 0.14}` : ''}"></i>`).join('');
  const toNext = l.next && l.toNext > 0 ? ` · +${fmtKg(l.toNext)} kg to ${l.next}` : '';
  return `
    <div class="lv-top"><span class="nm">${esc(l.exercise)}</span><span class="lv">${l.level}</span></div>
    <div class="lv-bar">${segs}<b style="left:${Math.max(1, Math.min(99, pos))}%"></b></div>
    <div class="lv-sub"><span>Best 1RM ${fmtKg(l.e1rm)} kg${l.perHand ? ' per hand' : ''} · ${fmtDay(l.date, { month: 'short', year: 'numeric' })} · ${l.ratio.toFixed(2)}× BW</span><span>stronger than ~${l.percentile}%${toNext}</span></div>
    ${!l.recent ? '<div class="lv-recent">Not trained in the last 6 months</div>'
      : l.recent.e1rm < l.e1rm * 0.95 ? `<div class="lv-recent">Last 6 months: ${fmtKg(l.recent.e1rm)} kg · ${Math.round((l.recent.e1rm / l.e1rm) * 100)}% of best</div>` : ''}`;
}

function prItem(p, withExercise = true) {
  const li = el('li', {}, `<span class="pr-ico">★</span><div class="main"><div class="title"></div><div class="subtle"></div></div>
    <div class="right">${fmtVal(p.value, p.unit)}<div class="subtle up">+${p.unit === 's' ? fmtDur(p.value - p.previous) : fmtNum(p.value - p.previous, p.unit === 'kg' ? 1 : 0)}${p.unit === 's' ? '' : ` ${p.unit}`}</div></div>`);
  li.querySelector('.title').textContent = withExercise ? p.exercise : p.label;
  li.querySelector('.main .subtle').textContent = `${withExercise ? p.label + ' · ' : ''}${fmtDay(p.date, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  li.addEventListener('click', () => openExercise(p.exercise));
  return li;
}

function renderStrength() {
  const s = strength;
  const totalSets = Object.values(s.muscles.cur).reduce((a, n) => a + n, 0);
  $('#strength-sub').textContent = `${s.sessions} sessions · ${fmtNum(totalSets)} working sets in this period`;

  // Exercises the name rules couldn't place
  const un = $('#unassigned');
  un.hidden = !s.unassigned.length;
  un.innerHTML = s.unassigned.length ? `<b>Which muscle group?</b> ${s.unassigned.length === 1 ? 'This exercise' : 'These exercises'} couldn't be matched by name:` : '';
  for (const name of s.unassigned) {
    const row = el('div', { style: 'margin-top:6px' }, `<span></span><select><option value="">Choose…</option>${MUSCLE_CHOICES.filter(m => m !== 'Other').map(m => `<option>${m}</option>`).join('')}</select>`);
    row.querySelector('span').textContent = name;
    row.querySelector('select').addEventListener('change', e => e.target.value && assignMuscle(name, e.target.value));
    un.append(row);
  }

  drawRadar($('#radar'), s.muscles.cur, s.muscles.prev);
  $('#radar-legend').innerHTML = `<span><i style="background:var(--c-strength)"></i>This period</span>${s.muscles.prev ? '<span><i style="background:none;box-shadow:inset 0 0 0 1.5px var(--text-3)"></i>Previous period</span>' : ''}`;

  const p = s.profile;
  $('#level-sub').textContent = p.bodyweight ? `${p.sex ? p.sex.toLowerCase() + ', ' : ''}${p.age ? p.age + ' y, ' : ''}${fmtNum(p.bodyweight, 1)} kg` : '';
  const levels = $('#levels');
  levels.innerHTML = '';
  if (!p.bodyweight) levels.innerHTML = '<li class="muted">Needs a bodyweight reading in Apple Health.</li>';
  else if (!s.levels.length) levels.innerHTML = '<li class="muted">No standard lifts logged yet.</li>';
  for (const l of s.levels) {
    const li = el('li', {}, levelHtml(l));
    li.addEventListener('click', () => openExercise(l.exercise));
    levels.append(li);
  }
  $('#level-note').textContent = s.levels.length
    ? 'Approximate. Based on widely used bodyweight-ratio strength standards (Beginner→Elite ≈ stronger than 5/20/50/80/95% of lifters), scaled to your bodyweight, age and sex, using your all-time best estimated 1RM. Machine weights vary between gyms.'
    : '';

  const exList = $('#ex-list');
  exList.innerHTML = s.exercises.length ? '' : '<li class="muted">No strength sessions in this period.</li>';
  const shown = exShowAll ? s.exercises : s.exercises.slice(0, 8);
  shown.forEach((e, i) => {
    const best = e.best == null ? '' : e.kind === 'weight' ? `${fmtKg(e.best)} kg<div class="subtle">best 1RM</div>` : e.kind === 'reps' ? `${e.best} reps<div class="subtle">best set</div>` : `${fmtDur(e.best)}<div class="subtle">best</div>`;
    const li = el('li', {}, `<span class="rank">${i + 1}</span><div class="main"><div class="title"></div><div class="subtle">${e.muscle} · ${e.sets} sets · ${e.sessions}×</div></div><div class="right">${best}</div>`);
    li.querySelector('.title').textContent = e.name;
    li.append(sparkline(e.spark, 'var(--c-strength)'));
    li.addEventListener('click', () => openExercise(e.name));
    exList.append(li);
  });
  const exMore = $('#ex-more');
  exMore.hidden = s.exercises.length <= 8;
  exMore.textContent = exShowAll ? 'Show fewer' : `Show all ${s.exercises.length}`;

  const prList = $('#pr-list');
  prList.innerHTML = s.prs.length ? '' : '<li class="muted">No new records in this period.</li>';
  for (const pr of prShowAll ? s.prs : s.prs.slice(0, 8)) prList.append(prItem(pr));
  $('#pr-count').textContent = s.prs.length ? `${s.prs.length} in this period` : '';
  const prMore = $('#pr-more');
  prMore.hidden = s.prs.length <= 8;
  prMore.textContent = prShowAll ? 'Show fewer' : `Show all ${s.prs.length}`;
}
$('#ex-more').addEventListener('click', () => { exShowAll = !exShowAll; renderStrength(); });
$('#pr-more').addEventListener('click', () => { prShowAll = !prShowAll; renderStrength(); });

function drawRadar(container, cur, prev) {
  container.innerHTML = '';
  const W = container.clientWidth, H = container.clientHeight;
  if (W < 100) return;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Working sets per muscle group' });
  container.append(root);
  const cx = W / 2, cy = H / 2 + 2, R = Math.min(W / 2 - 64, H / 2 - 36);
  const max = Math.max(1, ...HEX.map(a => cur[a] || 0), ...(prev ? HEX.map(a => prev[a] || 0) : []));
  const at = (i, f) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / HEX.length; return [cx + Math.cos(a) * R * f, cy + Math.sin(a) * R * f]; };
  const poly = f => HEX.map((_, i) => at(i, typeof f === 'function' ? f(i) : f).map(n => n.toFixed(1)).join(',')).join(' ');
  for (const f of [0.25, 0.5, 0.75, 1]) root.append(svg('polygon', { class: 'ring', points: poly(f) }));
  HEX.forEach((_, i) => { const [x, y] = at(i, 1); root.append(svg('line', { class: 'spoke', x1: cx, y1: cy, x2: x, y2: y })); });
  if (prev) root.append(svg('polygon', { points: poly(i => (prev[HEX[i]] || 0) / max), fill: 'none', stroke: 'var(--text-3)', 'stroke-width': 1.5, 'stroke-dasharray': '4 3' }));
  root.append(svg('polygon', { points: poly(i => (cur[HEX[i]] || 0) / max), fill: 'var(--c-strength)', 'fill-opacity': 0.2, stroke: 'var(--c-strength)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  HEX.forEach((m, i) => {
    const [lx, ly] = at(i, 1.17);
    const anchor = Math.abs(lx - cx) < 4 ? 'middle' : lx > cx ? 'start' : 'end';
    const t = svg('text', { class: 'lbl', x: lx, y: ly - (ly < cy ? 6 : -4), 'text-anchor': anchor });
    t.textContent = m;
    const c = svg('text', { class: 'cnt', x: lx, y: ly + (ly < cy ? 8 : 18), 'text-anchor': anchor });
    c.textContent = `${cur[m] || 0} sets`;
    root.append(t, c);
    const [px, py] = at(i, (cur[m] || 0) / max);
    const dot = svg('circle', { cx: px, cy: py, r: 4.5, fill: 'var(--c-strength)', stroke: 'var(--bg)', 'stroke-width': 2 });
    const hit = svg('circle', { cx: px, cy: py, r: 14, fill: 'transparent' });
    hit.addEventListener('mouseenter', () => {
      const r = root.getBoundingClientRect();
      showTip(r.left + px * (r.width / W), r.top + py * (r.height / H), `<div class="tt-date">${m}</div><b>${cur[m] || 0} sets</b>${prev ? `<div>previous: ${prev[m] || 0}</div>` : ''}`);
    });
    hit.addEventListener('mouseleave', hideTip);
    root.append(dot, hit);
  });
}

// exercise detail
const exDlg = $('#exercise-dialog');
let exDetail = null, exMetric = null;

async function openExercise(name) {
  const d = exDetail = await api(`/api/strength/exercise?name=${encodeURIComponent(name)}`);
  $('#x-title').textContent = d.name;
  showRename(false);
  const sel = $('#x-muscle');
  sel.innerHTML = MUSCLE_CHOICES.map(m => `<option ${m === d.muscle ? 'selected' : ''}>${m}</option>`).join('');
  sel.onchange = () => assignMuscle(d.name, sel.value).then(() => (exDetail.muscle = sel.value));
  $('#x-sub').textContent = `${d.sessions} session${d.sessions === 1 ? '' : 's'} · ${fmtDay(d.first, { month: 'short', year: 'numeric' })} – ${fmtDay(d.last, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  $('#x-records').innerHTML = d.records.map(r => `<div class="stat"><div class="k">${r.label}</div><div class="v">${r.unit === 's' ? fmtDur(r.value) : fmtNum(r.value, r.unit === 'kg' && !Number.isInteger(+r.value.toFixed(1)) ? 1 : 0)}${r.unit === 's' ? '' : `<small>${r.unit}</small>`}</div><div class="d muted">${fmtDay(r.date, { month: 'short', day: 'numeric', year: 'numeric' })}</div></div>`).join('')
    + statBox('Sessions', d.sessions);

  const opts = EX_METRICS[d.kind];
  if (!opts.some(o => o[0] === exMetric)) exMetric = opts[0][0];
  const seg = $('#x-metrics');
  seg.innerHTML = opts.map(([k, label]) => `<button data-k="${k}" aria-selected="${k === exMetric}">${label}</button>`).join('');
  seg.onclick = e => {
    const k = e.target.closest('button')?.dataset.k;
    if (!k) return;
    exMetric = k;
    seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', b.dataset.k === k));
    drawExerciseChart();
  };

  $('#x-level').innerHTML = d.level ? `<div class="panel" style="margin-top:14px"><div class="panel-head"><h4>Strength level</h4><span class="muted small">vs ${d.profile.sex ? d.profile.sex.toLowerCase() + ' ' : ''}lifters at ${fmtNum(d.profile.bodyweight, 1)} kg${d.profile.age ? `, age ${d.profile.age}` : ''}</span></div>${levelHtml(d.level)}<div class="lv-scale">${['Beginner', 'Novice', 'Intermediate', 'Advanced', 'Elite'].map((n, i) => `<span>${n}<br>${fmtKg(d.level.thresholds[i])} kg</span>`).join('')}</div></div>` : '';

  const sessions = $('#x-sessions');
  sessions.innerHTML = '';
  for (const h of d.history.slice(-12).reverse()) {
    const work = h.sets_detail.filter(x => x.type !== 'warmup');
    const sets = work.map(x => x.weight_kg != null && x.reps != null ? `${fmtKg(x.weight_kg)}×${x.reps}` : x.reps != null ? `${x.reps}` : x.duration_s != null ? fmtDur(x.duration_s) : '·').join(', ');
    const li = el('li', {}, `<div class="main" style="min-width:0"><div class="title"></div><div class="subtle"></div></div><div class="right">${h.e1rm ? `${fmtKg(h.e1rm)} kg<div class="subtle">1RM</div>` : h.most_reps ? `${h.most_reps} reps` : ''}</div>`);
    li.querySelector('.title').textContent = `${fmtDay(h.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · ${h.title || ''}`;
    li.querySelector('.subtle').textContent = sets;
    sessions.append(li);
  }

  const prs = $('#x-prs');
  prs.innerHTML = d.prs.length ? '' : '<li class="muted">No records beaten yet. Your first session sets the baseline.</li>';
  for (const p of d.prs.slice(0, 30)) { const li = prItem(p, false); li.style.cursor = 'default'; li.onclick = null; prs.append(li); }
  $('#x-pr-count').textContent = d.prs.length ? `${d.prs.length} total` : '';

  if (!exDlg.open) exDlg.showModal();
  drawExerciseChart();
}

// Rename an exercise; the server remembers it so later Hevy imports use the new name too
function showRename(on) {
  $('#x-title-row').hidden = on;
  $('#x-rename-row').hidden = !on;
  if (on) {
    const input = $('#x-rename-input');
    input.value = exDetail.name;
    input.focus();
    input.select();
  }
}
async function saveRename() {
  const from = exDetail.name, to = $('#x-rename-input').value.trim();
  if (!to || to === from) return showRename(false);
  const { name } = await api('/api/strength/rename', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to }) });
  toast(`Renamed to ${name}`);
  reloadStrength();
  if ($('#workout-dialog').open && openWorkoutId) openWorkout(openWorkoutId);
  openExercise(name);
}
$('#x-rename').addEventListener('click', () => showRename(true));
$('#x-rename-cancel').addEventListener('click', () => showRename(false));
$('#x-rename-save').addEventListener('click', saveRename);
$('#x-rename-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); saveRename(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); showRename(false); }
});

function drawExerciseChart() {
  const d = exDetail;
  const [key, label, unit, decimals] = EX_METRICS[d.kind].find(o => o[0] === exMetric);
  const pts = d.history.filter(h => h[key] != null && h[key] > 0).map(h => [h.date, h[key]]);
  $('#x-metric-note').textContent = METRIC_NOTES[key] || '';
  drawTimeline($('#x-chart'), pts, { label, unit: unit === 's' ? 'sec' : unit, decimals }, 'var(--c-strength)');
}

// ---------- monthly report ----------
let report = null, latestReport = null; // latestReport feeds the overview's "This month"

async function loadReport(month) {
  const r = await api(`/api/report${month ? `?month=${month}` : ''}`);
  if (!r.months?.length) return;
  report = r;
  if (!month || month === r.months[0]) latestReport = r;
  $('#report').hidden = false;
  renderReport();
}

function renderReport() {
  const r = report;
  const prevShort = monthName(r.prevMonth, 'short');
  $('#report-month').textContent = monthName(r.month);
  const i = r.months.indexOf(r.month);
  $('#report-prev').disabled = i >= r.months.length - 1;
  $('#report-next').disabled = i <= 0;

  const t = r.totals, p = r.prevTotals;
  const tile = (k, v, prevV, unit = '', dec = 0, show = fmtNum(v, dec)) => {
    const d = delta({ agg: 'sum', better: 'up', unit, decimals: dec }, v, prevV);
    return `<div class="stat"><div class="k">${k}</div><div class="v">${show}${unit ? `<small>${unit}</small>` : ''}</div><div class="d">${d && prevV ? `${d.html} <span class="muted">vs ${prevShort}</span>` : '<span class="muted">—</span>'}</div></div>`;
  };
  $('#report-stats').innerHTML = [
    tile('Workouts', t.workouts, p.workouts),
    tile('Training time', t.hours, p.hours, 'h', 1),
    tile('Volume', t.volume, p.volume, 'kg', 0, t.volume >= 10000 ? `${fmtNum(t.volume / 1000, 1)}k` : fmtNum(t.volume)),
    tile('Sets', t.sets, p.sets),
    tile('Reps', t.reps, p.reps),
    tile('New records', t.prs, p.prs),
  ].join('');

  // calendar, Monday first
  const [y, m] = r.month.split('-').map(Number);
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  let cal = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => `<div class="dow">${d}</div>`).join('') + '<div class="day blank"></div>'.repeat(offset);
  for (let d = 1; d <= daysIn; d++) {
    const key = `${r.month}-${String(d).padStart(2, '0')}`;
    const info = r.days[key];
    const cls = info ? `${info.strength ? 'lift' : ''} ${info.other.length ? 'other' : ''}` : '';
    const title = info ? [info.strength ? 'Strength' : '', ...info.other].filter(Boolean).join(', ') : '';
    cal += `<div class="day ${cls}" title="${esc(title)}">${d}</div>`;
  }
  $('#report-cal').innerHTML = cal;
  $('#report-days').textContent = `${t.active_days} active day${t.active_days === 1 ? '' : 's'}`;
  $('#cal-legend').innerHTML = '<span><i style="background:var(--c-strength)"></i>Strength</span><span><i class="ring"></i>Other workout</span>';

  // muscle split
  const ms = [...HEX, 'Other'].filter(k => (r.muscles[k] || 0) + (r.prevMuscles[k] || 0) > 0).sort((a, b) => (r.muscles[b] || 0) - (r.muscles[a] || 0));
  const mmax = Math.max(1, ...ms.map(k => Math.max(r.muscles[k] || 0, r.prevMuscles[k] || 0)));
  $('#report-muscles').innerHTML = ms.length ? ms.map(k => `
    <div class="bar-row" title="${prevShort}: ${r.prevMuscles[k] || 0} sets"><span>${k}</span>
      <span class="track"><span class="fill" style="width:${((r.muscles[k] || 0) / mmax) * 100}%"></span><span class="prev" style="left:calc(${((r.prevMuscles[k] || 0) / mmax) * 100}% - 1px)"></span></span>
      <span class="n">${r.muscles[k] || 0}</span></div>`).join('') + `<div class="legend" style="margin-top:2px"><span><i style="background:var(--c-strength)"></i>${monthName(r.month, 'short')}</span><span><i style="width:2px;background:var(--text-2)"></i>${prevShort}</span></div>`
    : '<div class="muted small">No strength sessions this month.</div>';

  // recovery & body
  const h = r.health, ph = r.prevHealth;
  const mini = (k, v, prevV, unit, dec, better) => {
    const d = delta({ agg: 'avg', better, unit, decimals: dec }, v, prevV);
    return `<div><div class="k">${k}</div><div class="v">${fmtNum(v, dec)}<small>${unit}</small></div>${d ? `<div class="small">${d.html}</div>` : ''}</div>`;
  };
  const w = r.weight;
  $('#report-health').innerHTML = [
    h.sleep_total != null ? mini('Sleep', h.sleep_total, ph.sleep_total, 'h', 1, 'up') : '',
    h.resting_hr != null ? mini('Resting HR', h.resting_hr, ph.resting_hr, 'bpm', 0, 'down') : '',
    h.hrv != null ? mini('HRV', h.hrv, ph.hrv, 'ms', 0, 'up') : '',
    h.steps != null ? mini('Steps', h.steps, ph.steps, '', 0, 'up') : '',
    w ? `<div><div class="k">Weight</div><div class="v">${fmtNum(w.end.value, 1)}<small>kg</small></div><div class="small muted">${w.readings > 1 ? `${w.end.value >= w.start.value ? '+' : ''}${fmtNum(w.end.value - w.start.value, 1)} kg this month` : '1 reading'}</div></div>` : '',
  ].join('') || '<div class="muted small">No health data this month.</div>';

  // top exercises
  const top = $('#report-top');
  top.innerHTML = r.top.length ? '' : '<li class="muted">No strength sessions this month.</li>';
  r.top.forEach(e => {
    const change = e.best_e1rm && e.prior_best_e1rm ? e.best_e1rm - e.prior_best_e1rm : null;
    const li = el('li', { className: 'clickable' }, `<div class="main"><div class="title"></div><div class="subtle">${e.muscle} · ${e.sets} sets · ${e.sessions}×</div></div>
      <div class="right">${e.best_e1rm ? `${fmtKg(e.best_e1rm)} kg 1RM` : ''}${change != null ? `<div class="subtle ${change > 0 ? 'up' : ''}">${change > 0 ? `+${fmtKg(change)} kg, new best` : `best ever ${fmtKg(e.prior_best_e1rm)} kg`}</div>` : ''}</div>`);
    li.querySelector('.title').textContent = e.name;
    li.addEventListener('click', () => openExercise(e.name));
    top.append(li);
  });

  const prs = $('#report-prs');
  prs.innerHTML = r.prs.length ? '' : '<li class="muted">No new records this month.</li>';
  for (const pr of [...r.prs].reverse().slice(0, 10)) prs.append(prItem(pr));
  $('#report-pr-count').textContent = r.prs.length > 10 ? `10 of ${r.prs.length}` : '';
}
$('#report-prev').addEventListener('click', () => loadReport(report.months[report.months.indexOf(report.month) + 1]));
$('#report-next').addEventListener('click', () => loadReport(report.months[report.months.indexOf(report.month) - 1]));

// ---------- pages & navigation ----------
const HEALTH_PAGES = ['activity', 'heart', 'sleep', 'nutrition', 'mind'];
const PAGES = {
  home: { path: '/', title: 'Overview', eyebrow: 'Dashboard' },
  insights: { path: '/insights', title: 'Insights', eyebrow: 'Dashboard' },
  profile: { path: '/profile', title: 'Profile', eyebrow: 'You' },
  journal: { path: '/journal', title: 'Goals & journal', eyebrow: 'You' },
  explore: { path: '/explore', title: 'Explore', eyebrow: 'Dashboard' },
  records: { path: '/records', title: 'Records', eyebrow: 'Dashboard' },
  activity: { path: '/activity', title: 'Activity', eyebrow: 'Health' },
  heart: { path: '/heart', title: 'Heart', eyebrow: 'Health' },
  sleep: { path: '/sleep', title: 'Sleep', eyebrow: 'Health' },
  nutrition: { path: '/nutrition', title: 'Nutrition', eyebrow: 'Health' },
  mind: { path: '/mind', title: 'Mind', eyebrow: 'Health' },
  workouts: { path: '/workouts', title: 'Workouts', eyebrow: 'Training' },
  strength: { path: '/strength', title: 'Strength', eyebrow: 'Training' },
  reports: { path: '/reports', title: 'Monthly report', eyebrow: 'Training' },
};
// The phone app (phone-app/) is served from a folder of its site
const BASE = window.coachLocal?.base || '';
const pageFromPath = p => {
  const path = p.slice(BASE.length).replace(/\/+$/, '') || '/';
  return Object.keys(PAGES).find(k => PAGES[k].path === path) || 'home';
};
let page = pageFromPath(location.pathname);

function navigate(path, { replace = false } = {}) {
  if (BASE + path !== location.pathname) history[replace ? 'replaceState' : 'pushState']({}, '', BASE + path);
  page = pageFromPath(BASE + path);
  showPage();
  scrollTo({ top: 0 });
}
addEventListener('popstate', () => { page = pageFromPath(location.pathname); showPage(); });
// In-app links: <a href="/workouts" data-link>
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});

function applyVisibility() {
  for (const n of document.querySelectorAll('[data-pages]')) n.classList.toggle('on', n.dataset.pages.split(' ').includes(page));
}

// Shows the current page and draws whatever needs a visible container to size itself
function showPage() {
  if (!meta?.range.last) return;
  const P = PAGES[page];
  $('#page-title').textContent = P.title;
  const hour = new Date().getHours();
  $('#page-eyebrow').textContent = page === 'home' ? (hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening') : P.eyebrow;
  applyLayout();
  document.title = page === 'home' ? 'Coach' : `${P.title} · Coach`;
  applyVisibility();
  for (const a of document.querySelectorAll('.nav-link')) {
    const on = a.dataset.page === page;
    a.classList.toggle('active', on);
    if (on && innerWidth <= 900 && a.closest('#sidebar')) a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  markTab(page);
  $('#no-hevy').hidden = !!meta.lastHevy;
  if (!meta.lastHevy) { $('#strength').hidden = true; $('#report').hidden = true; }

  if (HEALTH_PAGES.includes(page)) {
    const M = metricByKey();
    if (M[focus]?.category !== page) {
      const saved = store.get(`focus:${page}`, null);
      focus = M[saved]?.category === page ? saved : meta.metrics.find(m => m.category === page)?.key || focus;
    }
    renderFocus();
    renderCards();
    renderCategorySummary();
    if (page === 'sleep') renderIgnoredNights();
    if (page === 'nutrition') renderNutrition();
  } else if (page === 'home') { renderHome(); renderReadiness(); renderHomeInsights(); renderDailyGoals(); }
  else if (page === 'explore') renderExplore();
  else if (page === 'records') renderRecords();
  else if (page === 'insights') renderInsights();
  else if (page === 'workouts') { renderWorkoutsPage(); renderConsistency(); renderTrainingLoad(); }
  else if (page === 'strength' && strength) renderStrength();
  else if (page === 'reports' && report) renderReport();
  else if (page === 'profile' && profile) renderProfileCharts();
}

function renderSidebar() {
  const has = cat => meta.metrics.some(m => m.category === cat);
  const groups = [
    [null, [{ page: 'home', label: 'Overview' }, { page: 'insights', label: 'Insights' }, { page: 'explore', label: 'Explore' }, { page: 'records', label: 'Records' }]],
    ['You', [{ page: 'profile', label: 'Profile', color: catColor('body') }, { page: 'journal', label: 'Goals & journal' }]],
    ['Health', HEALTH_PAGES.filter(has).map(c => ({ page: c, label: PAGES[c].title, color: catColor(c), count: meta.metrics.filter(m => m.category === c).length }))],
    ['Training', [
      { page: 'workouts', label: 'Workouts', count: meta.workouts || '' },
      { page: 'strength', label: 'Strength', color: 'var(--c-strength)' },
      { page: 'reports', label: 'Monthly report' },
    ]],
  ];
  const nav = $('#sidebar');
  nav.innerHTML = '';
  for (const [title, items] of groups) {
    if (title) nav.append(el('div', { className: 'nav-group', textContent: title }));
    for (const it of items) {
      const a = el('a', { className: 'nav-link', href: PAGES[it.page].path });
      a.dataset.page = it.page;
      a.dataset.link = '';
      if (it.color) a.style.setProperty('--k', it.color);
      a.innerHTML = `${navIcon(it.page)}<span></span>${it.count ? `<span class="count">${it.count}</span>` : ''}`;
      a.children[1].textContent = it.label;
      nav.append(a);
    }
  }
  renderTabs();
}

function renderStatus() {
  const parts = [];
  if (meta.range.days) parts.push(`${meta.range.days.toLocaleString()} days of data`);
  const last = [meta.lastSync, meta.lastGarmin, meta.lastExport].filter(Boolean).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (last) parts.push(`updated ${ago(last.at)}${meta.lastSync === last ? ' via sync' : meta.lastGarmin === last ? ' from Garmin' : ''}`);
  $('#status').textContent = parts.join(' · ') || 'No data yet';
}

async function loadRange() {
  const b = bounds();
  document.querySelectorAll('#ranges button').forEach(x => x.setAttribute('aria-selected', x.dataset.range === range));
  $('#custom-range').hidden = range !== 'custom';
  if (range === 'custom') { $('#cr-from').value = b.from; $('#cr-to').value = b.to; }
  $('#period').textContent = `${fmtDay(b.from, { month: 'short', day: 'numeric', year: 'numeric' })} – ${fmtDay(b.to, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  const [{ series: all }, ws, entries] = await Promise.all([
    api(`/api/daily?from=${b.prevFrom || b.from}&to=${b.to}`),
    api(`/api/workouts?from=${b.prevFrom || b.from}&to=${b.to}`),
    api('/api/journal?limit=5000'),
  ]);
  journal = entries;
  series = {}; prev = {};
  for (const [k, pts] of Object.entries(all)) {
    series[k] = pts.filter(p => p[0] >= b.from);
    prev[k] = b.prevFrom ? pts.filter(p => p[0] <= b.prevTo) : [];
  }
  workouts = ws.filter(w => w.date >= b.from);
  prevWorkouts = b.prevFrom ? ws.filter(w => w.date <= b.prevTo) : [];
  if (meta.lastHevy) await loadStrength(b);
  showPage();
}

async function load() {
  meta = await api('/api/meta');
  applyDevice();
  renderStatus();
  const hasData = !!meta.range.last;
  $('#empty').hidden = hasData;
  $('#dash').hidden = !hasData;
  if (!hasData) return;
  allWorkouts = null; insightsCache = null; // recomputed from the fresh data
  resetPageCaches();
  renderSidebar();
  await Promise.all([loadProfile(), meta.lastHevy ? loadReport() : null]);
  await loadRange();
  renderJournal();
  $('#export-dir').textContent = meta.exportDir;
  $('#dl-strength').hidden = !meta.lastHevy;
}

// ---------- interactions ----------
function setRange(r) {
  if (!r || r === range || !meta?.range.last) return;
  range = r;
  store.set('range', range);
  loadRange();
}
$('#ranges').addEventListener('click', e => setRange(e.target.closest('button')?.dataset.range));
$('#custom-range').addEventListener('submit', e => {
  e.preventDefault();
  store.set('customFrom', $('#cr-from').value);
  store.set('customTo', $('#cr-to').value);
  loadRange();
});

// Charts are sized and coloured when drawn, so redraw after the look changes
addEventListener('appearance', () => requestAnimationFrame(showPage));

let resizeT;
addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    if (meta?.range.last) HEALTH_PAGES.includes(page) ? renderFocus() : ['explore', 'home'].includes(page) && showPage();
    if (strength) drawRadar($('#radar'), strength.muscles.cur, strength.muscles.prev);
    if ($('#workout-dialog').open && workoutSeries.length) { drawLanes(); wdMap?.invalidateSize(); }
  }, 120);
});

// goals
api('/api/goals').then(g => ($('#goals').value = g.text || ''));
let goalsT;
const saveGoals = async () => {
  await api('/api/goals', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: $('#goals').value }) });
  $('#goals-saved').textContent = 'Saved';
  setTimeout(() => ($('#goals-saved').textContent = ''), 1500);
};
$('#goals').addEventListener('input', () => { clearTimeout(goalsT); goalsT = setTimeout(saveGoals, 800); });

// journal
const JOURNAL_TAGS = ['Travel', 'Sick', 'Injury', 'Stress', 'Holiday', 'Rest', 'Diet change'];
let journalTag = null, journalEditing = null; // id of the entry being edited

function renderJournalTags() {
  $('#journal-tags').innerHTML = JOURNAL_TAGS.map(t => `<button type="button" class="chip${t === journalTag ? ' on' : ''}" data-tag="${t}">${t}</button>`).join('');
}
$('#journal-tags').addEventListener('click', e => {
  const t = e.target.closest('[data-tag]')?.dataset.tag;
  if (!t) return;
  journalTag = journalTag === t ? null : t;
  renderJournalTags();
});

function syncJournalSpan() {
  const s = $('#journal-date').value, en = $('#journal-end').value;
  $('#journal-end').min = s;
  const days = s && en && en >= s ? Math.round((Date.parse(en) - Date.parse(s)) / 864e5) + 1 : 1;
  $('#journal-span').textContent = days > 1 ? `${days} days` : '';
}
$('#journal-date').addEventListener('change', () => {
  if ($('#journal-end').value && $('#journal-end').value < $('#journal-date').value) $('#journal-end').value = '';
  syncJournalSpan();
});
$('#journal-end').addEventListener('change', syncJournalSpan);

function resetJournalForm() {
  journalEditing = null;
  journalTag = null;
  $('#journal-date').value = new Date().toLocaleDateString('sv');
  $('#journal-end').value = '';
  $('#journal-text').value = '';
  $('#journal-save').textContent = 'Save';
  $('#journal-cancel').hidden = true;
  renderJournalTags();
  syncJournalSpan();
}
function editJournal(e) {
  journalEditing = e.id;
  journalTag = e.tag;
  $('#journal-date').value = e.start;
  $('#journal-end').value = e.end !== e.start ? e.end : '';
  $('#journal-text').value = e.text;
  $('#journal-save').textContent = 'Update';
  $('#journal-cancel').hidden = false;
  renderJournalTags();
  syncJournalSpan();
  $('#journal-text').focus();
}
$('#journal-cancel').addEventListener('click', resetJournalForm);

$('#journal-form').addEventListener('submit', async e => {
  e.preventDefault();
  const start = $('#journal-date').value, end = $('#journal-end').value || start, text = $('#journal-text').value.trim();
  if (!start || (!text && !journalTag)) return toast('Add a note or pick a tag');
  if (end < start) return toast('The end date is before the start');
  const body = JSON.stringify({ start, end, tag: journalTag, text });
  const opts = { method: journalEditing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body };
  await api(journalEditing ? `/api/journal/${journalEditing}` : '/api/journal', opts);
  toast(journalEditing ? 'Entry updated' : 'Journal saved');
  resetJournalForm();
  renderJournal();
});
resetJournalForm();

// import
const importDlg = $('#import-dialog');
const openImport = () => { $('#progress').hidden = true; importDlg.showModal(); $('#garmin-form').dataset.open = ''; loadGarmin(); };
$('#btn-import').addEventListener('click', openImport);
$('#btn-import-empty').addEventListener('click', openImport);
if (window.coachLocal) $('#file').removeAttribute('accept'); // iOS greys out .fit and .db files otherwise
$('#file').addEventListener('change', e => {
  if (e.target.files.length) uploadFiles(e.target.files);
  e.target.value = '';
});
const drop = $('#drop');
['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, () => drop.classList.remove('over')));
drop.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files); });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (files?.length && !importDlg.open) { openImport(); uploadFiles(files); }
});

// Garmin Connect: shows the connection and follows a running sync
const GARMIN_STEPS = { daily: 'daily summaries', steps: 'steps', sleep: 'sleep', hrv: 'HRV', stress: 'stress', battery: 'Body Battery', vo2: 'VO₂ max', weight: 'weight', activities: 'activities', recordings: 'heart rate and routes' };
let garminTimer = null, garminWasRunning = false;
function showGarmin(g) {
  const replacing = $('#garmin-form').dataset.open === '1';
  $('#garmin-form').hidden = g.connected && !replacing;
  $('#garmin-actions').hidden = !g.connected || replacing;
  $('#garmin-sync').disabled = $('#garmin-disconnect').disabled = g.running;
  let text = '';
  if (g.running) {
    const p = g.progress;
    text = `Syncing ${GARMIN_STEPS[p?.step] || ''}${p?.of ? ` ${p.at} of ${p.of}` : ''}… ${(p?.values || 0).toLocaleString()} values, ${p?.workouts || 0} workouts so far. The first sync can take several minutes.`;
  } else if (g.connected) {
    text = g.error ? `Last sync failed: ${g.error}` : g.lastSync ? `Connected. Synced ${ago(g.lastSync)}, and again every 3 hours while Coach is running.` : 'Connected.';
    if (!g.error && g.result?.waiting) text += ` Heart rate and routes for ${g.result.waiting} older activities follow in the next syncs.`;
    if (!g.error && g.result?.warnings.length) text += ` Some data couldn’t be read (${g.result.warnings.slice(0, 3).join('; ')}).`;
  }
  $('#garmin-status').textContent = text;
  clearTimeout(garminTimer);
  if (g.running) garminTimer = setTimeout(loadGarmin, 1000);
  else if (garminWasRunning) load();
  garminWasRunning = g.running;
}
async function garminRequest(method, body) {
  try {
    const r = await fetch('/api/garmin', { method, body: body && JSON.stringify(body) });
    const g = await r.json();
    if (!r.ok) throw new Error(g.error);
    if (method === 'PUT') { $('#garmin-key').value = ''; $('#garmin-form').dataset.open = ''; }
    showGarmin(g);
  } catch (e) {
    $('#garmin-status').textContent = e.message;
  }
}
const loadGarmin = () => garminRequest('GET');
$('#garmin-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('#garmin-connect').disabled = true;
  $('#garmin-status').textContent = 'Checking the key with Garmin…';
  await garminRequest('PUT', { key: $('#garmin-key').value });
  $('#garmin-connect').disabled = false;
});
$('#garmin-sync').addEventListener('click', () => garminRequest('POST'));
$('#garmin-disconnect').addEventListener('click', () => garminRequest('DELETE'));
$('#garmin-newkey').addEventListener('click', () => { $('#garmin-form').dataset.open = '1'; loadGarmin().then(() => $('#garmin-key').focus()); });

function setProgress(pct, text) {
  $('#progress').hidden = false;
  $('#progress-bar').style.width = `${pct}%`;
  $('#progress-text').textContent = text;
}

function summarizeImport(s) {
  if (s.kind === 'backup') return 'backup restored';
  if (s.kind === 'hevy') return `${s.sessions} ${s.app || 'Hevy'} sessions, ${s.sets.toLocaleString()} sets`;
  if (s.kind === 'activity') return s.merged ? `${s.type} merged with an existing workout` : `${s.type} added`;
  if (s.kind === 'csv') return `${s.values.toLocaleString()} values across ${s.days} days`;
  return `${s.records.toLocaleString()} records → ${s.days} days, ${s.workouts} workouts`;
}

const showReading = (onProgress, s) => onProgress(s.total ? 40 + (s.bytes / s.total) * 58 : 60, `Reading health records… ${(s.records || 0).toLocaleString()}`);

async function uploadOne(file, onProgress) {
  if (window.coachLocal) {
    onProgress(1, 'Reading…');
    const result = await window.coachLocal.upload(file, s => showReading(onProgress, s), !!meta?.range.last);
    if (result.kind === 'backup') { // the open database was swapped, so start again
      location.reload();
      await new Promise(() => {});
    }
    return result;
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/import');
    xhr.upload.onprogress = e => e.lengthComputable && onProgress((e.loaded / e.total) * 40, `Uploading ${(e.loaded / 1e6).toFixed(0)} / ${(e.total / 1e6).toFixed(0)} MB`);
    xhr.onload = () => {
      if (xhr.status >= 300) return reject(new Error(xhr.responseText || `HTTP ${xhr.status}`));
      pollOne(onProgress).then(resolve, reject);
    };
    xhr.onerror = () => reject(new Error('can’t reach the Coach server. Run “npm start” and open http://localhost:4242'));
    onProgress(1, 'Uploading…');
    xhr.send(file);
  });
}

async function pollOne(onProgress) {
  while (true) {
    const s = await api('/api/import/status');
    if (s.state === 'running') {
      showReading(onProgress, s);
      await new Promise(r => setTimeout(r, 100));
      continue;
    }
    if (s.state === 'error') throw new Error(s.error);
    if (s.state === 'done') return s;
    await new Promise(r => setTimeout(r, 100));
  }
}

let uploading = false;
async function uploadFiles(fileList) {
  if (uploading) return;
  const files = Array.from(fileList);
  if (!files.length) return;
  uploading = true;
  const total = files.length;
  const summaries = [];
  const errors = [];
  try {
    for (let i = 0; i < total; i++) {
      const file = files[i];
      const prefix = total > 1 ? `[${i + 1}/${total}] ${file.name}: ` : '';
      const scale = pct => ((i + pct / 100) / total) * 100;
      try {
        const result = await uploadOne(file, (pct, msg) => setProgress(scale(pct), `${prefix}${msg}`));
        summaries.push(summarizeImport(result));
      } catch (err) {
        errors.push(`${file.name}: ${err.message}`);
      }
    }
    if (summaries.length) await load();
    if (errors.length) {
      const ok = summaries.length ? `Imported ${summaries.length}/${total}. ` : '';
      setProgress(summaries.length ? 100 : 0, `${ok}Failed: ${errors.join('; ')}`);
    } else {
      setProgress(100, `Done · ${summaries.join(' · ')}`);
      setTimeout(() => importDlg.close(), total > 1 ? 1800 : 1400);
    }
  } finally {
    uploading = false;
  }
}

// Claude export
const claudeDlg = $('#claude-dialog');
let markdown = '';
async function loadSummary() {
  const days = $('#claude-days').value;
  markdown = await fetch(`/api/export/summary.md?dailyDays=${days}`).then(r => r.text());
  $('#claude-preview').textContent = markdown;
  $('#claude-size').textContent = `${markdown.length.toLocaleString()} chars · ~${Math.round(markdown.length / 3.5 / 1000)}k tokens`;
  $('#dl-md').href = `/api/export/summary.md?dailyDays=${days}&download=1`;
}
$('#btn-claude').addEventListener('click', () => { claudeDlg.showModal(); loadSummary(); });
$('#claude-days').addEventListener('change', loadSummary);

const PREAMBLE = 'You are my personal health and fitness coach. Below is a log exported from my health data (Markdown tables; definitions are at the top, my goals and journal notes are included).';
const PROMPTS = {
  checkin: ['General check-in', `Please:
1. Summarise how I'm trending over the last 30 and 90 days compared with before.
2. Point out anything notable or concerning — sleep, recovery (resting HR, HRV), activity consistency, body composition.
3. Relate it to my goals and journal notes.
4. Suggest 2–3 concrete focus areas for the next two weeks.`],
  week: ['Weekly review', `Review my last 7 days against my usual. What went well, what slipped, and what is the one change that would matter most next week?`],
  plan: ['Plan my next training week', `Plan my next 7 days of training from my recent volume, muscle split, records, readiness and goals. Give days, exercises, sets, reps and target loads, and say when to back off.`],
  sleep: ['Improve my sleep', `Analyse my sleep: duration, stages, consistency, and how training, weekdays and journal events affect it. Suggest a few experiments I can run for two weeks and how to judge them.`],
  body: ['Body composition & nutrition', `Look at my weight and body composition trend, calories, protein and energy burn. Am I on track for my goals? Suggest realistic daily targets and say what data is too thin to rely on.`],
  none: ['No prompt (data only)', ''],
};
const coachPrompt = () => {
  const [, ask] = PROMPTS[$('#claude-prompt').value] || PROMPTS.checkin;
  return ask ? `${PREAMBLE}\n\n${ask}\nAsk me questions if anything is ambiguous rather than guessing.\n\n---\n\n` : '';
};
$('#claude-prompt').innerHTML = Object.entries(PROMPTS).map(([k, [label]]) => `<option value="${k}">${label}</option>`).join('');
async function copy(text, msg) {
  // Safari only offers the clipboard API on https and localhost, so a phone on Wi-Fi needs the older way
  if (navigator.clipboard) await navigator.clipboard.writeText(text);
  else {
    const t = el('textarea', { value: text, readOnly: true, className: 'copy-source' });
    claudeDlg.append(t);
    t.select();
    t.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    t.remove();
    if (!ok) return toast('Couldn’t copy. Download summary.md instead');
  }
  toast(msg);
}
$('#copy-md').addEventListener('click', () => copy(markdown, 'Summary copied'));
$('#copy-prompt').addEventListener('click', () => copy(coachPrompt() + markdown, 'Copied with coach prompt'));

export { $, el, esc, api, download, svg, fmtNum, fmtDay, addDays, showTip, hideTip, toast, store, meta, page, range, PAGES, navigate, setRange, setFocus, showPage, openWorkout, niceTicks, catColor, loadRange };

initShell();
initPhone();
initPages();
load().catch(e => {
  const offline = !window.coachLocal && (location.protocol === 'file:' || e instanceof TypeError);
  $('#status').textContent = offline ? 'Server not running. Run “npm start”, then open http://localhost:4242' : `Error: ${e.message}`;
  $('#empty').hidden = false;
});
