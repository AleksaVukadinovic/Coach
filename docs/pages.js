// Daily goal rings on the overview, plus the Records and Explore pages.
import { el, esc, api, svg, fmtNum, fmtDay, addDays, showTip, hideTip, toast, store, meta, openWorkout, niceTicks, catColor, loadRange } from './app.js';

const q = s => document.querySelector(s);
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const longDate = d => fmtDay(d, { month: 'short', day: 'numeric', year: 'numeric' });
const unitText = u => (u && u !== 'steps' ? ` ${u}` : '');

// Every daily series, fetched once and dropped whenever data changes
let allSeries = null;
const loadAll = async () => (allSeries ||= (await api('/api/daily')).series);
export function resetPageCaches() { allSeries = null; }

// ---------- daily goals ----------
let goalData = null;
const RING_COLORS = { steps: 'var(--c-activity)', exercise_min: 'var(--good)', active_energy: 'var(--c-heart)', sleep_total: 'var(--c-sleep)', stand_hours: 'var(--c-strength)', protein: 'var(--c-nutrition)', water: 'var(--sleep-core)', mindful_min: 'var(--c-mind)' };

function ring(value, target, color) {
  const C = 2 * Math.PI * 26, f = Math.min(1, (value || 0) / target);
  return `<svg class="ring-svg" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="26" class="ring-bg"/>
    ${f > 0 ? `<circle cx="32" cy="32" r="26" class="ring-fg" stroke="${color}" stroke-dasharray="${C * f} ${C}"/>` : ''}
    ${f >= 1 ? `<path d="m23 32.500 6 6 12-13" class="ring-tick" stroke="${color}"/>` : `<text x="32" y="36" text-anchor="middle">${Math.round(f * 100)}%</text>`}
  </svg>`;
}

export async function renderDailyGoals() {
  goalData = await api('/api/daily-goals');
  const card = q('#goals-rings-card');
  const { items, date } = goalData;
  const today = new Date().toLocaleDateString('sv');
  q('#rings-when').textContent = !date ? '' : date === today ? 'Today' : longDate(date);
  const box = q('#rings');
  box.innerHTML = '';
  if (!items.length) { box.innerHTML = '<div class="muted small">No goals set. Pick a few with “Edit goals”.</div>'; return; }
  for (const it of items) {
    const color = RING_COLORS[it.key] || 'var(--c-strength)';
    const dots = it.week.map(d => `<i class="${d.value >= it.target ? 'on' : ''}" style="--k:${color}" title="${longDate(d.date)}: ${d.value == null ? 'no data' : fmtNum(d.value, it.decimals) + unitText(it.unit)}"></i>`).join('');
    box.append(el('div', { className: 'ring-card' }, `
      ${ring(it.value, it.target, color)}
      <div class="ring-text">
        <div class="rl">${esc(it.label)}</div>
        <div class="rv"><b>${it.value == null ? '—' : fmtNum(it.value, it.decimals)}</b> / ${fmtNum(it.target, it.key === 'sleep_total' || it.key === 'water' ? 1 : 0)}${unitText(it.unit)}</div>
        <div class="dots">${dots}</div>
        <div class="muted tiny-line">${it.current ? `${it.current}-day streak` : 'No current streak'}${it.longest ? ` · best ${it.longest}` : ''}</div>
      </div>`));
  }
  card.classList.toggle('all-done', items.every(i => i.value >= i.target));
}

async function openGoalsDialog() {
  goalData ||= await api('/api/daily-goals');
  q('#dg-list').innerHTML = goalData.available.map(a => {
    const on = a.key in goalData.goals;
    return `<div class="dg-row">
      <label class="check"><input type="checkbox" data-key="${a.key}" ${on ? 'checked' : ''}> ${esc(a.label)}${a.hasData ? '' : ' <span class="muted small">(no data yet)</span>'}</label>
      <span class="with-unit"><input type="number" data-target="${a.key}" value="${goalData.goals[a.key] ?? a.fallback}" min="${a.min}" max="${a.max}" step="any" aria-label="${esc(a.label)} target"><span>${a.unit}</span></span>
    </div>`;
  }).join('');
  q('#daily-goals-dialog').showModal();
}

async function saveGoals(e) {
  e.preventDefault();
  const goals = {};
  for (const box of document.querySelectorAll('#dg-list input[type=checkbox]:checked')) goals[box.dataset.key] = Number(q(`[data-target="${box.dataset.key}"]`).value);
  try {
    await api('/api/daily-goals', json('PUT', { goals }));
    q('#daily-goals-dialog').close();
    toast('Daily goals saved');
    await renderDailyGoals();
  } catch (err) { toast(err.message); }
}

// ---------- records ----------
const bigNum = v => (v >= 1e6 ? `${fmtNum(v / 1e6, v >= 1e7 ? 1 : 2)}M` : v >= 1e4 ? `${fmtNum(v / 1e3, 1)}k` : fmtNum(v, 0));

export async function renderRecords() {
  const r = await api('/api/records');

  q('#rec-totals').innerHTML = r.totals.map(t => {
    const from = t.last ?? 0;
    const pct = t.next ? Math.max(3, ((t.value - from) / (t.next - from)) * 100) : 100;
    return `<div class="record">
      <div class="k">${t.label}</div>
      <div class="rv">${bigNum(t.value)}<small>${unitText(t.unit)}</small></div>
      <div class="medals" title="${t.reached} of ${t.total} milestones">${Array.from({ length: t.total }, (_, i) => `<i class="${i < t.reached ? 'on' : ''}"></i>`).join('')}</div>
      <div class="track"><i style="width:${pct}%"></i></div>
      <div class="muted small">${t.next ? `${bigNum(t.next - t.value)}${unitText(t.unit)} to ${bigNum(t.next)}` : 'Every milestone reached'}</div>
    </div>`;
  }).join('') || '<div class="muted small">No data yet.</div>';

  q('#rec-days').innerHTML = r.days.map(d => `<div class="record">
      <div class="k">${d.mode === 'min' ? 'Lowest' : 'Most'} · ${esc(d.label)}</div>
      <div class="rv">${fmtNum(d.value, d.decimals)}<small>${unitText(d.unit)}</small></div>
      <div class="muted small">${longDate(d.date)}</div>
      ${d.week ? `<div class="muted small">Best week: ${fmtNum(d.week.value, d.decimals)}${unitText(d.unit)} a day, from ${longDate(d.week.from)}</div>` : ''}
    </div>`).join('');

  const wk = q('#rec-workouts');
  wk.innerHTML = r.workouts.length ? '' : '<li class="muted">No workouts yet.</li>';
  for (const w of r.workouts) {
    const li = el('li', { className: 'clickable', tabIndex: 0 }, `<div><div class="title">${esc(w.label)}</div><div class="subtle">${esc(w.name)} · ${longDate(w.date)}</div></div><div class="right"><b>${fmtNum(w.value, w.decimals)}</b> ${w.unit}</div>`);
    li.addEventListener('click', () => openWorkout(w.id));
    li.addEventListener('keydown', e => e.key === 'Enter' && openWorkout(w.id));
    wk.append(li);
  }

  const st = q('#rec-streaks');
  st.innerHTML = r.streaks.length ? '' : '<li class="muted">Set daily goals on the overview to track streaks.</li>';
  for (const s of r.streaks) {
    const rate = s.total ? Math.round((s.days / s.total) * 100) : 0;
    st.append(el('li', {}, `<div><div class="title">${esc(s.label)} ≥ ${fmtNum(s.target, Number.isInteger(s.target) ? 0 : 1)}${unitText(s.unit)}</div><div class="subtle">${s.days} of ${s.total} days (${rate}%)</div></div>
      <div class="right"><b>${s.longest}</b> days best<div class="subtle">${s.current} now</div></div>`));
  }
}

// ---------- explore ----------
// Read in initPages: app.js, which owns the store, is still loading when this module is evaluated
let exA, exB, exLag, exDays, calMetric, calYear = null;

const metricOf = k => meta.metrics.find(m => m.key === k);
const options = (sel, list) => (sel.innerHTML = list.map(m => `<option value="${m.key}">${esc(m.label)}</option>`).join(''));

// Pairs of (A on a day, B `lag` days later)
function pairs(S, a, b, lag, from) {
  const B = new Map(S[b] || []);
  const out = [];
  for (const [d, v] of S[a] || []) {
    if (d < from) continue;
    const w = B.get(lag ? addDays(d, lag) : d);
    if (w != null) out.push([v, w, d]);
  }
  return out;
}

function pearson(pts) {
  const n = pts.length;
  if (n < 3) return null;
  let sx = 0, sy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; }
  const mx = sx / n, my = sy / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  if (!sxx || !syy) return null;
  return { r: sxy / Math.sqrt(sxx * syy), slope: sxy / sxx, intercept: my - (sxy / sxx) * mx };
}
const strength = r => (Math.abs(r) >= 0.5 ? 'strong' : Math.abs(r) >= 0.3 ? 'moderate' : Math.abs(r) >= 0.15 ? 'weak' : 'no real');

// Lower-case a label for mid-sentence use, leaving acronyms like HRV alone
const inSentence = s => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

const exFrom = () => (exDays === 'all' ? '0000' : addDays(meta.range.last, -Number(exDays) + 1));

function drawScatter(pts, fit, mA, mB) {
  const box = q('#ex-scatter');
  box.innerHTML = '';
  const W = box.clientWidth, H = box.clientHeight;
  if (W < 100) return;
  if (pts.length < 3) { box.innerHTML = '<div class="chart-empty">Not enough days with both measurements. Try a longer period or another pair.</div>'; return; }
  const pad = { l: 52, r: 12, t: 10, b: 42 };
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const xt = niceTicks(Math.min(...xs), Math.max(...xs), 5), yt = niceTicks(Math.min(...ys), Math.max(...ys), 4);
  const X = v => pad.l + ((v - xt[0]) / (xt.at(-1) - xt[0])) * (W - pad.l - pad.r);
  const Y = v => H - pad.b - ((v - yt[0]) / (yt.at(-1) - yt[0])) * (H - pad.t - pad.b);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${mA.label} against ${mB.label}` });
  const axis = svg('g', { class: 'axis' });
  const text = (x, y, s, anchor) => { const t = svg('text', { x, y, 'text-anchor': anchor }); t.textContent = s; axis.append(t); };
  const tick = v => (Math.abs(v) >= 10000 ? `${v / 1000}k` : fmtNum(v, Number.isInteger(v) ? 0 : 1));
  for (const v of yt) { axis.append(svg('line', { class: 'gridline', x1: pad.l, x2: W - pad.r, y1: Y(v), y2: Y(v) })); text(pad.l - 8, Y(v) + 4, tick(v), 'end'); }
  for (const v of xt) text(X(v), H - pad.b + 18, tick(v), 'middle');
  text(pad.l + (W - pad.l - pad.r) / 2, H - 6, `${mA.label} (${mA.unit})`, 'middle');
  const yl = svg('text', { transform: `translate(12 ${(H - pad.b) / 2}) rotate(-90)`, 'text-anchor': 'middle' });
  yl.textContent = `${mB.label} (${mB.unit})`;
  axis.append(yl);
  root.append(axis);
  const dots = svg('g', { fill: catColor(mB.category), 'fill-opacity': pts.length > 400 ? 0.35 : 0.6 });
  for (const [x, y] of pts) dots.append(svg('circle', { cx: X(x).toFixed(1), cy: Y(y).toFixed(1), r: 3.5 }));
  root.append(dots);
  if (fit) {
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const clamp = v => Math.max(yt[0], Math.min(yt.at(-1), v));
    root.append(svg('line', { x1: X(x0), y1: Y(clamp(fit.intercept + fit.slope * x0)), x2: X(x1), y2: Y(clamp(fit.intercept + fit.slope * x1)), stroke: 'var(--text)', 'stroke-width': 2, 'stroke-linecap': 'round' }));
  }
  const hot = svg('circle', { r: 6, fill: 'none', stroke: 'var(--text)', 'stroke-width': 2, visibility: 'hidden' });
  root.append(hot);
  root.addEventListener('mousemove', e => {
    const rect = root.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    let best = null, dist = 24 ** 2;
    for (const p of pts) { const d = (X(p[0]) - mx) ** 2 + (Y(p[1]) - my) ** 2; if (d < dist) { dist = d; best = p; } }
    if (!best) { hideTip(); hot.setAttribute('visibility', 'hidden'); return; }
    hot.setAttribute('cx', X(best[0])); hot.setAttribute('cy', Y(best[1])); hot.setAttribute('visibility', 'visible');
    showTip(rect.left + X(best[0]), rect.top + Y(best[1]), `<div class="tt-date">${longDate(best[2])}</div><div>${esc(mA.label)}: <b>${fmtNum(best[0], mA.decimals)} ${mA.unit}</b></div><div>${esc(mB.label)}: <b>${fmtNum(best[1], mB.decimals)} ${mB.unit}</b></div>`);
  });
  root.addEventListener('mouseleave', () => { hideTip(); hot.setAttribute('visibility', 'hidden'); });
  box.append(root);
}

// The most correlated pairs across different categories (same-category pairs are mostly trivially linked)
function discover(S) {
  const from = exFrom();
  // Body measurements and VO₂ max drift over months, so they "correlate" with anything else that has a trend
  const list = meta.metrics.filter(m => !m.micro && m.category !== 'body' && !['hr_max', 'hr_avg', 'sleep_core', 'sleep_in_bed', 'basal_energy', 'vo2max'].includes(m.key) && (S[m.key]?.length || 0) >= 30);
  const found = [];
  for (const a of list) for (const b of list) {
    if (a.category === b.category) continue;
    for (const lag of [0, 1]) {
      // Same-day pairs are symmetric, so only take one direction
      if (!lag && a.key > b.key) continue;
      const pts = pairs(S, a.key, b.key, lag, from);
      if (pts.length < 30) continue;
      const fit = pearson(pts);
      if (fit && Math.abs(fit.r) >= 0.2) found.push({ a, b, lag, r: fit.r, n: pts.length });
    }
  }
  found.sort((x, y) => Math.abs(y.r) - Math.abs(x.r));
  const seen = new Set();
  return found.filter(f => { const k = [f.a.key, f.b.key].sort().join(); return !seen.has(k) && seen.add(k); }).slice(0, 8);
}

function renderCompare(S) {
  const mA = metricOf(exA), mB = metricOf(exB);
  const pts = pairs(S, exA, exB, exLag, exFrom());
  const fit = pearson(pts);
  q('#ex-summary').innerHTML = fit && pts.length >= 10
    ? `<b>r = ${fit.r.toFixed(2)}</b> — ${strength(fit.r)} ${Math.abs(fit.r) >= 0.15 ? (fit.r > 0 ? 'positive' : 'negative') : ''} relationship over ${pts.length} days${Math.abs(fit.r) >= 0.15 ? `. Higher ${esc(inSentence(mA.label))} tends to go with ${fit.r > 0 ? 'higher' : 'lower'} ${esc(inSentence(mB.label))}${exLag ? ' the next day' : ''}.` : '.'}`
    : `${pts.length} days have both measurements. At least 10 are needed to say anything.`;
  drawScatter(pts, pts.length >= 10 ? fit : null, mA, mB);
}

function renderDiscover(S) {
  const ul = q('#ex-discover');
  const list = discover(S);
  ul.innerHTML = list.length ? '' : '<li class="muted">No clear relationships yet. They need at least 30 shared days.</li>';
  for (const f of list) {
    const li = el('li', { className: 'clickable', tabIndex: 0 }, `<div><div class="title">${esc(f.a.label)} → ${esc(f.b.label)}${f.lag ? ' <span class="badge">NEXT DAY</span>' : ''}</div><div class="subtle">${strength(f.r)} ${f.r > 0 ? 'positive' : 'negative'} · ${f.n} days</div></div><div class="right"><b>${f.r > 0 ? '+' : '−'}${Math.abs(f.r).toFixed(2)}</b></div>`);
    const show = () => {
      exA = f.a.key; exB = f.b.key; exLag = f.lag;
      store.set('exA', exA); store.set('exB', exB); store.set('exLag', exLag);
      syncControls();
      renderCompare(S);
      q('#ex-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    li.addEventListener('click', show);
    li.addEventListener('keydown', e => e.key === 'Enter' && show());
    ul.append(li);
  }
}

// A year of one metric, one square per day
function renderCalendar(S) {
  const m = metricOf(calMetric);
  const byDate = new Map(S[calMetric] || []);
  const years = [...new Set([...byDate.keys()].map(d => Number(d.slice(0, 4))))].sort();
  if (!years.length) { q('#cal-map').innerHTML = ''; return; }
  if (!years.includes(calYear)) calYear = years.at(-1);
  q('#cal-year').textContent = calYear;
  q('#cal-prev').disabled = calYear <= years[0];
  q('#cal-next').disabled = calYear >= years.at(-1);
  const from = `${calYear}-01-01`, to = `${calYear}-12-31`;
  const vals = [...byDate].filter(([d]) => d >= from && d <= to).map(([, v]) => v).sort((a, b) => a - b);
  // Shade by quintile within the year, so outliers don't wash out ordinary days
  const cuts = [0.2, 0.4, 0.6, 0.8].map(f => vals[Math.floor(f * (vals.length - 1))]);
  const level = v => cuts.filter(c => v > c).length;
  const OPACITY = [0.18, 0.36, 0.56, 0.78, 1];
  const color = catColor(m.category);

  const first = addDays(from, -((new Date(from + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const weeks = [];
  for (let w = first; w <= to; w = addDays(w, 7)) weeks.push(w);
  const wrap = q('#cal-map');
  const gap = 3, left = 28, top = 18;
  const cell = Math.max(10, Math.min(18, Math.floor(((wrap.parentElement.clientWidth || 700) - left) / weeks.length) - gap));
  const W = left + weeks.length * (cell + gap), H = top + 7 * (cell + gap);
  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${m.label} in ${calYear}` });
  const label = (x, y, s) => { const t = svg('text', { class: 'hm-lbl', x, y }); t.textContent = s; root.append(t); };
  ['Mon', '', 'Wed', '', 'Fri'].forEach((s, i) => s && label(0, top + i * (cell + gap) + cell - 2, s));
  let month = 0;
  weeks.forEach((w, c) => {
    for (let r = 0; r < 7; r++) {
      const d = addDays(w, r);
      if (d < from || d > to) continue;
      const mo = Number(d.slice(5, 7));
      if (mo !== month && d.slice(8) <= '07') { month = mo; label(left + c * (cell + gap), 11, fmtDay(d, { month: 'short' })); }
      const v = byDate.get(d);
      const rect = svg('rect', { class: 'day', x: left + c * (cell + gap), y: top + r * (cell + gap), width: cell, height: cell, rx: 3, fill: v == null ? 'var(--surface-2)' : color, 'fill-opacity': v == null ? 1 : OPACITY[level(v)] });
      rect.addEventListener('mouseenter', () => {
        const rr = rect.getBoundingClientRect();
        showTip(rr.left + rr.width / 2, rr.top, `<div class="tt-date">${fmtDay(d, { weekday: 'short', month: 'short', day: 'numeric' })}</div>${v == null ? 'No data' : `<b>${fmtNum(v, m.decimals)} ${m.unit}</b>`}`);
      });
      rect.addEventListener('mouseleave', hideTip);
      root.append(rect);
    }
  });
  wrap.innerHTML = '';
  wrap.append(root);
  q('#cal-scale').innerHTML = `<span>Lower</span><span class="scale">${OPACITY.map(o => `<i class="sq" style="background:${color};opacity:${o}"></i>`).join('')}</span><span>Higher</span><span class="muted" style="margin-left:auto">${vals.length} days with data</span>`;
}

function syncControls() {
  q('#ex-a').value = exA;
  q('#ex-b').value = exB;
  q('#cal-metric').value = calMetric;
  for (const b of document.querySelectorAll('#ex-lag button')) b.setAttribute('aria-selected', Number(b.dataset.v) === exLag);
  for (const b of document.querySelectorAll('#ex-days button')) b.setAttribute('aria-selected', b.dataset.v === exDays);
}

export async function renderExplore() {
  const S = await loadAll();
  const list = meta.metrics.filter(m => S[m.key]?.length);
  if (!list.length) return;
  const has = k => list.some(m => m.key === k);
  if (!has(exA)) exA = list[0].key;
  if (!has(exB)) exB = list[1]?.key ?? list[0].key;
  if (!has(calMetric)) calMetric = list[0].key;
  options(q('#ex-a'), list);
  options(q('#ex-b'), list);
  options(q('#cal-metric'), list);
  syncControls();
  renderCompare(S);
  renderDiscover(S);
  renderCalendar(S);
}

export function initPages() {
  exA = store.get('exA', 'sleep_total');
  exB = store.get('exB', 'hrv');
  exLag = Number(store.get('exLag', '0'));
  exDays = store.get('exDays', '365');
  calMetric = store.get('calMetric', 'steps');
  q('#btn-goals').addEventListener('click', openGoalsDialog);
  q('#dg-form').addEventListener('submit', saveGoals);
  const on = (sel, ev, fn) => q(sel).addEventListener(ev, async e => { await fn(e, await loadAll()); });
  on('#ex-a', 'change', (e, S) => { exA = e.target.value; store.set('exA', exA); renderCompare(S); });
  on('#ex-b', 'change', (e, S) => { exB = e.target.value; store.set('exB', exB); renderCompare(S); });
  on('#ex-lag', 'click', (e, S) => {
    const v = e.target.closest('button')?.dataset.v;
    if (v == null) return;
    exLag = Number(v); store.set('exLag', exLag); syncControls(); renderCompare(S);
  });
  on('#ex-days', 'click', (e, S) => {
    const v = e.target.closest('button')?.dataset.v;
    if (!v) return;
    exDays = v; store.set('exDays', v); syncControls(); renderCompare(S); renderDiscover(S);
  });
  on('#cal-metric', 'change', (e, S) => { calMetric = e.target.value; store.set('calMetric', calMetric); renderCalendar(S); });
  on('#cal-prev', 'click', (e, S) => { calYear--; renderCalendar(S); });
  on('#cal-next', 'click', (e, S) => { calYear++; renderCalendar(S); });
}
