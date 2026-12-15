import { AREAS, AREA_BY_KEY } from '../core/areas.js';
import { DATASETS } from '../core/datasets.js';
import { resample } from '../core/frame.js';
import { localToUtc, tzOffset, DAY, fmtLocal, fmtRange } from '../core/time.js';
import { PANELS, buildPanel, setPinned, isCompact, baseOption } from './charts.js';
import { renderHero } from './hero.js';
import { orderIds, csvWide, csvRows, csvStyle, CSV_KEY } from './export.js';
import { initAnomalyPanel } from './anomaly.js';
import { PowerMap } from './map3d.js';
import { THEME, initTheme, setTheme } from './theme.js';
import { enhanceSelect, ddOpenIn } from './dropdown.js';
import { openRangePicker, rangePickerOpen } from './rangepicker.js';
import { Snapshot, loadSettings, makeLoader } from './sources.js';
import { esc, el, download, fmtNum } from './format.js';
import * as views from './views.js';

// ---------------- state ----------------
const today = new Date();
const iso = d => d.toISOString().slice(0, 10);
const addDays = (s, k) => iso(new Date(Date.parse(s) + k * DAY));

export const state = {
  zone: 'DE_LU',
  from: addDays(iso(today), -14),
  to: addDays(iso(today), -1),
  res: 'hour',
  unit: 'MWh',
  tz: 'zone',
  tab: 'explorer',
  panels: new Set(PANELS.filter(p => p.on).map(p => p.id)),
  opts: { group: true, imports: true, sched: false, fcst: true },
};

export const app = {
  settings: loadSettings(),
  snapshot: new Snapshot(),
  loader: null,
  frame: null, // currently loaded explorer frame
  charts: [],
  map: null, // 3D map (three.js), created on first render
  step: 1, // workflow: 1 demand vs supply only, 2 the other charts around the chosen moment, 3 export
  moment: null, // the hour picked in step 1 (pinned)
  exportOff: new Set(), // charts left out of the step 3 export
};

export const EXAMPLES = [
  { label: 'DE dunkelflaute, 2–8 Nov 2024', zone: 'DE_LU', from: '2024-11-02', to: '2024-11-08' },
  { label: 'DE dunkelflaute and price spike, 10–14 Dec 2024', zone: 'DE_LU', from: '2024-12-09', to: '2024-12-14' },
  { label: 'Iberian blackout, 28 Apr 2025', zone: 'ES', from: '2025-04-26', to: '2025-04-30' },
  { label: 'DE record negative prices, early Jul 2023', zone: 'DE_LU', from: '2023-06-30', to: '2023-07-04' },
  { label: 'Gas crisis price peak, late Aug 2022 (FR)', zone: 'FR', from: '2022-08-22', to: '2022-08-31' },
  { label: 'January 2017 cold spell (FR)', zone: 'FR', from: '2017-01-16', to: '2017-01-27' },
];

// ---------------- helpers ----------------
const $ = id => document.getElementById(id);

export function displayTz(zone = state.zone) {
  return state.tz === 'zone' ? AREA_BY_KEY[zone]?.tz ?? 'Europe/Brussels' : state.tz;
}

const areaName = z => AREA_BY_KEY[z]?.label ?? z;

export function rangeUtc(zone = state.zone) {
  const tz = displayTz(zone);
  const [y1, m1, d1] = state.from.split('-').map(Number);
  const [y2, m2, d2] = state.to.split('-').map(Number);
  const start = localToUtc(tz, Date.UTC(y1, m1 - 1, d1));
  const end = localToUtc(tz, Date.UTC(y2, m2 - 1, d2 + 1));
  return { start, end, tz };
}

export function levelUnit() {
  return state.unit === 'TWh' ? 'TWh' : 'GWh';
}

export function resampleFor(frame, ids, zone = state.zone) {
  const tz = displayTz(zone);
  const R = resample(frame, ids ?? [...frame.cols.keys()], { res: state.res, tz, unit: state.unit, levelUnit: levelUnit() });
  R.res = state.res;
  R.xMin = R.t[0];
  R.xMax = frame.end + tzOffset(tz, frame.end - 1);
  R.tz = tz;
  return R;
}

export function message(kind, html, details) {
  // don't stack identical messages
  for (const m of $('messages').children) if (m.dataset.key === kind + html) return m;
  const icon = { warn: '⚠️', error: '⛔', info: 'ℹ️' }[kind] ?? '';
  const box = el(`<div class="msg ${kind}"><span class="msg-icon" aria-hidden="true">${icon}</span><div>${html}${details?.length ? `<details><summary>Technical details (${details.length})</summary>${details.map(d => esc(d)).join('<br>')}</details>` : ''}</div><button class="x" title="Dismiss" aria-label="Dismiss">✕</button></div>`);
  box.dataset.key = kind + html;
  box.querySelector('.x').onclick = () => box.remove();
  box.querySelectorAll('[data-goto]').forEach(a => { a.onclick = e => { e.preventDefault(); document.querySelector(`#tabs [data-tab=${a.dataset.goto}]`)?.click(); }; });
  $('messages').appendChild(box);
  return box;
}
export function clearMessages() { $('messages').innerHTML = ''; }

export function sourceBadge() {
  const b = $('sourceBadge');
  const s = app.settings;
  const live = s.relayUrl && s.token && s.mode !== 'snapshot';
  const snap = app.snapshot.summary();
  const parts = [];
  if (snap) parts.push(`Daily copy · ${snap.areas.length} zones${snap.encrypted ? (snap.unlocked ? ' 🔓' : ' 🔒') : ''}`);
  parts.push(live ? 'Live ✓' : 'Live: off');
  b.textContent = parts.join(' · ');
  b.classList.toggle('live', !!live);
  b.title = `Where data comes from. Daily copy: data GitHub downloads every night${snap?.encrypted ? (snap.unlocked ? ' (private part unlocked)' : ' (private part locked: enter the passphrase in Setup)') : ''}. Live: fetched on demand from ENTSO-E with your token${live ? '' : ' (not set up)'}.`;
}

export function rebuildLoader() {
  const old = app.loader;
  app.loader = makeLoader(app.settings, app.snapshot);
  if (old) app.loader.mem = old.mem; // keep in-memory chunks
  sourceBadge();
}

// ---------------- URL hash ----------------
function writeHash() {
  const p = new URLSearchParams({
    zone: state.zone, from: state.from, to: state.to, res: state.res, unit: state.unit, tz: state.tz, tab: state.tab,
    panels: [...state.panels].join(','), o: Object.entries(state.opts).filter(([, v]) => v).map(([k]) => k).join(','),
  });
  history.replaceState(history.state, '', '#' + p);
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('zone') && AREA_BY_KEY[p.get('zone')]) state.zone = p.get('zone');
  for (const k of ['from', 'to']) if (/^\d{4}-\d\d-\d\d$/.test(p.get(k) || '')) state[k] = p.get(k);
  if (p.get('res')) state.res = p.get('res');
  if (p.get('unit')) state.unit = p.get('unit');
  if (p.get('tz')) state.tz = p.get('tz');
  if (p.get('tab')) state.tab = p.get('tab');
  if (p.has('panels')) state.panels = new Set(p.get('panels').split(',').filter(Boolean));
  if (p.has('o')) {
    const on = new Set(p.get('o').split(','));
    for (const k of Object.keys(state.opts)) state.opts[k] = on.has(k);
  }
}

// ---------------- sidebar ----------------
function initSidebar() {
  const zone = $('zone');
  const groups = [...new Set(AREAS.map(a => a.group))];
  zone.innerHTML = groups.map(g => `<optgroup label="${g}">${AREAS.filter(a => a.group === g).map(a => `<option value="${a.key}">${esc(a.label)}</option>`).join('')}</optgroup>`).join('');
  $('example').innerHTML += EXAMPLES.map((e, i) => `<option value="${i}">${esc(e.label)}</option>`).join('');

  zone.onchange = () => { state.zone = zone.value; changed(true); };
  $('preset').querySelectorAll('[data-preset]').forEach(b => { b.onclick = () => {
    const v = b.dataset.preset;
    const r = presetRange(v);
    if (!r) return;
    [state.from, state.to] = r;
    if (v === 'lastYear' || v === '12m' || v === 'ytd') { if (state.res === '15min' || state.res === 'hour') state.res = 'day'; }
    changed(true);
  }; });
  // the mouse wheel scrolls the page, also over charts (ECharts would swallow it); Ctrl + wheel still zooms
  document.addEventListener('wheel', e => {
    if (!e.ctrlKey && e.target.closest?.('[_echarts_instance_]')) e.stopPropagation();
  }, { capture: true, passive: true });
  // desktop: the side panel slides in when the pointer reaches the left edge; 📌 keeps it open (remembered)
  const setPinned = on => {
    document.body.classList.toggle('sidebar-pinned', on);
    for (const id of ['sidebarCollapse', 'sbPin']) { $(id).setAttribute('aria-pressed', String(on)); $(id).title = on ? 'Unpin: the panel hides and opens when you point at the left edge' : 'Pin the panel open'; }
    $('sbPin').querySelector('.sb-pin-t').textContent = on ? 'Pinned' : 'Pin';
    localStorage.setItem('entsoe-sidebar-pinned', on ? '1' : '');
  };
  setPinned(localStorage.getItem('entsoe-sidebar-pinned') === '1');
  const togglePin = () => {
    const on = !document.body.classList.contains('sidebar-pinned');
    // the page slides to its new place with the panel (measured before and after, animated with a transform only)
    const main = document.querySelector('main'); const x0 = main.getBoundingClientRect().left;
    setPinned(on);
    const dx = x0 - main.getBoundingClientRect().left;
    if (dx && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      main.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
    document.body.classList.remove('sidebar-peek');
    // unpinned: the panel slides away now, even with the pointer still on it (until the pointer leaves)
    document.body.classList.toggle('sidebar-suppress', !on);
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); // charts and map take the new width (the page no longer animates it)
  };
  $('sidebarCollapse').onclick = togglePin;
  $('sbPin').onclick = togglePin;
  let peekTimer = 0;
  const peek = on => {
    clearTimeout(peekTimer);
    if (on) { if (!document.body.classList.contains('sidebar-suppress')) document.body.classList.add('sidebar-peek'); }
    else peekTimer = setTimeout(() => {
      const f = document.activeElement;
      if (($('sidebar').contains(f) && f.matches('select, input')) || ddOpenIn($('sidebar')) || rangePickerOpen()) return; // a list or the calendar is open
      document.body.classList.remove('sidebar-peek');
    }, 380);
  };
  $('sbHandle').onmouseenter = () => peek(true);
  $('sidebar').onmouseenter = () => peek(true);
  $('sidebar').onmouseleave = () => { document.body.classList.remove('sidebar-suppress'); peek(false); };
  $('sidebar').addEventListener('focusin', () => peek(true));
  $('sidebar').addEventListener('change', e => { if (e.target.matches('select')) { e.target.blur(); if (!$('sidebar').matches(':hover')) peek(false); } });
  // wide screens: the key figures sit at the top of the column on the right of the map
  const wide = matchMedia('(min-width: 901px)');
  const placeHero = () => {
    const hero = $('hero'); const side = document.querySelector('#mapBox .map-side');
    const strip = document.querySelector('#mapBox .strip-card'); const stage = document.querySelector('#mapBox .map-stage');
    if (!hero || !side) return;
    if (wide.matches) {
      // key figures, then the price over the period (the hour scrubber), then the summary cards
      if (hero.parentElement !== side) side.prepend(hero);
      if (strip && strip.parentElement !== side) hero.after(strip);
    } else {
      if (hero.parentElement === side) $('mapBox').before(hero);
      if (strip && strip.parentElement === side) stage.after(strip);
    }
    if (app.frame) renderCurrent(); // the charts switch between window rows and the plain page
  };
  placeHero();
  wide.addEventListener('change', placeHero);
  // wide screens: the charts are the main view; the map is one click away (remembered)
  // (narrow screens: the charts simply follow the map)
  const setPage = on => {
    for (const b of document.querySelectorAll('#viewBar [data-view]')) b.setAttribute('aria-selected', String((b.dataset.view === 'charts') === on));
    if (on === document.body.classList.contains('charts-page')) return;
    document.body.classList.toggle('charts-page', on);
    if (app.strip && !app.strip.isDisposed?.()) app.strip.group = on ? 'strip' : 'explorer'; // a hidden strip would misplace the shared cursor
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); // charts and map take their new size
  };
  document.querySelectorAll('#viewBar [data-view]').forEach(b => {
    b.onclick = () => { const on = b.dataset.view === 'charts'; localStorage.setItem('entsoe-view', on ? 'charts' : 'map'); setPage(on); };
  });
  setPage(localStorage.getItem('entsoe-view') !== 'map');
  // export: every chart shown, for the zoomed range, in the chosen number format
  $('csvFmt').value = csvStyle();
  $('csvFmt').onchange = () => { localStorage.setItem(CSV_KEY, $('csvFmt').value); const d = $('dlStyle'); if (d) d.value = $('csvFmt').value; };
  $('exportRange').onclick = exportRange;
  app.anomalies = initAnomalyPanel({
    btn: $('anomBtn'), panel: $('anomPanel'), getR: () => app.R, jump: i => jumpTo(app.R.t[i]),
    csv: (rows, name) => download(`${state.zone}_${name}_${state.from}_${state.to}.csv`, csvRows(rows, csvStyle()), 'text/csv;charset=utf-8'),
  });
  $('findSel').onchange = () => { const k = $('findSel').value; if (!k) return; $('findSel').value = ''; $('findSel').dispatchEvent(new Event('change')); findMoment(k); };
  $('sidebarToggle').onclick = () => {
    const open = !document.body.classList.contains('sidebar-open');
    document.body.classList.toggle('sidebar-open', open);
    $('sidebarToggle').setAttribute('aria-expanded', String(open));
  };
  // the period opens a calendar: click the first day, then the last
  const pickRange = btn => openRangePicker(btn, {
    from: state.from, to: state.to, min: '2015-01-01', max: addDays(iso(today), 1),
    onPick: (from, to) => { Object.assign(state, { from, to }); changed(true); },
    onClose: () => { if (!$('sidebar').matches(':hover')) peek(false); },
  });
  $('periodNow').onclick = () => pickRange($('periodNow'));
  $('pbNow').onclick = () => pickRange($('pbNow'));
  $('customBtn').onclick = () => pickRange($('periodNow'));
  $('displayOpts').open = localStorage.getItem('entsoe-display-open') === '1';
  $('displayOpts').ontoggle = () => localStorage.setItem('entsoe-display-open', $('displayOpts').open ? '1' : '');
  $('example').onchange = () => {
    const e = EXAMPLES[$('example').value]; $('example').value = '';
    if (!e) return;
    Object.assign(state, { zone: e.zone, from: e.from, to: e.to });
    if (state.res !== '15min') state.res = 'hour';
    changed(true);
  };
  document.querySelectorAll('[data-shift]').forEach(b => {
    b.onclick = () => {
      const len = Math.round((Date.parse(state.to) - Date.parse(state.from)) / DAY) + 1;
      const k = Number(b.dataset.shift) * len;
      state.from = addDays(state.from, k); state.to = addDays(state.to, k);
      changed(true);
    };
  });
  for (const [id, key] of [['res', 'res'], ['unit', 'unit']]) {
    $(id).querySelectorAll('button').forEach(b => { b.onclick = () => { state[key] = b.dataset.v; changed(false); }; });
  }
  $('tz').onchange = () => { state.tz = $('tz').value; changed(true); };
  $('loadBtn').onclick = () => { document.body.classList.remove('sidebar-open'); $('sidebarToggle').setAttribute('aria-expanded', 'false'); loadExplorer('refresh'); };
}

function presetRange(v) {
  const t = iso(today); const y = today.getUTCFullYear(); const m = today.getUTCMonth();
  return {
    '7d': [addDays(t, -7), addDays(t, -1)], '30d': [addDays(t, -30), addDays(t, -1)],
    thisMonth: [iso(new Date(Date.UTC(y, m, 1))), t], lastMonth: [iso(new Date(Date.UTC(y, m - 1, 1))), iso(new Date(Date.UTC(y, m, 0)))],
    ytd: [`${y}-01-01`, addDays(t, -1)], lastYear: [`${y - 1}-01-01`, `${y - 1}-12-31`], '12m': [addDays(t, -365), addDays(t, -1)],
  }[v];
}

const fmtDay = s => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// Small "?" bubbles: make them reachable by keyboard and tap.
// One floating tooltip for every "?" bubble: never clipped by cards, never wider than the screen,
// and on touch screens a tap opens/closes it.
function initHelpTips() {
  const tip = document.createElement('div');
  tip.className = 'help-tip'; tip.id = 'helpTip'; tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  let cur = null;
  const show = h => {
    cur = h;
    tip.textContent = h.dataset.help;
    tip.classList.add('on');
    const r = h.getBoundingClientRect();
    const w = Math.min(280, window.innerWidth - 16);
    tip.style.width = w + 'px';
    const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    const below = r.bottom + 8 + tip.offsetHeight < window.innerHeight;
    tip.style.left = left + 'px';
    tip.style.top = (below ? r.bottom + 8 : r.top - 8 - tip.offsetHeight) + 'px';
  };
  const hide = () => { cur = null; tip.classList.remove('on'); };
  const target = e => e.target.closest?.('.help[data-help]');
  document.addEventListener('pointerover', e => { if (e.pointerType === 'mouse') { const h = target(e); if (h) show(h); } });
  document.addEventListener('pointerout', e => { if (e.pointerType === 'mouse' && target(e)) hide(); });
  document.addEventListener('focusin', e => { const h = target(e); if (h) show(h); });
  document.addEventListener('focusout', e => { if (target(e)) hide(); });
  document.addEventListener('click', e => { const h = target(e); if (h) { e.preventDefault(); if (cur === h) hide(); else show(h); } else if (cur) hide(); });
  window.addEventListener('scroll', hide, { passive: true });
}

function initHelp(root = document) {
  root.querySelectorAll('.help:not([tabindex])').forEach(h => { h.tabIndex = 0; h.setAttribute('role', 'note'); h.setAttribute('aria-label', h.dataset.help); });
}

function syncSidebar() {
  $('zone').value = state.zone;
  $('tz').value = state.tz;
  for (const id of ['res', 'unit']) $(id).querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.v === state[id]));
  let anyPreset = false;
  $('preset').querySelectorAll('[data-preset]').forEach(b => { const r = presetRange(b.dataset.preset); const on = !!r && r[0] === state.from && r[1] === state.to; anyPreset ||= on; b.classList.toggle('active', on); });
  $('customBtn').classList.toggle('active', !anyPreset);
  const days = Math.round((Date.parse(state.to) - Date.parse(state.from)) / DAY) + 1;
  $('periodLen').textContent = `${days} day${days === 1 ? '' : 's'}`;
  $('periodTxt').textContent = fmtRange(Date.parse(state.from), Date.parse(state.to));
  $('pbTxt').textContent = $('periodTxt').textContent; $('pbLen').textContent = $('periodLen').textContent;
  const resTxt = { '15min': '15 min', hour: 'Hour', day: 'Day', week: 'Week', month: 'Month' }[state.res] ?? state.res;
  $('displaySum').textContent = `${resTxt} · ${state.unit} · ${state.tz === 'zone' ? 'local time' : state.tz === 'UTC' ? 'UTC' : 'CET'}`;
  $('sidebarSummary').innerHTML = `<b>${esc(AREA_BY_KEY[state.zone]?.label ?? state.zone)}</b> · ${fmtDay(state.from)} → ${fmtDay(state.to)}`;
  const note = AREA_BY_KEY[state.zone]?.note;
  $('zoneNote').textContent = note || '';
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + state.tab));
  $('sidebar').style.opacity = state.tab === 'settings' ? 0.55 : 1;
  document.body.classList.toggle('app-explorer', state.tab === 'explorer');
}

let loadTimer = null;
function changed(needsData) {
  if (state.from > state.to) [state.from, state.to] = [state.to, state.from];
  syncSidebar();
  writeHash();
  if (needsData) {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => loadExplorer(false), 350);
  } else {
    renderCurrent();
  }
}

// ---------------- explorer ----------------
export function neededDatasets() {
  const ds = new Set();
  for (const p of PANELS) if (state.panels.has(p.id)) p.datasets(state.opts).forEach(d => ds.add(d));
  ds.add('load'); ds.add('gen'); // step 1 of the workflow: demand vs supply
  if (state.tab === 'events' || state.tab === 'stats') ['gen', 'load', 'price', 'cap', 'flows'].forEach(d => ds.add(d));
  return [...ds];
}

function initPanels() {
  const box = $('panelChips');
  box.innerHTML = PANELS.filter(p => p.id !== 'balance').map(p => `<button class="chip" data-p="${p.id}">${p.title}</button>`).join('') +
    '<button class="chip" id="resetZoom" title="Reset zoom">⟲ Reset zoom</button>';
  box.querySelectorAll('[data-p]').forEach(b => {
    b.onclick = () => {
      const id = b.dataset.p;
      if (state.panels.has(id)) state.panels.delete(id); else state.panels.add(id);
      syncPanels(); writeHash(); loadExplorer(false);
    };
  });
  $('resetZoom').onclick = () => app.charts.forEach(c => c.dispatchAction({ type: 'dataZoom', start: 0, end: 100 }));
  for (const k of ['group', 'imports', 'sched', 'fcst']) {
    const cb = $('opt' + k[0].toUpperCase() + k.slice(1));
    cb.checked = state.opts[k];
    cb.onchange = () => { state.opts[k] = cb.checked; writeHash(); loadExplorer(false); };
  }
}
function syncPanels() {
  document.querySelectorAll('#panelChips [data-p]').forEach(b => b.classList.toggle('on', state.panels.has(b.dataset.p)));
}

let loadSeq = 0;
export async function loadExplorer(explicit) {
  const seq = ++loadSeq;
  const { start, end } = rangeUtc();
  const dsIds = neededDatasets();
  const days = (end - start) / DAY;
  const live = !!app.loader.client;
  if (!live && !app.snapshot.manifest) {
    if (explicit) message('warn', 'No data source yet: set up the relay and your API token in <b>Setup</b>, or wait for the first GitHub Actions snapshot.');
    renderCurrent();
    return;
  }
  const refresh = live && String(explicit).startsWith('refresh');
  if (refresh && days > 400 && explicit !== 'refresh-confirmed') {
    const reqs = estimateRequests(dsIds, start, end);
    const b = message('warn', `This period is ${Math.round(days)} days: up to ~${reqs} API requests if nothing is cached. <button class="linkbtn">Load anyway</button>`);
    b.querySelector('.linkbtn').onclick = () => { b.remove(); loadExplorer('refresh-confirmed'); };
    return;
  }
  const btn = $('loadBtn');
  document.body.classList.add('data-loading');
  btn.disabled = true; btn.textContent = refresh ? '↻ Updating…' : '↻ Loading…';
  app.loader.refresh = refresh;
  $('loadState').textContent = `Loading ${areaName(state.zone)}…`;
  $('progress').hidden = false;
  $('progressBar').style.width = '0%';
  const before = { ...app.loader.stats };
  try {
    const frame = await app.loader.load(state.zone, dsIds, start, end, (d, t) => {
      if (seq === loadSeq) $('progressBar').style.width = `${t ? (100 * d) / t : 100}%`;
    });
    if (seq !== loadSeq) return;
    app.frame = frame;
    clearMessages();
    const st = app.loader.stats;
    const used = ['mem', 'cache', 'snapshot', 'live'].map(k => [k, st[k] - before[k]]).filter(([, n]) => n > 0);
    const tech = `${dsIds.length} dataset(s), ${frame.cols.size} series. Chunks from ${used.map(([k, n]) => `${k === 'mem' ? 'memory' : k}: ${n}`).join(', ') || '–'}.`;
    $('loadInfo').textContent = '';
    const asked = st.live - before.live;
    $('loadState').innerHTML = `<i class="dot ok"></i>Showing <b>${esc(areaName(state.zone))}</b> · ${refresh ? (asked ? `updated from ENTSO-E (${asked} request${asked === 1 ? '' : 's'})` : 'already up to date') : asked ? `${asked} missing part${asked === 1 ? '' : 's'} fetched` : 'saved data'}`;
    $('loadState').title = tech;
    if (frame.errors?.length) message('error', `Some data could not be loaded (${frame.errors.length}).`, frame.errors);
    if (frame.missing?.length) message('warn', `<b>Some charts are empty because they need an access key.</b> Without one, only the openly published data (cross-border flows and imbalance) can be shown. Add your ENTSO-E token or the snapshot passphrase in <a href="#" data-goto="settings">Setup</a> to see prices, generation and demand.`, frame.missing);
    const warn = frame.warnings.filter(w => !/no matching data/i.test(w));
    const stale = warn.filter(w => /live update failed/.test(w));
    const slow = warn.filter(w => !stale.includes(w) && /timed out|did not answer|busy|No answer from the relay|HTTP 5\d\d/i.test(w));
    const other = warn.filter(w => !stale.includes(w) && !slow.includes(w));
    if (stale.length) message('info', `ENTSO-E didn't respond for ${stale.length} part(s) of this period, so older saved data is shown there.`, stale);
    if (slow.length) message('warn', `${slow.length} request(s) got no answer from ENTSO-E (its servers are slow or overloaded right now). Those series are blank; try <b>↻ Update</b> (left) again later.`, slow);
    if (other.length) message('info', `${other.length} request(s) returned an error from ENTSO-E (often a border or item with no published data).`, other);
    renderCurrent();
  } catch (e) {
    if (seq !== loadSeq) return;
    message('error', esc(e.message) + (e.status === 401 ? ' Check the token in <b>Setup</b>.' : ''));
    $('loadState').innerHTML = '<i class="dot bad"></i>Could not load: see the message above';
  } finally {
    app.loader.refresh = false;
    if (seq === loadSeq) {
      document.body.classList.remove('data-loading');
      btn.disabled = false; btn.textContent = '↻ Update';
      setTimeout(() => { $('progress').hidden = true; }, 400);
    }
  }
}

function estimateRequests(dsIds, start, end) {
  const months = Math.ceil((end - start) / (30 * DAY));
  const nb = (AREA_BY_KEY[state.zone]?.neighbours.length ?? 0) * 2;
  return dsIds.reduce((s, d) => s + (DATASETS[d].perBorder ? nb : d === 'load' ? 2 : 1) * (DATASETS[d].chunking === 'year' ? Math.ceil(months / 12) : months), 0);
}

export function renderCurrent() {
  if (state.tab === 'explorer') renderExplorer();
  else views.render(state.tab);
}

const wideMq = matchMedia('(min-width: 901px)');
/** A chart as a slim row of the charts window: the unit is in its title, the time axis only under the last row. */
function fitRow(o, last) {
  o.grid = { ...o.grid, top: 8, bottom: last ? 24 : 6, left: 58, right: 156 }; // same margins on every row, so the times line up
  o.xAxis = { ...o.xAxis, axisLabel: { ...o.xAxis.axisLabel, show: last, fontSize: 10.5 }, axisTick: { ...o.xAxis.axisTick, show: last } };
  o.yAxis = { ...o.yAxis, name: '', splitNumber: 2, axisLabel: { ...o.yAxis.axisLabel, fontSize: 10 } };
  if (o.legend && o.legend.show !== false) o.legend = { ...o.legend, top: 2, bottom: 2, itemGap: 3, itemHeight: 8, itemWidth: 10, pageIconSize: 8, textStyle: { ...o.legend.textStyle, fontSize: 10.5, width: 124 } };
}

function renderExplorer() {
  const host = $('charts');
  app.charts.forEach(c => c.dispose());
  app.charts = [];
  host.innerHTML = '';
  const frame = app.frame;
  $('explorerEmpty').hidden = !!frame;
  $('hero').hidden = true;
  $('chartsHead').hidden = true;
  $('chartsDock').hidden = true;
  if (!frame) { $('mapBox').hidden = true; return; }
  if (frame.area !== state.zone) { $('explorerEmpty').hidden = false; $('mapBox').hidden = true; return; }
  $('chartsHead').hidden = false;
  $('chartsDock').hidden = false;
  const R = resampleFor(frame);
  renderHero($('hero'), frame, R, displayTz());
  const tzL = displayTz(); const loc = t => t + tzOffset(tzL, t);
  const periodTxt = fmtRange(loc(frame.start), loc(frame.end - 1));
  const opts = { ...state.opts };
  const built = [];
  document.body.dataset.step = app.step;
  for (const p of PANELS) {
    // step 1: demand vs supply alone; then it stays on top of the charts chosen with the chips
    if (p.id === 'balance' || app.step === 1 || !state.panels.has(p.id)) continue;
    const b = buildPanel(p.id, R, frame, opts);
    built.push({ p, b });
  }
  { const pb = PANELS.find(p => p.id === 'balance'); built.unshift({ p: pb, b: buildPanel('balance', R, frame, opts) }); }
  const lastIdx = built.map(x => !!x.b).lastIndexOf(true);
  const empty = built.filter(x => !x.b).map(x => x.p);
  const compact = isCompact();
  const win = wideMq.matches && document.body.classList.contains('app-explorer');
  built.forEach(({ p, b }, i) => {
    if (!b) return;
    const box = el(`<div class="chartbox" data-p="${p.id}" style="--panel:${p.color}"><h4><span class="ttl">${p.title}</span><span class="help" data-help="${esc(p.help)}">?</span><span class="sub" title="${esc(b.sub)}">${esc(b.sub)}</span><span class="when">${esc(periodTxt)}</span><span class="tools"><button data-a="csv" title="Download this panel as CSV">CSV</button><button data-a="png" title="Save as image">PNG</button></span></h4><div class="chart"></div></div>`);
    host.appendChild(box);
    const chartEl = box.querySelector('.chart');
    const extra = compact ? 40 : 0;
    chartEl.style.height = `${(p.id === 'gen' ? 340 : 260) + extra}px`;
    box.classList.toggle('last', i === lastIdx);
    if (win) fitRow(b.option, i === lastIdx); // the charts window: one shared time axis, under the last chart
    else if (i === lastIdx) { chartEl.style.height = `${(p.id === 'gen' ? 380 : 300) + extra}px`; b.option = buildPanel(p.id, R, frame, { ...opts, slider: true }).option; }
    const chart = echarts.init(chartEl, null, { renderer: 'canvas' });
    chart.group = 'explorer';
    chart.setOption(b.option);
    chart.dispatchAction({ type: 'takeGlobalCursor', key: 'dataZoomSelect', dataZoomSelectActive: true });
    app.charts.push(chart);
    box.querySelector('[data-a=csv]').onclick = () => panelCsv(p.title, R, b.ids);
    box.querySelector('[data-a=png]').onclick = () => {
      const a = document.createElement('a');
      a.href = chart.getDataURL({ pixelRatio: 2, backgroundColor: THEME.bg });
      a.download = `${state.zone}_${p.id}_${state.from}_${state.to}.png`;
      a.click();
    };
  });
  app.R = R; app.exportIds = built.flatMap(x => x.b?.ids ?? []);
  app.panelIds = built.filter(x => x.b).map(x => ({ id: x.p.id, title: x.p.title, ids: x.b.ids }));
  if (win) requestAnimationFrame(() => app.charts.forEach(c => c.resize())); // rows share the height: size each chart once all are in
  zoomInfo();
  app.anomalies?.refresh(); // new data: search again if the panel is open
  renderMap(frame, R, opts);
  loadChoro(frame, R);
  if (empty.length) {
    const why = !app.loader.client && frame.missing?.length
      ? ` These need an access key: add it in <a href="#" data-goto="settings">Setup</a>.`
      : ' ENTSO-E has published nothing for them in this zone and period.';
    const n = el(`<div class="nodata"><span class="nodata-icon" aria-hidden="true">∅</span><div><b>No data for:</b> ${empty.map(p => esc(p.title)).join(', ')}.${why}</div></div>`);
    n.querySelectorAll('[data-goto]').forEach(a => { a.onclick = e => { e.preventDefault(); document.querySelector(`#tabs [data-tab=${a.dataset.goto}]`)?.click(); }; });
    host.appendChild(n);
  }
  initHelp(host);
  // the new figures rise in, one after another
  {
    const items = [...$('hero').children, ...document.querySelectorAll('#mapBox .hud-card, #mapBox .strip-card'), ...host.querySelectorAll('.chartbox')];
    items.forEach((n, k) => n.style.setProperty('--i', Math.min(k, 10)));
    document.body.classList.remove('fresh'); void document.body.offsetWidth; document.body.classList.add('fresh');
    clearTimeout(renderExplorer.t); renderExplorer.t = setTimeout(() => document.body.classList.remove('fresh'), 1000);
  }
  echarts.connect('explorer');
  setupPinning(R);
  if (app.moment !== null && R.t.includes(app.moment)) pin(app.moment, R); // the chosen moment stays marked
  else app.moment = null;
  updateFlow();
  // the map follows the hour under the pointer in any chart
  for (const chart of app.charts) {
    chart.on('updateAxisPointer', e => {
      const v = e.axesInfo?.find(a => a.axisDim === 'x')?.value;
      if (v !== undefined && pinnedAt === null) app.map?.setTime(v);
    });
    chart.on('dataZoom', () => { markMapHour(); zoomInfo(); });
    chart.on('finished', () => { if (!chart.__markedOnce) { chart.__markedOnce = true; markMapHour(); } });
  }
}

// ---- 3D map + its own time strip, aligned with the charts (same grid margins and time axis) ----
function renderMap(frame, R, opts) {
  const box = $('mapBox');
  if (typeof WebGLRenderingContext === 'undefined') { box.hidden = true; return; }
  if (!app.map) {
    app.map = new PowerMap(box, {
      onSelectZone: key => { state.zone = key; changed(true); },
      onTimeChange: t => showTimeInCharts(t),
      onIndex: t => markMapHour(t),
      onPlay: () => { if (pinnedAt !== null) unpin(); }, // playing moves the hour: a pinned hour would disagree
    });
    app.map.ready.catch(() => { box.hidden = true; app.map = null; });
  }
  box.hidden = false;
  const stripEl = box.querySelector('.map-strip');
  const priceId = R.cols.price ? 'price' : Object.keys(R.cols).find(id => id.startsWith('price:'));
  const sid = priceId ?? (R.cols['netflow:total'] ? 'netflow:total' : R.cols.load ? 'load' : null);
  if (sid) {
    const b = buildStrip(R, sid);
    const strip = echarts.init(stripEl, null, { renderer: 'canvas' });
    strip.group = document.body.classList.contains('charts-page') ? 'strip' : 'explorer'; // linked to the charts only while the map is shown
    app.strip = strip;
    strip.setOption(b);
    strip.dispatchAction({ type: 'takeGlobalCursor', key: 'dataZoomSelect', dataZoomSelectActive: true });
    app.charts.unshift(strip);
  }
  app.map.update(frame, R, opts).catch(e => { console.warn('3D map unavailable:', e); box.hidden = true; });
}

// ---- colour every country on the map by an indicator (price, renewable share, net imports) ----
const CHORO_IDS = ['price', 'share:res', 'gen:res', 'gen:total', 'netflow:total'];
let choroToken = 0;
async function loadChoro(frame, R) {
  const my = ++choroToken;
  const map = app.map; if (!map) return;
  const pick = Rz => { const ids = Object.keys(Rz.cols); return ids.length ? Rz : null; };
  const idsOf = f => [...f.cols.keys(), 'gen:res', 'gen:total', 'share:res'].filter((id, k, a) => a.indexOf(id) === k && (CHORO_IDS.includes(id) || id.startsWith('price:')) && f.cols.has(id));
  const out = {};
  const own = resampleFor(frame, idsOf(frame));
  if (pick(own)) out[state.zone] = { R: own };
  const snapAreas = app.snapshot.summary()?.areas ?? [];
  // only zones with a saved copy (no API calls just to colour the map)
  const zones = [...new Set(snapAreas)].filter(z => z !== state.zone && AREA_BY_KEY[z]);
  const { start, end } = rangeUtc(state.zone);
  map.setChoro({ ...out }, zones.length ? `loading 0/${zones.length}` : '');
  let k = 0;
  for (const z of zones) {
    if (my !== choroToken) return;
    try {
      const f = await app.loader.load(z, ['price', 'gen', 'flows'], start, end);
      if (my !== choroToken) return;
      const Rz = resampleFor(f, idsOf(f), state.zone);
      if (pick(Rz)) out[z] = { R: Rz };
    } catch { /* zone not available: stays grey */ }
    k++;
    if (my === choroToken && app.map === map) map.setChoro({ ...out }, k < zones.length ? `loading ${k}/${zones.length}` : '');
  }
}

function buildStrip(R, id) {
  const col = R.cols[id];
  const opt = baseOption(R, { unit: col.unit, legend: false });
  opt.grid.top = 18; opt.grid.bottom = 20;
  opt.title = { text: `${col.label} · ${col.unit.replace('EUR', '€')}`, left: opt.grid.left, top: 0, textStyle: { fontSize: 10.5, fontWeight: 500, color: THEME.muted } };
  opt.yAxis.splitNumber = 2; opt.yAxis.scale = true;
  if (matchMedia('(min-width: 901px)').matches) {
    // a card in the column on the right of the map: its own small margins, a clear title, two or three round values
    Object.assign(opt.grid, { left: 40, right: 12, top: 34, bottom: 24, containLabel: false });
    Object.assign(opt.title, { left: 12, top: 8, textStyle: { fontSize: 12.5, fontWeight: 600, color: THEME.primary ?? THEME.muted } });
    opt.yAxis.splitNumber = 2; opt.yAxis.scale = false;
    opt.yAxis.axisLabel = { ...(opt.yAxis.axisLabel ?? {}), fontSize: 10, margin: 6, hideOverlap: true };
    if (opt.xAxis) opt.xAxis.axisLabel = { ...(opt.xAxis.axisLabel ?? {}), fontSize: 10, hideOverlap: true };
  }
  opt.yAxis.name = '';
  const color = id.startsWith('price') ? THEME.price : id === 'load' ? THEME.secondary : '#4f8dff';
  const data = Array.from(col.values, (v, i) => [R.t[i], Number.isNaN(v) ? null : v]);
  opt.series = [{ name: col.label, type: 'line', data, showSymbol: false, step: 'end', lineStyle: { width: 1.6, color, shadowBlur: 10, shadowColor: color }, itemStyle: { color },
    areaStyle: { origin: 'start', color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: color + '55' }, { offset: 1, color: color + '00' }]) } }];
  opt.tooltip.formatter = ps => `${fmtLocal(ps[0].value[0], R.res)} · <b>${col.label}</b> ${ps[0].value[1] === null ? '–' : ps[0].value[1].toFixed(1)} ${col.unit}`;
  return opt;
}

// The hour shown on the map is always marked on the strip and on every chart (one shared hour).
let mapHourRaf = 0;
function markMapHour(t) {
  if (t !== undefined) app.mapHour = t;
  if (mapHourRaf) return;
  mapHourRaf = requestAnimationFrame(() => {
    mapHourRaf = 0;
    const t0 = app.mapHour;
    if (t0 === undefined) return;
    for (const c of app.charts) {
      if (t0 === null) { // the map shows the whole period: no hour to mark
        if (!c.isDisposed?.()) c.setOption({ graphic: [{ id: 'maphour', type: 'group', silent: true, invisible: true, children: [] }] });
        continue;
      }
      if (c.isDisposed?.()) continue;
      let rect = null; let x = NaN;
      try {
        rect = c.getModel().getComponent('grid', 0)?.coordinateSystem?.getRect();
        x = c.convertToPixel({ xAxisIndex: 0 }, t0 + 1);
      } catch { /* chart without a time axis */ }
      const show = rect && Number.isFinite(x) && x >= rect.x - 0.5 && x <= rect.x + rect.width + 0.5;
      c.setOption({ graphic: [{
        id: 'maphour', type: 'group', silent: true, z: 60, invisible: !show,
        children: show ? [
          { type: 'line', shape: { x1: x, y1: rect.y, x2: x, y2: rect.y + rect.height }, style: { stroke: THEME.accent, lineWidth: 1.5, opacity: 0.85 } },
          { type: 'circle', shape: { cx: x, cy: rect.y, r: 3.5 }, style: { fill: THEME.accent, shadowBlur: 8, shadowColor: THEME.accent } },
        ] : [],
      }] });
    }
  });
}

// While the map plays, move the cursor of every chart to the same hour.
function showTimeInCharts(t) {
  const vis = shownCharts();
  if (pinnedAt !== null || !vis.length) return;
  const x = vis[0].convertToPixel({ xAxisIndex: 0 }, t + 1);
  for (const c of vis) c.dispatchAction({ type: 'showTip', x, y: c.getHeight() / 3 });
}

// ---- click to pin the hour line in all panels; click again in any panel to release ----
let pinnedAt = null;
function setupPinning(R) {
  pinnedAt = null;
  setPinned(false);
  showPinNote();
  for (const chart of app.charts) {
    const zr = chart.getZr();
    let down = null;
    zr.on('mousedown', e => { down = [e.offsetX, e.offsetY]; });
    // leaving a panel would hide its hour line: redraw the pinned line when that happens
    zr.on('globalout', () => { if (pinnedAt !== null) setTimeout(showPinned, 0); });
    zr.on('click', e => {
      if (down && Math.hypot(e.offsetX - down[0], e.offsetY - down[1]) > 4) return; // a drag (zoom), not a click
      if (!chart.containPixel({ gridIndex: 0 }, [e.offsetX, e.offsetY])) return; // legend, title, slider…
      const t = chart.convertFromPixel({ xAxisIndex: 0 }, e.offsetX);
      let i = 0;
      while (i + 1 < R.t.length && R.t[i + 1] <= t) i++;
      if (app.step === 1) { jumpTo(R.t[i]); return; } // step 1: the moment chosen opens step 2 around it
      if (pinnedAt !== null) { unpin(); return; }
      pin(R.t[i], R);
    });
  }
}
function showPinned() {
  if (pinnedAt === null) return;
  // aligned panels share the same x pixel for a given time
  const vis = shownCharts(); if (!vis.length) return;
  const x = vis[0].convertToPixel({ xAxisIndex: 0 }, pinnedAt + 1);
  const i = app.R?.t.indexOf(pinnedAt) ?? -1;
  for (const c of vis) {
    // by data index where the series follows the period's hours (exact even right after a zoom), else by position
    if (i >= 0 && c.getOption().series?.[0]?.data?.length === app.R.t.length) c.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: i });
    else c.dispatchAction({ type: 'showTip', x, y: c.getHeight() / 3 });
  }
}
// The pinned hour is drawn as a fixed mark line on each chart (mouse movement can't hide it).
const PIN_LINE = { symbol: 'none', silent: true, label: { show: false }, lineStyle: { color: '#3d4148', width: 1.2, type: 'dashed' } };
function setPinLine(c, t) {
  PIN_LINE.lineStyle.color = THEME.pin;
  const s0 = c.getOption().series?.[0];
  if (!s0) return;
  const ml = s0.markLine;
  if (!c.__origMarkLine) c.__origMarkLine = { data: ml?.data ?? null, base: ml ? { lineStyle: ml.lineStyle, label: ml.label, symbol: ml.symbol } : null };
  const keep = (c.__origMarkLine.data || []).map(d => ({ ...d, lineStyle: { color: '#9aa0a6', width: 1, type: 'solid' } }));
  const data = t === null ? (c.__origMarkLine.data || []) : [...keep, { xAxis: t + 1, lineStyle: PIN_LINE.lineStyle }];
  c.setOption({ series: [{ markLine: { ...(c.__origMarkLine.base || PIN_LINE), silent: true, symbol: 'none', data } }] });
}
function pin(t, R) {
  pinnedAt = t;
  setPinned(true);
  for (const c of app.charts) {
    c.setOption({ tooltip: { triggerOn: 'none', alwaysShowContent: true }, axisPointer: { triggerOn: 'none' } });
    setPinLine(c, t);
  }
  showPinned();
  app.map?.stop(); // a pinned hour stops playback, so map and charts keep agreeing
  app.map?.setTime(t);
  showPinNote(fmtLocal(t, R.res));
  app.moment = t; updateFlow();
}
function unpin() {
  pinnedAt = null;
  setPinned(false);
  for (const c of app.charts) {
    setPinLine(c, null);
    c.setOption({ tooltip: { triggerOn: 'mousemove|click', alwaysShowContent: false }, axisPointer: { triggerOn: 'mousemove|click' } });
    c.dispatchAction({ type: 'hideTip' });
  }
  showPinNote();
  app.moment = null; updateFlow();
}
function showPinNote(label) {
  const n = $('pinNote'); if (!n) return;
  n.innerHTML = label
    ? `📌 Pinned at <b>${esc(label)}</b>: values shown in every panel. Click any chart to follow the pointer again.`
    : (matchMedia('(pointer: coarse)').matches ? 'Tap a chart to read values and pin that hour in all panels' : 'Hover to read values · click a chart to pin that hour in all panels · drag to zoom');
}

/** The time range the charts show now: the zoomed part, or the whole period. */
/** The charts on screen now (the map's price strip is hidden in the charts view, the charts in the map view). */
const shownCharts = () => app.charts.filter(c => !c.isDisposed?.() && c.getDom().offsetWidth > 0 && c.getDom().closest('#chartsDock, #mapBox')?.checkVisibility?.() !== false);
function zoomExtent() {
  const R = app.R; const c = shownCharts().find(x => x !== app.strip) ?? app.charts[0];
  try { const [lo, hi] = c.getModel().getComponent('xAxis', 0).axis.scale.getExtent(); if (hi > lo) return [lo, hi, lo > R.xMin + 1 || hi < R.xMax - 1]; } catch { /* no chart yet */ }
  return [R?.xMin, R?.xMax, false];
}
let zoomRaf = 0;
function zoomInfo() {
  if (zoomRaf) return;
  zoomRaf = requestAnimationFrame(() => {
    zoomRaf = 0;
    if (!app.R || !app.charts.length) { $('zoomInfo').textContent = ''; return; }
    const [lo, hi, zoomed] = zoomExtent(); const res = app.R.res === 'month' || app.R.res === 'year' ? app.R.res : 'hour';
    $('zoomInfo').innerHTML = zoomed ? `<b>Zoom</b> ${esc(fmtLocal(lo, res))} → ${esc(fmtLocal(hi, res))} <button type="button" class="linkbtn" id="zoomAll">whole period</button>` : 'Whole period · drag on a chart to zoom';
    $('zoomAll')?.addEventListener('click', () => $('resetZoom').click());
    if (app.step === 3) updateFlow();
  });
}
/** Jump to a special moment of the period: every chart zooms on it and the hour is pinned. */
function findMoment(kind) {
  const R = app.R; if (!R || !app.charts.length) return;
  const v = id => R.cols[id]?.values;
  const load = v('load'); const gen = v('gen:total'); const price = v('price'); const imp = v('netflow:total');
  const diff = (a, b) => a && b ? a.map((x, i) => x - b[i]) : null;
  const pick = {
    loadMax: [load, 1, 'demand'], genMin: [gen, -1, 'generation'], gapMax: [diff(load, gen), 1, 'demand and generation'], gapMin: [diff(load, gen), -1, 'demand and generation'],
    priceMax: [price, 1, 'prices'], priceMin: [price, -1, 'prices'], impMax: [imp, 1, 'cross-border flows'], impMin: [imp, -1, 'cross-border flows'],
  }[kind];
  const [x, sign, what] = pick;
  let best = -1;
  if (x) for (let i = 0; i < x.length; i++) if (Number.isFinite(x[i]) && (best < 0 || sign * x[i] > sign * x[best])) best = i;
  if (best < 0) { message('info', `No ${what} data in this view: turn on the chart that shows it, or pick another period.`); return; }
  jumpTo(R.t[best]);
}
/** Zoom every chart on time t (about 3 days around it at hourly detail) and pin that hour. */
function jumpTo(t) {
  if (app.step === 1) setStep(2); // the moment opens step 2: the other charts around it
  const R = app.R; if (!R || !app.charts.length) return;
  if (!document.body.classList.contains('charts-page') && matchMedia('(min-width: 901px)').matches) document.querySelector('#viewBar [data-view=charts]')?.click();
  const step = (R.t[1] - R.t[0]) || 3600e3;
  const lo = Math.max(R.xMin, t - 36 * step); const hi = Math.min(R.xMax, t + 36 * step);
  for (const c of app.charts) c.dispatchAction({ type: 'dataZoom', startValue: lo, endValue: hi });
  // pin once every chart has redrawn the zoom (else the values shown would be those of the old view)
  let done = false; const c0 = shownCharts()[0] ?? app.charts[0];
  const go = () => { if (done) return; done = true; c0.off('finished', go); pin(t, R); zoomInfo(); };
  c0.on('finished', go); setTimeout(go, 400);
}
function exportRange() {
  const R = app.R; if (!R) return;
  const [lo, hi] = zoomExtent();
  const rows = [...R.t.keys()].filter(i => R.t[i] >= lo && R.t[i] <= hi);
  const ids = orderIds([...new Set((app.panelIds ?? []).filter(p => !app.exportOff.has(p.id)).flatMap(p => p.ids))].filter(id => R.cols[id]));
  if (!ids.length) { message('info', 'Tick at least one chart to export.'); return; }
  const day = t => new Date(t).toISOString().slice(0, 10);
  const meta = { zones: [state.zone], from: state.from, to: state.to, res: R.res, tz: R.tz };
  download(`${state.zone}_${day(R.t[rows[0]] ?? lo)}_${day(R.t[rows.at(-1)] ?? hi)}_${R.res}.csv`, csvWide([{ zone: state.zone, R, ids }], meta, csvStyle(), rows), 'text/csv;charset=utf-8');
}

// ---- the workflow: 1 demand vs supply → 2 what else happened at that moment → 3 export ----
function setStep(n) {
  if (n === app.step) return;
  const rerender = (n === 1) !== (app.step === 1); // steps 2 and 3 show the same charts
  app.step = n;
  if (rerender) renderExplorer(); else updateFlow();
}
const avgOf = a => { let s = 0, k = 0; for (const x of a) if (Number.isFinite(x)) { s += x; k++; } return k ? s / k : NaN; };
function updateFlow() {
  const bar = $('flowBar'); if (!bar) return;
  document.body.dataset.step = app.step;
  bar.querySelectorAll('[data-step]').forEach(b => { const k = +b.dataset.step; b.setAttribute('aria-current', k === app.step ? 'step' : 'false'); b.classList.toggle('done', k < app.step); });
  const R = app.R; const msg = $('flowMsg'); const act = $('flowAct');
  $('flowExport').hidden = app.step !== 3;
  if (!R) { msg.textContent = ''; act.innerHTML = ''; return; }
  msg.classList.toggle('facts', app.step === 2);
  const res = R.res === 'month' || R.res === 'year' ? R.res : 'hour';
  if (app.step === 1) {
    msg.innerHTML = '<b>Look for an unusual moment</b>: demand very high, production very low, a large red or green gap. <b>Click it on the chart</b>, or let <i>Find a moment</i> / <i>Anomalies</i> find it for you.';
    act.innerHTML = app.moment !== null ? `<button type="button" class="primary" data-go="2">See ${esc(fmtLocal(app.moment, res))} in detail →</button>` : '';
  } else if (app.step === 2) {
    const i = app.moment === null ? -1 : R.t.indexOf(app.moment);
    if (i < 0) msg.innerHTML = '<b>Click any chart</b> to pin an hour: every chart then shows its values at that hour.';
    else {
      const col = id => R.cols[id]; const val = id => col(id)?.values[i];
      const facts = [];
      const L = val('load'); const G = val('gen:total');
      if (Number.isFinite(L)) facts.push(['Demand', `${fmtNum(L, 0)} ${col('load').unit}`]);
      if (Number.isFinite(G)) facts.push(['Production', `${fmtNum(G, 0)} ${col('gen:total').unit}`]);
      if (Number.isFinite(L) && Number.isFinite(G)) facts.push([L >= G ? 'Shortfall' : 'Surplus', `${fmtNum(Math.abs(L - G), 0)} ${col('load').unit}`, L >= G ? 'bad' : 'good']);
      const P = val('price');
      if (Number.isFinite(P)) {
        const avg = avgOf(col('price').values); const d = avg ? (P - avg) / Math.abs(avg) * 100 : NaN;
        facts.push(['Price', `${fmtNum(P, 0)} ${col('price').unit}`, Number.isFinite(d) && Math.abs(d) >= 15 ? (d > 0 ? 'bad' : 'good') : '', Number.isFinite(d) ? `${d >= 0 ? '+' : '−'}${fmtNum(Math.abs(d), 0)}% vs average of the period` : '']);
      }
      const I = val('netflow:total');
      if (Number.isFinite(I)) facts.push([I >= 0 ? 'Net import' : 'Net export', `${fmtNum(Math.abs(I), 0)} ${col('netflow:total').unit}`]);
      const V = val('gen:vres');
      if (Number.isFinite(V) && Number.isFinite(L) && L > 0) facts.push(['Wind + solar', `${fmtNum(V / L * 100, 0)}% of demand`]);
      msg.innerHTML = `<b class="fm-when">📌 ${esc(fmtLocal(app.moment, res))}</b>` + facts.map(([k, v, cls, tip]) => `<span class="fm-fact ${cls || ''}"${tip ? ` title="${esc(tip)}"` : ''}><em>${esc(k)}</em> ${esc(v)}</span>`).join('');
    }
    act.innerHTML = '<button type="button" data-go="1">← Other moment</button><button type="button" class="primary" data-go="3">Export →</button>';
  } else {
    const [lo, hi, zoomed] = zoomExtent();
    const n = R.t.filter(t => t >= lo && t <= hi).length;
    msg.innerHTML = `<b>Export</b> ${esc(fmtLocal(lo, res))} → ${esc(fmtLocal(hi, res))} <span class="fm-n">${n} rows${zoomed ? ' · the range shown' : ' · whole period'}</span>${zoomed ? ' <button type="button" class="linkbtn" data-all>whole period</button>' : ''}`;
    act.innerHTML = '<button type="button" data-go="2">← Back</button>';
    $('feSets').innerHTML = (app.panelIds ?? []).map(p => `<label class="fe-set"><input type="checkbox" value="${p.id}"${app.exportOff.has(p.id) ? '' : ' checked'}> ${esc(p.title)}</label>`).join('');
    $('feSets').querySelectorAll('input').forEach(cb => { cb.onchange = () => { if (cb.checked) app.exportOff.delete(cb.value); else app.exportOff.add(cb.value); }; });
    msg.querySelector('[data-all]')?.addEventListener('click', () => $('resetZoom').click());
  }
  act.querySelectorAll('[data-go]').forEach(b => { b.onclick = () => { const k = +b.dataset.go; if (k === 2 && app.step === 1 && app.moment !== null) jumpTo(app.moment); else setStep(k); }; });
}
function initFlow() {
  document.querySelectorAll('#flowBar [data-step]').forEach(b => {
    b.onclick = () => { const k = +b.dataset.step; if (k === app.step) return; if (k > 1 && app.step === 1 && app.moment !== null) { jumpTo(app.moment); if (k === 3) setStep(3); } else setStep(k); };
  });
}

function panelCsv(title, R, ids) {
  const cols = orderIds(ids.filter(id => R.cols[id]));
  const meta = { zones: [state.zone], from: state.from, to: state.to, res: R.res, tz: R.tz };
  const style = csvStyle();
  download(`${state.zone}_${title.replace(/\W+/g, '_')}_${state.from}_${state.to}.csv`, csvWide([{ zone: state.zone, R, ids: cols }], meta, style), 'text/csv;charset=utf-8');
}

// ---------------- tabs & boot ----------------
function initTabs() {
  document.querySelectorAll('#tabs button').forEach(b => {
    b.onclick = () => {
      const changedTab = state.tab !== b.dataset.tab;
      state.tab = b.dataset.tab;
      syncSidebar(); writeHash();
      if (changedTab) window.scrollTo({ top: 0 });
      const needMore = app.frame && neededDatasets().some(d => !app.frame.loaded?.includes(d));
      if (needMore && state.tab !== 'settings' && state.tab !== 'download') loadExplorer(false); else renderCurrent();
    };
  });
}

// Re-render when crossing the narrow-screen breakpoint (legend moves under the charts).
let wasCompact = isCompact();
let rzTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(rzTimer); // charts redraw once the size settles, not on every step of a drag
  rzTimer = setTimeout(() => {
    const now = isCompact();
    if (now !== wasCompact) { wasCompact = now; renderCurrent(); return; }
    app.charts.forEach(c => c.resize()); views.resize(); markMapHour();
  }, 90);
});

function initThemeToggle() {
  document.querySelectorAll('.theme-toggle [data-theme-set]').forEach(b => {
    b.onclick = () => {
      if (document.documentElement.dataset.theme === b.dataset.themeSet) return;
      setTheme(b.dataset.themeSet);
      renderCurrent(); // charts and the 3D map pick up the new colours
    };
  });
}

async function boot() {
  initTheme();
  initThemeToggle();
  initHelpTips();
  readHash();
  initSidebar();
  initPanels();
  initFlow();
  initTabs();
  initHelp();
  syncSidebar();
  syncPanels();
  await app.snapshot.init();
  if (app.settings.passphrase) await app.snapshot.unlock(app.settings.passphrase);
  rebuildLoader();
  views.init();
  document.querySelectorAll('select').forEach(sel => enhanceSelect(sel, { flags: sel.id === 'zone' }));
  writeHash();
  if (app.loader.client || app.snapshot.manifest) loadExplorer(false);
  else {
    renderCurrent();
    message('info', 'Welcome! To load data, open <a href="#" data-goto="settings">Setup</a> and paste your own ENTSO-E API token. Without a token, only the published cross-border flows and imbalance data (CC BY 4.0) are available. If you set up a private snapshot, enter its passphrase there too.');
  }
}
boot();
