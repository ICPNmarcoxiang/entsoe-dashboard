// Anomaly finder: hours where a measure crosses a threshold (a value or a percentile of the period),
// filtered by hour of day and type of day, grouped into events of consecutive hours.
import { esc } from './format.js';

const DAY = 86400000;
/** The measures one can search, built from the period's resampled table R. */
export const MEASURES = [
  { id: 'load', label: 'Demand (load)', get: R => R.cols.load },
  { id: 'gen', label: 'Generation (total)', get: R => R.cols['gen:total'] },
  { id: 'gap', label: 'Shortfall: demand − generation', get: R => diff(R.cols.load, R.cols['gen:total'], 'Shortfall (demand − generation)') },
  { id: 'residual', label: 'Residual load (demand − wind − solar)', get: R => R.cols.residual },
  { id: 'vres', label: 'Wind + solar', get: R => R.cols['gen:vres'] },
  { id: 'price', label: 'Day-ahead price', get: R => R.cols.price },
  { id: 'imp', label: 'Net import (all borders)', get: R => R.cols['netflow:total'] },
];
function diff(a, b, label) {
  if (!a || !b) return null;
  return { label, unit: a.unit, values: a.values.map((x, i) => (Number.isFinite(x) && Number.isFinite(b.values[i]) ? x - b.values[i] : NaN)) };
}

function percentile(values, p) {
  const v = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return NaN;
  const k = (v.length - 1) * p / 100; const lo = Math.floor(k);
  return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (k - lo);
}

/**
 * Search R with the settings q: {measure, dir: 'above'|'below', kind: 'value'|'pct', thr, h0, h1, days: 'all'|'wd'|'we', minLen}.
 * Returns {events: [{i0, i1, peak, n}], col, limit, hours} or {error}.
 */
export function findAnomalies(R, q) {
  const M = MEASURES.find(m => m.id === q.measure);
  const col = M?.get(R);
  if (!col) return { error: `No data for "${M?.label ?? q.measure}" in this view: turn on the chart that shows it, or pick another period or zone.` };
  const v = col.values; const sign = q.dir === 'below' ? -1 : 1;
  const limit = q.kind === 'pct' ? percentile(v, q.dir === 'below' ? 100 - q.thr : q.thr) : q.thr;
  if (!Number.isFinite(limit)) return { error: 'Enter a threshold.' };
  const hourly = R.t.length > 1 && R.t[1] - R.t[0] < DAY;
  const ok = i => {
    const x = v[i]; if (!Number.isFinite(x) || sign * (x - limit) < 0) return false;
    const d = new Date(R.t[i]); // local wall time, stored as UTC
    if (hourly) { const h = d.getUTCHours(); if (q.h0 <= q.h1 ? h < q.h0 || h > q.h1 : h < q.h0 && h > q.h1) return false; }
    const wd = d.getUTCDay(); if (q.days === 'wd' && (wd === 0 || wd === 6)) return false; if (q.days === 'we' && wd > 0 && wd < 6) return false;
    return true;
  };
  const events = []; let cur = null;
  for (let i = 0; i < v.length; i++) {
    if (ok(i)) {
      if (cur && i === cur.i1 + 1) { cur.i1 = i; if (sign * v[i] > sign * v[cur.peak]) cur.peak = i; } else { cur = { i0: i, i1: i, peak: i }; events.push(cur); }
    }
  }
  const ev = events.map(e => ({ ...e, n: e.i1 - e.i0 + 1 })).filter(e => e.n >= (q.minLen || 1));
  ev.sort((a, b) => sign * v[b.peak] - sign * v[a.peak]); // most extreme first
  return { events: ev, col, limit, hours: ev.reduce((s, e) => s + e.n, 0), hourly };
}

const fmtN = x => (Number.isFinite(x) ? Math.round(x).toLocaleString('en-US') : '–');
const fmtT = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

/** The panel: settings, a results table (click a row to jump there) and an export of the list. */
export function initAnomalyPanel({ btn, panel, getR, jump, csv }) {
  const saved = JSON.parse(localStorage.getItem('entsoe-anomaly') || 'null') ?? {};
  const q = { measure: 'gap', dir: 'above', kind: 'pct', thr: 95, h0: 0, h1: 23, days: 'all', minLen: 1, ...saved };
  panel.innerHTML = `
    <div class="an-head"><b>Find anomalies</b><span class="an-sub">hours where a measure crosses a threshold · click a result to see it in every chart</span><button type="button" class="an-x" aria-label="Close">✕</button></div>
    <div class="an-form">
      <label>Measure<select data-k="measure">${MEASURES.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('')}</select></label>
      <label>Condition<select data-k="dir"><option value="above">is above</option><option value="below">is below</option></select></label>
      <label>Threshold<span class="an-thr"><input data-k="thr" type="number" step="any"><select data-k="kind"><option value="pct">percentile of the period</option><option value="value">value (in the chart's unit)</option></select></span></label>
      <label class="an-hours">Hours of the day<span><input data-k="h0" type="number" min="0" max="23"> to <input data-k="h1" type="number" min="0" max="23"></span></label>
      <label>Days<select data-k="days"><option value="all">every day</option><option value="wd">weekdays only</option><option value="we">weekends only</option></select></label>
      <label>Lasting at least<span class="an-thr"><input data-k="minLen" type="number" min="1" step="1"> <i>steps in a row</i></span></label>
    </div>
    <div class="an-bar"><span class="an-sum" role="status"></span><button type="button" class="an-csv">Export list (CSV)</button><button type="button" class="primary an-go">Search</button></div>
    <div class="an-res"></div>`;
  const f = k => panel.querySelector(`[data-k="${k}"]`);
  for (const k of Object.keys(q)) if (f(k)) f(k).value = q[k];
  const read = () => {
    for (const k of Object.keys(q)) if (f(k)) q[k] = ['thr', 'h0', 'h1', 'minLen'].includes(k) ? Number(f(k).value) : f(k).value;
    q.h0 = Math.max(0, Math.min(23, q.h0 | 0)); q.h1 = Math.max(0, Math.min(23, q.h1 | 0)); q.minLen = Math.max(1, q.minLen | 0);
    localStorage.setItem('entsoe-anomaly', JSON.stringify(q));
  };
  let last = null;
  const run = () => {
    read();
    const R = getR(); const out = panel.querySelector('.an-res'); const sum = panel.querySelector('.an-sum');
    if (!R) { sum.textContent = 'Load a period first.'; out.innerHTML = ''; return; }
    const r = findAnomalies(R, q); last = r.error ? null : { r, R };
    if (r.error) { sum.textContent = r.error; out.innerHTML = ''; return; }
    panel.querySelector('.an-hours').hidden = !r.hourly;
    const ctx = [['price', 'Price', 'price'], ['netflow:total', 'Net import', 'imp']].filter(([id, , m]) => R.cols[id] && m !== q.measure);
    sum.innerHTML = r.events.length
      ? `<b>${r.events.length}</b> event${r.events.length === 1 ? '' : 's'} · ${r.hours} step${r.hours === 1 ? '' : 's'} · threshold ${fmtN(r.limit)} ${esc(r.col.unit)}`
      : `Nothing ${q.dir} ${fmtN(r.limit)} ${esc(r.col.unit)} with these filters.`;
    out.innerHTML = r.events.length ? `<table><thead><tr><th>Peak</th><th>Value</th><th>From → to</th><th>Steps</th>${ctx.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead><tbody>${
      r.events.slice(0, 200).map((e, k) => `<tr data-k="${k}" tabindex="0"><td>${fmtT(R.t[e.peak])}</td><td><b>${fmtN(r.col.values[e.peak])}</b> <small>${esc(r.col.unit)}</small></td><td>${fmtT(R.t[e.i0])} → ${fmtT(R.t[e.i1]).slice(11)}</td><td>${e.n}</td>${
        ctx.map(([id]) => `<td>${fmtN(R.cols[id].values[e.peak])} <small>${esc(R.cols[id].unit)}</small></td>`).join('')}</tr>`).join('')}</tbody></table>` : '';
  };
  panel.querySelector('.an-go').onclick = run;
  panel.querySelector('.an-form').addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  panel.querySelector('.an-res').onclick = e => {
    const tr = e.target.closest('tr[data-k]'); if (!tr || !last) return;
    panel.querySelectorAll('tr.on').forEach(x => x.classList.remove('on')); tr.classList.add('on');
    open(false); // the charts come into view; the list stays for the next look
    jump(last.r.events[+tr.dataset.k].peak);
  };
  panel.querySelector('.an-res').onkeydown = e => { if (e.key === 'Enter') e.target.closest('tr[data-k]')?.click(); };
  panel.querySelector('.an-csv').onclick = () => {
    if (!last) run();
    if (!last) return;
    const { r, R } = last;
    const ctx = ['price', 'netflow:total', 'load', 'gen:total'].filter(id => R.cols[id]);
    csv([['Peak (local time)', `Value [${r.col.unit}]`, 'From', 'To', 'Steps', ...ctx.map(id => `${R.cols[id].label} at peak [${R.cols[id].unit}]`)],
      ...r.events.map(e => [fmtT(R.t[e.peak]), r.col.values[e.peak], fmtT(R.t[e.i0]), fmtT(R.t[e.i1]), e.n, ...ctx.map(id => R.cols[id].values[e.peak])])], `anomalies_${q.measure}_${q.dir}`);
  };
  function open(on) { panel.hidden = !on; btn.setAttribute('aria-expanded', String(on)); if (on && !last) run(); }
  btn.onclick = () => open(panel.hidden);
  panel.querySelector('.an-x').onclick = () => open(false);
  return { refresh: () => { last = null; if (!panel.hidden) run(); } };
}
