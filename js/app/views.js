// Compare, Heatmap, Events, Statistics, Download and Setup views.
import { AREAS, AREA_BY_KEY, areaLabel } from '../core/areas.js';
import { DATASETS } from '../core/datasets.js';
import { resample, ENERGY_UNITS } from '../core/frame.js';
import { tzOffset, fmtLocal, toPeriodString, DAY, HOUR } from '../core/time.js';
import { computeStats, findDunkelflaute, findExtremes, findPriceRuns } from '../core/analysis.js';
import { PALETTE, PSR } from '../core/psr.js';
import { EntsoeClient, relayTransport } from '../core/client.js';
import { baseOption, isCompact, INK } from './charts.js';
import { alpha } from './theme.js';
import { saveSettings, idbStore } from './sources.js';
import { fmtNum, esc, download, loadScript } from './format.js';
import { state, app, displayTz, rangeUtc, resampleFor, message, rebuildLoader, sourceBadge, loadExplorer, clearMessages } from './main.js';
import { orderIds, csvWide, csvLong, workbook, defaultCsvStyle, csvStyle, CSV_KEY } from './export.js';

const $ = id => document.getElementById(id);
let cmpCharts = [];
let hmChart = null;
let statChart = null;

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const TOOLTIP = () => ({
  backgroundColor: INK.tooltipBg, borderColor: INK.tooltipBorder, borderRadius: 12, padding: [7, 10],
  textStyle: { color: INK.primary, fontSize: 11 }, extraCssText: 'box-shadow:0 12px 32px rgba(0,0,0,.28);backdrop-filter:blur(8px);',
});
const isLight = () => INK.name === 'light';

// ---------- small UI helpers ----------
const ICONS = {
  load: '<path d="M18 2 6 18h8l-2 12 12-16h-8z" transform="scale(.75)"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.8-4.8"/>',
  none: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7"/>',
  grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/>',
};
/** Friendly empty state: icon, one bold line, one plain-English line and an optional action. */
function vempty(icon, title, text, action = '') {
  return `<div class="vempty"><span class="vempty-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${ICONS[icon] ?? icon}</svg></span><b>${title}</b>${text ? `<span>${text}</span>` : ''}${action}</div>`;
}
const goExplorerBtn = '<button type="button" class="btn vbtn" data-go="explorer">Go to the Explorer</button>';
function wireGo(root) {
  root.querySelectorAll('[data-go]').forEach(b => { b.onclick = () => document.querySelector(`#tabs [data-tab=${b.dataset.go}]`)?.click(); });
}
const helpTip = text => `<span class="help" tabindex="0" role="note" aria-label="${esc(text)}" data-help="${esc(text)}">?</span>`;
const openSetupBtn = '<button type="button" class="btn vbtn" data-go="settings">Open Setup</button>';
const liveOn = () => !!(app.settings.relayUrl && app.settings.token && app.settings.mode !== 'snapshot');
const zoneTag = k => k.replace('_', '-');
const shortDay = ms => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longHour = ms => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const shortHour = ms => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const monthName = ym => { const [y, m] = String(ym).split('-').map(Number); return y && m ? new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : esc(ym); };

/**
 * Why data for these datasets would be missing without live access: zone not in the daily copy,
 * or private copy still locked. Returns {title, text, action} or null when the copy should have it.
 */
function dataCause(ds, zone = state.zone) {
  if (liveOn()) return null;
  const snap = app.snapshot.summary();
  const covered = (snap?.areas ?? []).map(zoneTag).join(', ');
  if (!snap) return { title: 'No data source set up yet', text: 'Enter your passphrase or an ENTSO-E token in Setup to load this.', action: openSetupBtn };
  const open = new Set(snap.datasets); const priv = new Set(snap.privateDatasets);
  const needs = ds.filter(d => !open.has(d));
  if (!snap.areas.includes(zone)) {
    return { title: `${esc(areaLabel(zone))} isn't in the daily copy`, text: `The copy GitHub downloads covers ${covered}. Other zones load only with live access, set up in Setup.`, action: openSetupBtn };
  }
  if (needs.some(d => priv.has(d)) && !snap.unlocked) {
    return { title: 'This needs your passphrase', text: 'Prices, demand and generation are kept encrypted in the daily copy. Enter your passphrase in Setup to unlock them, or set up live access there.', action: openSetupBtn };
  }
  if (needs.some(d => !priv.has(d))) {
    return { title: 'This is only available live', text: 'The daily copy doesn\'t include this data. Set up live access in Setup to load it.', action: openSetupBtn };
  }
  return null;
}

// Each Compare zone keeps its colour while it stays selected, whatever else is ticked or unticked.
const zoneColor = new Map();
function syncZoneColors(zones) {
  for (const z of [...zoneColor.keys()]) if (!zones.includes(z)) zoneColor.delete(z);
  for (const z of zones) {
    if (zoneColor.has(z)) continue;
    const used = new Set(zoneColor.values());
    zoneColor.set(z, PALETTE.find(c => !used.has(c)) ?? PALETTE[zoneColor.size % PALETTE.length]);
  }
}
// Readable name next to the code on a chip: "IT-NORD North", "NO-1 Norway", "DE-LU Germany–Luxembourg".
function chipName(a) {
  const l = a.label.replace(/\s*\(data[^)]*\)/, '').replace(' (country)', '');
  if (/^Italy – /.test(l)) return l.slice(8);
  const m = l.match(/^(.+) – (DK|NO|SE)\d$/);
  return m ? m[1] : l;
}

// ---------- metrics usable in Compare / Heatmap ----------
const METRICS = {
  price: { label: 'Day-ahead price', ds: ['price'] },
  load: { label: 'Actual load', ds: ['load'] },
  residual: { label: 'Residual load (demand minus wind and solar)', ds: ['load', 'gen'] },
  'gen:vres': { label: 'Wind + solar generation', ds: ['gen'] },
  'gen:wind': { label: 'Wind generation', ds: ['gen'] },
  'gen:solar': { label: 'Solar generation', ds: ['gen'] },
  'share:res': { label: 'Renewable share of generation', ds: ['gen'] },
  'cf:wind': { label: 'Wind output as % of capacity (capacity factor)', ds: ['gen', 'cap'] },
  'cf:solar': { label: 'Solar output as % of capacity (capacity factor)', ds: ['gen', 'cap'] },
  'gen:B04': { label: 'Gas generation', ds: ['gen'] },
  'gen:B14': { label: 'Nuclear generation', ds: ['gen'] },
  'gen:B05': { label: 'Hard coal generation', ds: ['gen'] },
  'gen:B02': { label: 'Lignite generation', ds: ['gen'] },
  'gen:B12': { label: 'Hydro reservoir generation', ds: ['gen'] },
  'netflow:total': { label: 'Net imports from neighbours', ds: ['flows'] },
  netpos: { label: 'Planned net exports (net position)', ds: ['netpos'] },
  'err:load': { label: 'Demand forecast error', ds: ['load'] },
  hydro: { label: 'Hydro reservoir filling', ds: ['hydro'] },
  imb: { label: 'Real-time balancing price (imbalance)', ds: ['imb'] },
};

// ---------- zone picker: chips grouped by region ----------
const GROUP_ORDER = ['CWE', 'Central', 'Italy', 'Iberia', 'Nordics', 'Baltics', 'South-East', 'Islands'];
const GROUP_NAME = { CWE: 'Western' };

function zonePicker(host, head, selected, max = 8, { colors = false } = {}) {
  const groupOf = new Map();
  for (const g of GROUP_ORDER) groupOf.set(g, []);
  for (const a of AREAS) { if (!groupOf.has(a.group)) groupOf.set(a.group, []); groupOf.get(a.group).push(a); }
  host.classList.add('zchips');
  const chip = new Map();
  for (const a of AREAS) {
    const t = document.createElement('template');
    t.innerHTML = `<label class="zchip" data-z="${a.key}" title="${esc(a.label)}"><input type="checkbox" value="${a.key}" ${selected.includes(a.key) ? 'checked' : ''}><i class="zdot" aria-hidden="true"></i><b>${zoneTag(a.key)}</b><span class="zn">${esc(chipName(a))}</span></label>`;
    chip.set(a.key, t.content.firstElementChild);
  }
  // Zones without data (no live access, not in the daily copy) go under a collapsed "Other zones",
  // so the list starts with what will actually load. Chips are moved, not rebuilt: ticks survive.
  let layoutKey = null;
  const groupsHtml = keys => {
    const frag = document.createDocumentFragment();
    for (const [g, list] of groupOf) {
      const here = list.filter(a => keys.has(a.key));
      if (!here.length) continue;
      const box = document.createElement('div');
      box.className = 'zgroup';
      box.innerHTML = `<span class="zg-name">${esc(GROUP_NAME[g] ?? g)}</span><div class="zg-chips"></div>`;
      here.forEach(a => box.lastElementChild.appendChild(chip.get(a.key)));
      frag.appendChild(box);
    }
    return frag;
  };
  const layout = covered => {
    const key = covered ? [...covered].sort().join() : 'all';
    if (key === layoutKey) return;
    layoutKey = key;
    const wasOpen = host.querySelector('details.zmore')?.open ?? false;
    const main = new Set(); const rest = new Set();
    for (const a of AREAS) (!covered || covered.has(a.key) || chip.get(a.key).querySelector('input').checked ? main : rest).add(a.key);
    host.replaceChildren(groupsHtml(main));
    if (rest.size) {
      const d = document.createElement('details');
      d.className = 'zmore';
      d.open = wasOpen;
      d.innerHTML = `<summary>Other zones <span>${rest.size} more · need live access</span></summary>`;
      d.appendChild(groupsHtml(rest));
      host.appendChild(d);
    }
  };
  const base = head.textContent.trim();
  head.innerHTML = `<span class="ph-title">${esc(base)}</span> <span class="count"></span> <button type="button" class="linkbtn">Clear</button>`;
  const note = document.createElement('div');
  note.className = 'picknote';
  host.after(note);
  const warn = document.createElement('div');
  warn.className = 'pickwarn';
  warn.setAttribute('role', 'status');
  note.after(warn);
  const refresh = () => {
    // without live access only the zones in the daily copy have data: fold the others away
    const snap = app.snapshot.summary();
    const covered = !liveOn() && snap ? new Set(snap.areas) : null;
    layout(covered);
    const boxes = [...host.querySelectorAll('input')];
    const on = boxes.filter(i => i.checked).map(i => i.value);
    if (colors) syncZoneColors(on);
    const k = on.length;
    boxes.forEach(i => {
      const l = i.parentElement;
      l.classList.toggle('on', i.checked);
      l.style.removeProperty('--zc');
      if (i.checked && colors) l.style.setProperty('--zc', zoneColor.get(i.value));
    });
    head.querySelector('.count').textContent = `${k} of ${max} selected`;
    host.querySelectorAll('.zchip').forEach(l => {
      const off = !!covered && !covered.has(l.dataset.z);
      l.classList.toggle('faded', off);
      l.title = AREA_BY_KEY[l.dataset.z].label + (off ? ' · not in the daily copy: needs live access (Setup)' : '');
    });
    note.innerHTML = covered
      ? `Only ${[...covered].map(zoneTag).join(', ')} are in the daily copy. Other zones load only with live access: see <a href="#" data-go="settings">Setup</a>.${snap.encrypted && !snap.unlocked ? ' Prices, demand and generation also need your passphrase.' : ''}`
      : '';
    wireGo(note);
    const more = host.querySelector('details.zmore > summary span');
    if (more) {
      const ticked = host.querySelectorAll('details.zmore input:checked').length;
      more.textContent = `${host.querySelectorAll('details.zmore .zchip').length} more · need live access${ticked ? ` · ${ticked} ticked` : ''}`;
    }
  };
  head.querySelector('.linkbtn').onclick = e => {
    e.preventDefault();
    host.querySelectorAll('input:checked').forEach(i => { i.checked = false; });
    warn.textContent = '';
    refresh();
  };
  host.addEventListener('change', e => {
    const n = host.querySelectorAll('input:checked').length;
    if (n > max) {
      e.target.checked = false;
      warn.textContent = `Up to ${max} zones at a time: untick one first.`;
    } else warn.textContent = '';
    refresh();
  });
  refresh();
  const get = () => [...host.querySelectorAll('input:checked')].map(i => i.value);
  get.refresh = refresh;
  return get;
}

let getCmpZones; let getDlZones;
let cmpLayout = 'overlay';

export function init() {
  $('cmpMetric').innerHTML = Object.entries(METRICS).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('');
  $('hmMetric').innerHTML = $('cmpMetric').innerHTML;
  getCmpZones = zonePicker($('cmpZones'), $('cmpZonesHead'), [state.zone], 8, { colors: true });
  getDlZones = zonePicker($('dlZones'), $('dlZonesHead'), [state.zone], 20);
  $('dlStyle').value = csvStyle();
  $('cmpLoad').onclick = runCompare;
  $('cmpLayout').querySelectorAll('button').forEach(b => {
    b.onclick = () => {
      cmpLayout = b.dataset.v;
      $('cmpLayout').querySelectorAll('button').forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      if (cmpLast) drawCompare(cmpLast);
    };
  });
  $('hmMetric').onchange = renderHeatmap;
  $('dfRun').onclick = runDunkelflaute;
  $('exRun').onclick = runExtremes;
  $('nrRun').onclick = runPriceRuns;
  const open = new Set(app.snapshot.summary()?.datasets ?? []);
  $('dlDatasets').innerHTML = Object.entries(DATASETS).map(([k, d]) => `<label class="ds"><input type="checkbox" value="${k}" ${['gen', 'load', 'price'].includes(k) ? 'checked' : ''}><span class="ds-txt"><span class="ds-name">${esc(d.label)}</span><span class="ds-art">ENTSO-E ${esc(d.article)}${open.has(k) ? ' · <b class="tag-open">open data</b>' : ''}</span></span></label>`).join('');
  $('dlRun').onclick = runDownload;
  initSettings();
}

export function render(tab) {
  if (tab === 'heatmap') renderHeatmap();
  if (tab === 'stats') renderStats();
  if (tab === 'events') eventsReady();
  if (tab === 'settings') renderSnapInfo();
  if (tab === 'compare') { getCmpZones.refresh(); if (cmpLast) drawCompare(cmpLast); }
  if (tab === 'download') { getDlZones.refresh(); renderAvailability(); }
}

export function resize() {
  [...cmpCharts, hmChart, statChart].forEach(c => c?.resize());
}

const NEED_LOAD = () => vempty('load', 'No data loaded yet', 'Pick a zone and a period on the left: the data loads by itself. This tab then works on what the Explorer loaded.', goExplorerBtn);

function needFrame(outId) {
  if (!app.frame || app.frame.area !== state.zone) {
    if (outId) { $(outId).innerHTML = NEED_LOAD(); wireGo($(outId)); }
    return null;
  }
  return app.frame;
}

// ---------------- Compare ----------------
let cmpLast = null;
async function runCompare() {
  const zones = getCmpZones();
  const metric = $('cmpMetric').value;
  if (!zones.length) return message('warn', 'Pick at least one zone.');
  const btn = $('cmpLoad');
  btn.disabled = true;
  const frames = [];
  try {
    for (let k = 0; k < zones.length; k++) {
      btn.textContent = `Loading ${k + 1}/${zones.length}…`;
      const { start, end } = rangeUtc(zones[0]);
      frames.push(await app.loader.load(zones[k], METRICS[metric].ds, start, end));
    }
  } catch (e) {
    message('error', `Couldn't load ${esc(areaLabel(zones[frames.length] ?? zones[0]))} for the comparison. Check your connection and try again in a moment.`, [e.message]);
  } finally {
    btn.disabled = false; btn.textContent = 'Compare';
  }
  cmpLast = { zones, metric, frames, colors: zones.map((z, k) => zoneColor.get(z) ?? PALETTE[k % PALETTE.length]) };
  drawCompare(cmpLast);
}

// Glowing line (same recipe as the Explorer's main panels), optional gradient area under it.
function glowLine(name, data, color, { area = 0, step = 'end' } = {}) {
  const glow = isLight() ? { shadowBlur: 6, shadowColor: alpha(color, 0.35) } : { shadowBlur: 12, shadowColor: alpha(color, 0.7) };
  return {
    name, type: 'line', step, showSymbol: false, data, connectNulls: false, emphasis: { disabled: true },
    lineStyle: { width: 2, color, ...glow }, itemStyle: { color },
    ...(area ? { areaStyle: { origin: 'start', color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: alpha(color, area) }, { offset: 1, color: alpha(color, 0) }]) } } : {}),
  };
}

function drawCompare({ zones, metric, frames, colors }) {
  const COL = k => colors?.[k] ?? PALETTE[k % PALETTE.length];
  cmpCharts.forEach(c => c.dispose());
  cmpCharts = [];
  const host = $('cmpCharts');
  host.innerHTML = '';
  const tz = displayTz(zones[0]);
  const Rs = frames.map(f => resampleFor(f, [metric], zones[0]));
  const any = Rs.find(R => R.cols[metric]);
  const missing = zones.filter((z, k) => !Rs[k]?.cols[metric]);
  const causes = missing.map(z => dataCause(METRICS[metric].ds, z));
  const notInCopy = missing.filter((z, k) => causes[k] && !app.snapshot.summary()?.areas.includes(z));
  const locked = missing.filter((z, k) => causes[k] && !notInCopy.includes(z));
  const plain = missing.filter((z, k) => !causes[k]);
  const names = list => list.map(z => `<b>${esc(areaLabel(z))}</b>`).join(', ');
  const missingNote = [
    notInCopy.length && `No data for ${names(notInCopy)}: ${notInCopy.length > 1 ? 'they aren\'t' : 'it isn\'t'} in the daily copy (only ${(app.snapshot.summary()?.areas ?? []).map(zoneTag).join(', ')}). Other zones need live access, see <a href="#" data-go="settings">Setup</a>.`,
    locked.length && `${names(locked)}: ${causes[missing.indexOf(locked[0])].text}`,
    plain.length && `No data for ${names(plain)} in this period: ENTSO-E may not publish this measure there.`,
  ].filter(Boolean).join(' ');
  if (!any) {
    const c = missing.length === zones.length && causes.every(Boolean) && notInCopy.length === 0 ? causes[0] : null;
    host.innerHTML = c ? vempty('none', c.title, c.text, c.action) : vempty('none', 'Nothing to show for this measure', missingNote || 'No data for the selected zones and period.', missingNote.includes('data-go') ? openSetupBtn : '');
    wireGo(host);
    $('cmpTable').innerHTML = '';
    return;
  }
  const unit = any.cols[metric].unit;
  const coarse = ['day', 'week', 'month', 'year'].includes(any.res);
  const dataOf = R => { const col = R.cols[metric]; return col ? R.t.map((t, i) => [t, Number.isNaN(col.values[i]) ? null : col.values[i]]) : []; };
  const step = coarse ? false : 'end';
  const label = METRICS[metric].label;
  if (cmpLayout === 'overlay') {
    const box = document.createElement('div');
    box.className = 'chartbox';
    box.innerHTML = `<h4><span class="ttl">${esc(label)}</span><span class="sub">${esc(unit)} · ${zones.length} zone${zones.length > 1 ? 's' : ''} · times in ${esc(tz)}</span></h4><div class="chart big"></div>`;
    host.appendChild(box);
    const opt = baseOption(any, { unit, slider: true });
    opt.series = Rs.map((R, k) => glowLine(areaLabel(zones[k]), dataOf(R), COL(k), { area: Rs.length === 1 ? 0.3 : 0, step }));
    opt.yAxis.scale = true;
    const c = echarts.init(box.querySelector('.chart'));
    c.setOption(opt);
    c.dispatchAction({ type: 'takeGlobalCursor', key: 'dataZoomSelect', dataZoomSelectActive: true });
    cmpCharts.push(c);
  } else {
    let lo = Infinity; let hi = -Infinity;
    for (const R of Rs) for (const v of R.cols[metric]?.values ?? []) if (!Number.isNaN(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const grid = document.createElement('div');
    grid.className = 'multiples';
    host.appendChild(grid);
    Rs.forEach((R, k) => {
      const box = document.createElement('div');
      box.className = 'chartbox';
      box.style.setProperty('--panel', COL(k));
      const last = k === Rs.length - 1;
      box.innerHTML = `<h4><span class="ttl">${esc(areaLabel(zones[k]))}</span><span class="sub">${esc(label)} · ${esc(unit)}</span></h4>${R.cols[metric] ? `<div class="chart" style="height:${last ? 232 : 180}px"></div>` : `<div class="nodata small"><span class="nodata-icon">–</span>No data for this zone in this period.</div>`}`;
      grid.appendChild(box);
      if (!R.cols[metric]) return;
      const opt = baseOption(any, { unit, slider: last, legend: false });
      opt.grid.right = 24;
      opt.series = [glowLine(areaLabel(zones[k]), dataOf(R), COL(k), { area: 0.28, step })];
      opt.yAxis.min = lo < 0 ? Math.floor(lo) : 0;
      opt.yAxis.max = Math.ceil(hi);
      const c = echarts.init(box.querySelector('.chart'));
      c.group = 'compare';
      c.setOption(opt);
      c.dispatchAction({ type: 'takeGlobalCursor', key: 'dataZoomSelect', dataZoomSelectActive: true });
      cmpCharts.push(c);
    });
    echarts.connect('compare');
  }
  // summary table
  let anyTotal = false;
  const rows = Rs.map((R, k) => {
    const v = R.cols[metric]?.values ?? [];
    let s = 0; let n = 0; let mn = Infinity; let mx = -Infinity; let tMx = 0; let tMn = 0;
    v.forEach((x, i) => { if (Number.isNaN(x)) return; s += x; n++; if (x > mx) { mx = x; tMx = R.t[i]; } if (x < mn) { mn = x; tMn = R.t[i]; } });
    const kind = R.cols[metric]?.kind;
    const total = kind === 'power' && unit in ENERGY_UNITS ? s : NaN;
    if (n && !Number.isNaN(total)) anyTotal = true;
    const cov = n ? Math.round((100 * n) / v.length) : 0;
    const when = t => `<small>${esc(coarse ? fmtLocal(t, R.res) : shortHour(t))}</small>`;
    return { n, html: (withTotal) => `<tr class="${n ? '' : 'nodata-row'}"><td><span class="sw" style="background:${COL(k)}"></span>${esc(areaLabel(zones[k]))}</td><td>${fmtNum(n ? s / n : NaN)}</td><td>${n ? fmtNum(mn) + when(tMn) : '–'}</td><td>${n ? fmtNum(mx) + when(tMx) : '–'}</td>${withTotal ? `<td>${fmtNum(total)}</td>` : ''}<td>${n ? `<span class="cov" style="--cov:${cov}%">${cov} %</span>` : '<span class="pill-muted">No data</span>'}</td></tr>` };
  });
  $('cmpTable').innerHTML = `<div class="chartbox sumbox"><h4><span class="ttl">At a glance</span><span class="sub">${esc(label)} · ${esc(unit)} · ${esc(state.from)} → ${esc(state.to)}</span></h4>
    <div class="tablewrap"><table class="data stack"><thead><tr><th>Zone</th><th>Average</th><th>Lowest</th><th>Highest</th>${anyTotal ? `<th>Total</th>` : ''}<th>Data coverage</th></tr></thead><tbody>${rows.map(r => r.html(anyTotal)).join('')}</tbody></table></div>
    ${missingNote ? `<p class="vnote">${missingNote}</p>` : ''}</div>`;
  wireGo($('cmpTable'));
}

// ---------------- Heatmap ----------------
function renderHeatmap() {
  hmChart?.dispose(); hmChart = null;
  const out = $('hmOut');
  $('hmStats').innerHTML = '';
  const frame = needFrame('hmOut');
  if (!frame) return;
  const metric = $('hmMetric').value;
  if (!frame.has(metric)) {
    const c = dataCause(METRICS[metric].ds);
    if (c) { out.innerHTML = vempty('grid', c.title, c.text, c.action); wireGo(out); return; }
    out.innerHTML = vempty('grid', `“${esc(METRICS[metric].label)}” isn't loaded for ${esc(areaLabel(state.zone))}`, frame.loaded?.some(d => METRICS[metric].ds.includes(d)) ? 'ENTSO-E has no data for this measure here in this period. Pick another measure above, or another zone or period on the left.' : 'Turn on the matching panel in the Explorer, or pick another measure above.', frame.loaded?.some(d => METRICS[metric].ds.includes(d)) ? '' : goExplorerBtn);
    wireGo(out);
    return;
  }
  const tz = displayTz();
  const unit = { MWh: 'MW', GWh: 'GW', TWh: 'GW' }[state.unit] ?? state.unit; // hourly energy = average power
  const R = resample(frame, [metric], { res: 'hour', tz, unit, levelUnit: 'GWh' });
  const col = R.cols[metric];
  const days = []; const dayMs = []; const dayIdx = new Map(); const data = [];
  let lo = Infinity; let hi = -Infinity; let sum = 0; let n = 0; let tLo = 0; let tHi = 0;
  R.t.forEach((t, i) => {
    const day = Math.floor(t / DAY);
    if (!dayIdx.has(day)) { dayIdx.set(day, days.length); days.push(shortDay(day * DAY)); dayMs.push(day * DAY); }
    const v = col.values[i];
    if (Number.isNaN(v)) return;
    if (v < lo) { lo = v; tLo = t; }
    if (v > hi) { hi = v; tHi = t; }
    sum += v; n++;
    data.push([dayIdx.get(day), new Date(t).getUTCHours(), +v.toFixed(2)]);
  });
  if (!n) { out.innerHTML = vempty('none', 'No values in this period', 'The data for this measure is empty here. Try another period or measure.'); return; }
  const pill = (l, v, sub = '') => `<div class="statpill"><span class="sp-l">${l}</span><span class="sp-v">${v} <small>${esc(col.unit)}</small></span>${sub ? `<span class="sp-s">${esc(sub)}</span>` : ''}</div>`;
  $('hmStats').innerHTML = pill('Average', fmtNum(sum / n)) + pill('Highest', fmtNum(hi), shortHour(tHi)) + pill('Lowest', fmtNum(lo), shortHour(tLo));
  const diverging = lo < 0;
  const M = Math.max(Math.abs(lo), Math.abs(hi));
  const compact = isCompact();
  const nDays = days.length;
  const gaps = nDays <= 62;
  out.innerHTML = `<div class="chartbox hmbox"><h4><span class="ttl">${esc(METRICS[metric].label)}</span><span class="sub">${esc(col.unit)} · ${esc(areaLabel(state.zone))} · hours in ${esc(tz)}${diverging ? ' · blue below zero, orange above' : isLight() ? ' · darker = higher' : ' · brighter = higher'}</span></h4><div class="chart hm"></div></div>`;
  hmChart = echarts.init(out.querySelector('.chart'));
  hmChart.setOption({
    animation: false,
    textStyle: { fontFamily: FONT },
    grid: compact ? { left: 40, right: 8, top: 54, bottom: 58 } : { left: 54, right: 104, top: 14, bottom: 66 },
    tooltip: { ...TOOLTIP(), formatter: p => `<div style="font-weight:600;margin-bottom:2px">${esc(longHour(dayMs[p.value[0]] + p.value[1] * HOUR))}</div><b style="font-size:13px">${fmtNum(p.value[2])}</b> <span style="color:${INK.secondary}">${esc(col.unit)}</span>` },
    xAxis: { type: 'category', data: days, axisLabel: { color: INK.secondary, fontSize: 11, hideOverlap: true }, axisLine: { lineStyle: { color: INK.axis } }, axisTick: { show: false }, splitArea: { show: false } },
    yAxis: {
      type: 'category', data: Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`), inverse: true,
      axisLabel: { color: INK.secondary, fontSize: 11, interval: compact ? 2 : 1 }, axisLine: { show: false }, axisTick: { show: false },
    },
    visualMap: {
      min: diverging ? -M : lo, max: diverging ? M : hi, calculable: true, precision: Math.abs(hi - lo) < 10 ? 1 : 0,
      ...(compact ? { orient: 'horizontal', left: 'center', top: 0, itemWidth: 12, itemHeight: 200 } : { orient: 'vertical', right: 14, top: 'middle', itemWidth: 12, itemHeight: 280 }),
      text: compact ? null : [col.unit, ''], textStyle: { color: INK.secondary, fontSize: 11 },
      handleStyle: { borderColor: INK.primary }, indicatorStyle: { borderColor: INK.primary },
      inRange: { color: diverging ? INK.heatDiv : INK.heatSeq },
    },
    dataZoom: [{
      type: 'slider', xAxisIndex: 0, height: 22, bottom: 14, filterMode: 'none',
      fillerColor: alpha(INK.accent, 0.14), handleStyle: { color: INK.bg, borderColor: INK.accent }, moveHandleStyle: { color: INK.accent, opacity: 0.3 },
      dataBackground: { lineStyle: { opacity: 0 }, areaStyle: { opacity: 0 } }, borderColor: INK.axis, textStyle: { color: INK.secondary, fontSize: 10 },
    }],
    series: [{
      type: 'heatmap', data, progressive: 5000,
      itemStyle: { borderColor: INK.bg, borderWidth: gaps ? (nDays > 31 ? 1 : 2) : 0, borderRadius: gaps ? (nDays > 31 ? 2 : 4) : 0 },
      emphasis: { itemStyle: { borderColor: INK.primary, borderWidth: 1.5 } },
    }],
  });
}

// ---------------- Events ----------------
const EV_PROMPT = {
  dfOut: 'Set the options and press <b>Find</b> to scan the period.',
  exOut: 'Choose what to look for and press <b>Find</b>.',
  nrOut: 'Choose a price level and press <b>Find</b>.',
};
function eventsReady() {
  const f = needFrame();
  for (const id of Object.keys(EV_PROMPT)) {
    const host = $(id);
    if (!f) { host.innerHTML = `<div class="ev-hint">No data loaded yet: pick a zone and period on the left (the data loads by itself).</div>`; host.dataset.state = 'need'; }
    else if (!host.innerHTML.trim() || host.dataset.state === 'need') { host.innerHTML = `<div class="ev-hint">${EV_PROMPT[id]}</div>`; host.dataset.state = 'prompt'; }
  }
}

function goTo(startUtc, endUtc, padHours = 24) {
  state.tab = 'explorer';
  document.querySelector('#tabs [data-tab=explorer]').click();
  const tz = displayTz();
  const a = startUtc - padHours * HOUR; const b = endUtc + padHours * HOUR;
  setTimeout(() => {
    app.charts[0]?.dispatchAction({ type: 'dataZoom', startValue: a + tzOffset(tz, a), endValue: b + tzOffset(tz, b) });
  }, 60);
}

const SHOW_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
function eventTable(host, head, rows, spans, { count, extra = '', legend = false, none = 'Nothing found with these settings. Try a looser threshold or a longer period.' } = {}) {
  host.dataset.state = 'done';
  host.innerHTML = rows.length
    ? `<div class="ev-meta"><span class="ev-count">${count ?? `${rows.length} found`}</span>${extra ? `<span>${extra}</span>` : ''}</div><div class="tablewrap"><table class="data evt"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}<th><span class="sr-only">Open in Explorer</span></th></tr></thead><tbody>${rows.map((r, i) => `<tr>${r.map(c => `<td>${c}</td>`).join('')}<td><button type="button" class="showbtn" data-i="${i}" aria-label="Show ${esc(String(r[0]).replace(/<[^>]+>/g, ''))} in the Explorer">Show ${SHOW_ICON}</button></td></tr>`).join('')}</tbody></table></div>${legend ? EV_LEGEND : ''}`
    : `<div class="ev-hint none">${none}</div>`;
  host.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => goTo(...spans[b.dataset.i]); });
}
function evNote(host, html, action = '') {
  host.dataset.state = 'done';
  host.innerHTML = `<div class="ev-hint warn"><span>${html}</span>${action}</div>`;
  wireGo(host);
  host.querySelectorAll('[data-preset]').forEach(b => { b.onclick = () => document.querySelector(`#preset [data-preset=${b.dataset.preset}]`)?.click(); });
}
const hrs = h => fmtNum(h, Number.isInteger(h) ? 0 : 2);
const EV_LEGEND = '<p class="ev-legend"><b>Residual</b> = demand minus wind and solar · <b>Renewables %</b> = share of generation from wind, solar, hydro and other renewables · <b>Net import</b>: above zero bought from neighbours, below zero sold to them · prices in €/MWh.</p>';

const mw = v => fmtNum(v / 1000, 1); // GW display in event tables

function runDunkelflaute() {
  const f = needFrame(); if (!f) return eventsReady();
  const metric = $('dfMetric').value;
  const { events, missing } = findDunkelflaute(f, { metric, threshold: +$('dfThr').value, window: +$('dfWin').value, minHours: +$('dfMin').value });
  if (missing) {
    const c = dataCause(['gen', 'cap']);
    if (c) evNote($('dfOut'), `<b>${c.title}.</b> ${c.text}`, c.action);
    else evNote($('dfOut'), `To spot a lull the finder compares what wind and solar produced with what the installed plants <i>could</i> produce. ENTSO-E hasn't published the installed capacity of ${esc(areaLabel(state.zone))} for this period yet (it is reported once a year). A full past year usually works, and covers a whole winter too.`, '<button type="button" class="btn vbtn" data-preset="lastYear">Scan last year instead</button>');
    return;
  }
  const tz = displayTz();
  const total = events.reduce((s, e) => s + e.hours, 0);
  eventTable($('dfOut'), ['Start', 'End', 'Hours', 'Mean output %', 'Lowest %', 'Mean residual GW', 'Peak residual GW', 'Mean price', 'Max price', 'Net import GW'],
    events.map(e => [`<b>${esc(shortHour(e.start + tzOffset(tz, e.start)))}</b>`, esc(shortHour(e.end + tzOffset(tz, e.end))), hrs(e.hours), fmtNum(e.meanCf, 1), fmtNum(e.minCf, 1), mw(e.meanResidual), mw(e.maxResidual), fmtNum(e.meanPrice, 0), fmtNum(e.maxPrice, 0), mw(e.meanNetImport)]),
    events.map(e => [e.start, e.end, 12]),
    { count: `${events.length} lull${events.length === 1 ? '' : 's'}`, extra: `${hrs(total)} hours in total`, legend: true, none: 'No lulls this long and this deep in the period. Try a higher output threshold, a shorter minimum length, or a longer period.' });
}

function runExtremes() {
  const f = needFrame(); if (!f) return eventsReady();
  const [id, mode] = $('exMetric').value.split('|');
  if (!f.has(id)) {
    const ds = { price: ['price'], load: ['load'], residual: ['load', 'gen'], 'netflow:total': ['flows'], 'share:res': ['gen'] }[id] ?? [];
    const c = dataCause(ds);
    evNote($('exOut'), c ? `<b>${c.title}.</b> ${c.text}` : 'ENTSO-E has no data for this measure here in this period. Try another one, or another zone or period on the left.', c?.action ?? '');
    return;
  }
  const tz = displayTz();
  const unit = f.col(id).kind === 'price' ? f.col(id).unit : f.col(id).kind === 'share' ? '%' : 'GW';
  const conv = v => (f.col(id).kind === 'power' ? v / 1000 : v);
  const list = findExtremes(f, tz, id, { n: +$('exN').value, mode });
  const ctx = [['price', 'Price', e => fmtNum(e.price, 0)], ['load', 'Load GW', e => mw(e.load)], ['residual', 'Residual GW', e => mw(e.residual)], ['vres', 'Wind+solar GW', e => mw(e.vres)],
    ['share:res', 'Renewables %', e => fmtNum(e.resShare, 0)], ['netflow:total', 'Net import GW', e => mw(e.netImport)]].filter(([k]) => k !== id);
  const valueHead = `${esc($('exMetric').selectedOptions[0].textContent.replace(/^(Highest|Lowest) /, '').replace(/^./, c => c.toUpperCase()))} [${esc(unit)}]`;
  eventTable($('exOut'), ['Hour', valueHead, ...ctx.map(c => c[1])],
    list.map(e => [`<b>${esc(shortHour(e.t + tzOffset(tz, e.t)))}</b>`, `<span class="evv">${fmtNum(conv(e.value))}</span>`, ...ctx.map(c => c[2](e))]),
    list.map(e => [e.t, e.t + HOUR, 36]),
    { count: `${list.length} hour${list.length === 1 ? '' : 's'}`, extra: $('exMetric').selectedOptions[0].textContent.toLowerCase(), legend: true });
}

function runPriceRuns() {
  const f = needFrame(); if (!f) return eventsReady();
  if (!f.has('price')) { const c = dataCause(['price']); evNote($('nrOut'), c ? `<b>${c.title}.</b> ${c.text}` : 'No day-ahead prices for this zone and period.', c?.action ?? ''); return; }
  const runs = findPriceRuns(f, { threshold: +$('nrThr').value, minHours: +$('nrMin').value });
  const tz = displayTz();
  const total = runs.reduce((s, r) => s + r.hours, 0);
  eventTable($('nrOut'), ['Start', 'End', 'Hours', 'Lowest price', 'Mean price', 'Wind+solar GW', 'Load GW', 'Renewables %', 'Net import GW'],
    runs.map(r => [`<b>${esc(shortHour(r.start + tzOffset(tz, r.start)))}</b>`, esc(shortHour(r.end + tzOffset(tz, r.end))), hrs(r.hours), `<span class="evv">${fmtNum(r.minPrice, 2)}</span>`, fmtNum(r.meanPrice, 2), mw(r.meanVres), mw(r.meanLoad), fmtNum(r.meanResShare, 0), mw(r.meanNetImport)]),
    runs.map(r => [r.start, r.end, 12]),
    { count: `${runs.length} run${runs.length === 1 ? '' : 's'}`, extra: `${hrs(total)} hours in total`, legend: true, none: `The price never stayed below ${esc($('nrThr').value)} €/MWh for that long in this period. Try a higher level, or a sunnier or windier period.` });
}

// ---------------- Statistics ----------------
function renderStats() {
  statChart?.dispose(); statChart = null;
  $('statsSub').textContent = 'Key figures for the zone and period loaded in the Explorer.';
  const f = needFrame('statsOut'); if (!f) return;
  const tz = displayTz();
  const st = computeStats(f, tz);
  $('statsSub').innerHTML = `<b>${esc(areaLabel(f.area))}</b> · ${esc(shortDay(Date.parse(state.from)))} → ${esc(new Date(Date.parse(state.to)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }))}. The period in a few numbers.`;
  const eu = state.unit in ENERGY_UNITS ? state.unit : (state.unit === 'GW' ? 'GWh' : 'MWh');
  const es = ENERGY_UNITS[eu];
  const E = v => fmtNum(v / es, eu === 'MWh' ? 0 : eu === 'GWh' ? 1 : 3);
  // tiles: step up to a bigger unit when the number would be too long to read (6,572,017 MWh → 6,572 GWh)
  const big = mwh => {
    const order = ['MWh', 'GWh', 'TWh'];
    let i = order.indexOf(eu);
    while (i < 2 && Math.abs(mwh / ENERGY_UNITS[order[i]]) >= 1e5) i++;
    const v = mwh / ENERGY_UNITS[order[i]];
    return { v: fmtNum(v, Math.abs(v) >= 100 ? 0 : 1), u: order[i] };
  };
  const p = st.price;
  const kpi = ({ v, u = '', l, s = '', c = 'var(--accent)', help = '', cls = '' }) => `<div class="kpi ${cls}" style="--k:${c}"><div class="l">${l}${help ? helpTip(help) : ''}</div><div class="v">${v}${u ? `<span class="u">${u}</span>` : ''}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  const when = t => esc(shortHour(t + tzOffset(tz, t)));
  const priceUnit = p?.unit ?? '€/MWh';
  const pu = esc(priceUnit.replace('EUR', '€'));
  const html = [];
  const cause = (!p || !st.gen.length) && dataCause(['price', 'gen', 'load']);
  if (cause) html.push(`<div class="stat-notice">${vempty('none', cause.title, cause.text, cause.action)}</div>`);
  else if (!p && !st.gen.length && !st.load) html.push(`<div class="stat-notice">${vempty('none', 'Few figures for this zone and period', 'ENTSO-E has no prices, demand or generation here for this period. Try another zone or period on the left.')}</div>`);
  html.push('<div class="stat-cards">');
  if (p) {
    html.push(`<div class="card statcard" style="--panel:${INK.price}"><h3><span class="ttl">Prices</span><span class="sub">${esc(priceUnit)} · wholesale, day-ahead</span></h3>
      <div class="kpis lead">
        ${kpi({ cls: 'lg', v: fmtNum(p.base, 2), u: pu, l: 'Average price', help: 'Baseload: the simple average over every hour of the period.', c: 'var(--accent-2)' })}
        ${kpi({ cls: 'lg', v: fmtNum(p.peak, 2), u: pu, l: 'Peak hours', s: 'Mon–Fri 08:00–20:00', c: 'var(--accent-2)', help: 'Average over weekday daytime hours, when demand is usually highest.' })}
        ${kpi({ cls: 'lg', v: fmtNum(p.offPeak, 2), u: pu, l: 'Off-peak hours', s: 'nights and weekends', c: 'var(--accent-2)' })}
      </div><div class="kpis">
        ${kpi({ v: fmtNum(p.loadWeighted, 2), u: pu, l: 'Load-weighted', help: 'Each hour counts as much as the electricity used in it: closer to what the zone paid on average.' })}
        ${kpi({ v: fmtNum(p.min, 2), u: pu, l: 'Lowest', c: 'var(--pos)' })}
        ${kpi({ v: fmtNum(p.max, 2), u: pu, l: 'Highest', c: 'var(--neg)' })}
        ${kpi({ v: fmtNum(p.negHours, p.negHours % 1 ? 2 : 0), u: 'h', l: 'Negative-price hours', c: 'var(--pos)', help: 'Hours when the price was below zero: producers paid to keep running, usually because of lots of sun or wind.' })}
        ${kpi({ v: fmtNum(p.captureWind, 2), u: pu, l: 'Wind earned (capture price)', s: `${fmtNum(p.captureRateWind, 0)} % of the average`, c: PSR.B19.color, help: 'Capture price: the average price wind farms got, each hour weighted by how much they produced.' })}
        ${kpi({ v: fmtNum(p.captureSolar, 2), u: pu, l: 'Solar earned (capture price)', s: `${fmtNum(p.captureRateSolar, 0)} % of the average`, c: PSR.B16.color, help: 'Capture price: the average price solar plants got, each hour weighted by how much they produced. Usually below average, because everyone produces at midday.' })}
      </div></div>`);
  }
  const L = st.load; const Rr = st.residual; const NI = st.netImport;
  const dt = [
    L && kpi({ cls: 'lg', ...big(L.energyMWh), l: 'Electricity used', help: 'Total load: all the electricity consumed in the zone over the period.', c: INK.pin }),
    L && kpi({ v: fmtNum(L.maxMW / 1000, 1), u: 'GW', l: 'Peak demand', s: when(L.tMax), c: INK.pin }),
    L && kpi({ v: fmtNum(L.minMW / 1000, 1), u: 'GW', l: 'Lowest demand', s: when(L.tMin), c: INK.pin }),
    Rr && kpi({ v: fmtNum(Rr.maxMW / 1000, 1), u: 'GW', l: 'Peak residual load', s: when(Rr.tMax), c: '#e8892b', help: 'Demand minus wind and solar: what other plants or imports had to cover.' }),
    Rr && kpi({ v: fmtNum(Rr.minMW / 1000, 1), u: 'GW', l: 'Lowest residual load', s: when(Rr.tMin), c: '#e8892b' }),
    NI && kpi({ cls: 'lg', ...big(NI.energyMWh), l: 'Net imports', help: 'Electricity that came in from neighbours minus what went out. Below zero means the zone exported more than it imported.', c: '#257de0' }),
    NI && kpi({ v: fmtNum(NI.maxMW / 1000, 1), u: 'GW', l: 'Largest net import', c: '#257de0' }),
    st.resShare && kpi({ v: fmtNum(st.resShare.meanMW, 1), u: '%', l: 'Renewable share', s: 'average over time', c: 'var(--pos)', help: 'The share of generation from renewable sources (wind, solar, hydro, biomass…), averaged hour by hour.' }),
  ].filter(Boolean);
  if (dt.length) {
    html.push(`<div class="card statcard" style="--panel:${INK.pin}"><h3><span class="ttl">Demand and trade</span><span class="sub">how much was used, and exchanged with neighbours</span></h3><div class="kpis">${dt.join('')}</div></div>`);
  }
  html.push('</div>');
  if (st.gen.length) {
    const rows = st.gen.map(g => `<tr class="${g.cons ? 'cons' : ''}"><td><span class="sw" style="background:${PSR[g.psr]?.color ?? '#888'}"></span>${esc(g.name)}</td><td>${E(g.energyMWh)}</td><td>${fmtNum(g.share, 1)}</td><td>${fmtNum(g.meanMW, 0)}</td><td>${fmtNum(g.maxMW, 0)}</td><td>${fmtNum(g.capacityMW, 0)}</td><td>${fmtNum(g.cf, 1)}</td><td>${fmtNum(g.capturePrice, 2)}</td><td>${Math.round(g.coverage * 100)} %</td></tr>`);
    html.push(`<div class="card statcard gencard" style="--panel:#e8892b"><h3><span class="ttl">Where the electricity came from</span><span class="sub">share of generation by production type</span></h3>
      <div id="statBars"></div>
      <details class="statdetails"><summary>All figures by production type</summary>
      <div class="tablewrap full"><table class="data"><thead><tr><th>Type</th><th>Energy [${eu}]</th><th>Share %</th><th>Mean MW</th><th>Max MW</th><th>Capacity MW</th><th>Cap. factor %</th><th>Capture price [${esc(priceUnit)}]</th><th>Coverage</th></tr></thead>
      <tbody>${rows.join('')}<tr class="total"><td><b>Total generation</b></td><td><b>${E(st.totalGenMWh)}</b></td><td>100</td><td colspan="6"></td></tr></tbody></table></div></details></div>`);
  }
  $('statsOut').innerHTML = html.join('');
  wireGo($('statsOut'));
  const bars = st.gen.filter(g => !g.cons && g.share >= 0.05).sort((a, b) => b.energyMWh - a.energyMWh);
  if (bars.length) {
    const host = $('statBars');
    const compact = isCompact();
    host.style.height = `${bars.length * (compact ? 34 : 36) + 6}px`;
    statChart = echarts.init(host);
    statChart.setOption({
      animation: false, textStyle: { fontFamily: FONT },
      grid: { left: 12, right: compact ? 52 : 64, top: 2, bottom: 2, containLabel: true },
      tooltip: { trigger: 'item', ...TOOLTIP(), formatter: q => `${esc(q.name)}: <b>${E(q.value * es)}</b> ${eu} (${fmtNum(bars[q.dataIndex].share, 1)} %)` },
      xAxis: { type: 'value', show: false, max: v => v.max * 1.02 },
      yAxis: { type: 'category', inverse: true, data: bars.map(g => g.name), axisLabel: { color: INK.primary, fontSize: compact ? 11 : 12, margin: 12 }, axisTick: { show: false }, axisLine: { show: false } },
      series: [{
        type: 'bar', barWidth: compact ? 12 : 14, showBackground: true, backgroundStyle: { color: INK.grid, borderRadius: 7 },
        data: bars.map(g => { const c = PSR[g.psr]?.color ?? '#888'; return { value: g.energyMWh / es, itemStyle: { color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: alpha(c, 0.55) }, { offset: 1, color: c }]), borderRadius: 7, ...(isLight() ? {} : { shadowBlur: 10, shadowColor: alpha(c, 0.45) }) } }; }),
        label: { show: true, position: 'right', distance: 10, color: INK.secondary, fontSize: 12, fontWeight: 500, formatter: q => `${fmtNum(bars[q.dataIndex].share, 1)} %` },
      }],
    });
  }
}

// ---------------- Download ----------------
// What the daily copy holds: zones × years, for the core datasets (prices, load, generation, flows).
const CORE = ['price', 'load', 'gen', 'flows'];
function renderAvailability() {
  const host = $('dlAvail');
  const m = app.snapshot.manifest;
  if (!host) return;
  if (!m) { host.innerHTML = '<p class="vnote">No daily copy found: data loads live from ENTSO-E (Setup).</p>'; return; }
  const chunks = m.chunks || {}; const cov = m.cov || {};
  const now = new Date();
  const y0 = Number((m.from || '2024-01').slice(0, 4)); const y1 = now.getUTCFullYear();
  const years = []; for (let y = y0; y <= y1; y++) years.push(y);
  const core = CORE.filter(d => [...(m.datasets || []), ...(m.privateDatasets || [])].includes(d));
  const cell = (area, y) => {
    const months = y === y1 ? now.getUTCMonth() + 1 : 12;
    let have = 0; let want = 0; const holes = [];
    for (let mo = 1; mo <= months; mo++) {
      const id = `${y}-${String(mo).padStart(2, '0')}`;
      for (const d of core) {
        want++;
        const k = `${d}/${area}/${id}`;
        if (chunks[k]) { have++; if (cov[k] !== undefined) holes.push(`${d} ${id}: ${(cov[k] * 100).toFixed(1)} %`); }
      }
    }
    const share = want ? have / want : 0;
    const cls = share === 0 ? 'none' : share < 1 ? 'part' : holes.length ? 'hole' : 'full';
    const txt = cls === 'none' ? '–' : cls === 'part' ? `${Math.round(share * 100)} %` : cls === 'hole' ? `${holes.length} gap${holes.length > 1 ? 's' : ''}` : '✓';
    const tip = cls === 'none' ? 'not downloaded yet' : cls === 'part' ? `${have} of ${want} month files downloaded so far (the daily run continues the backfill)` : holes.length ? `months with missing hours (share of time covered):\n${holes.join('\n')}` : 'complete';
    return `<td class="av ${cls}" title="${esc(tip)}">${txt}</td>`;
  };
  const areas = m.areas || [];
  host.innerHTML = `<div class="tablewrap"><table class="data avail"><thead><tr><th>Zone</th>${years.map(y => `<th>${y}</th>`).join('')}</tr></thead>
    <tbody>${areas.map(a => `<tr><td>${esc(AREA_BY_KEY[a]?.label ?? a)}</td>${years.map(y => cell(a, y)).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="vnote">✓ complete · <b>gaps</b>: some hours were never published by ENTSO-E (hover for the months; they are checked again every week for 3 months, in case the operator publishes them late) · <b>%</b>: still being downloaded · –: not yet. Counts prices, load, generation and cross-border flows. Updated ${m.generated ? new Date(m.generated).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '–'}.</p>`;
}

const RAW_RE = /^(gen:B\d\d(:cons)?|load(:fcst)?|price(:\w+)?|cap:B\d\d|wsf:B\d\d|flow:.*|sched:.*|netpos|hydro|imb(:\w+)?|imbvol)$/;

async function runDownload() {
  const zones = getDlZones();
  const ds = [...$('dlDatasets').querySelectorAll('input:checked')].map(i => i.value);
  const derived = $('dlDerived').checked;
  const fmt = document.querySelector('input[name=dlFormat]:checked')?.value ?? 'xlsx';
  if (!zones.length || !ds.length) return message('warn', 'Pick at least one zone and one dataset.');
  const btn = $('dlRun'); btn.disabled = true;
  const out = $('dlOut');
  out.className = 'status busy';
  const tables = [];
  try {
    for (let k = 0; k < zones.length; k++) {
      out.textContent = `Loading ${zones[k]} (${k + 1}/${zones.length})…`;
      const { start, end } = rangeUtc(zones[0]);
      const f = await app.loader.load(zones[k], ds, start, end, (d, t) => { out.textContent = `Loading ${zones[k]} (${k + 1}/${zones.length}): ${d}/${t} chunks`; });
      const ids = [...f.cols.keys()].filter(id => RAW_RE.test(id) || (derived && !id.startsWith('cap:')) || (id.startsWith('cap:') && ds.includes('cap')));
      const R = resampleFor(f, ids, zones[0]);
      tables.push({ zone: zones[k], R, ids: orderIds(ids.filter(id => R.cols[id])), errors: f.errors });
    }
    const stamp = `${state.from}_${state.to}_${state.res}`;
    const meta = { zones, from: state.from, to: state.to, res: state.res, unit: state.unit, tz: tables[0]?.R.tz };
    const style = $('dlStyle').value;
    localStorage.setItem(CSV_KEY, style); const cf = document.getElementById('csvFmt'); if (cf) cf.value = style;
    if (fmt === 'xlsx') {
      out.textContent = 'Building Excel file…';
      if (!window.XLSX) await loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
      const licence = "Items on ENTSO-E's List of Data Available for Free Re-use (e.g. physical flows, balancing data) are CC BY 4.0: credit ENTSO-E Transparency Platform and state that values were aggregated. Day-ahead prices, actual load, generation and capacity are not on that list: re-publication needs the primary data owner's agreement.";
      XLSX.writeFile(workbook(XLSX, tables, meta, licence), `entsoe_${zones.join('-')}_${stamp}.xlsx`, { compression: true });
    } else if (fmt === 'csv-wide') {
      download(`entsoe_${zones.join('-')}_${stamp}.csv`, csvWide(tables, meta, style), 'text/csv;charset=utf-8');
    } else {
      download(`entsoe_${zones.join('-')}_${stamp}_long.csv`, csvLong(tables, meta, style), 'text/csv;charset=utf-8');
    }
    const errs = tables.flatMap(t => t.errors || []);
    out.className = 'status ' + (errs.length ? 'warn' : 'ok');
    out.textContent = `✓ Done: ${tables.length} zone${tables.length === 1 ? '' : 's'}, ${tables.reduce((s, t) => s + t.ids.length, 0)} series.` + (errs.length ? ` ${errs.length} chunk(s) failed.` : '');
  } catch (e) {
    out.textContent = ''; out.className = 'status';
    message('error', 'The download could not be prepared: some data failed to load. Check your connection and try again in a moment.', [e.message]);
  } finally { btn.disabled = false; }
}

// ---------------- Setup ----------------
function initSettings() {
  const s = app.settings;
  $('relayUrl').value = s.relayUrl; $('token').value = s.token; $('passphrase').value = s.passphrase || ''; $('remember').checked = s.remember; $('mode').value = s.mode;
  // the main button reads "Unlock" while a passphrase is typed, "Save" otherwise; Advanced opens when a token is set
  const label = () => { $('saveSettings').textContent = $('passphrase').value && !app.snapshot.key ? 'Unlock' : 'Save'; };
  $('passphrase').addEventListener('input', label);
  label();
  if (s.token) $('setupAdvanced').open = true;
  const read = () => ({ relayUrl: $('relayUrl').value.trim().replace(/\/+$/, ''), token: $('token').value.trim(), passphrase: $('passphrase').value, remember: $('remember').checked, mode: $('mode').value });
  $('saveSettings').onclick = async () => {
    Object.assign(app.settings, read());
    saveSettings(app.settings);
    let note = '';
    if (app.settings.passphrase && app.snapshot.manifest?.crypto) {
      setStatus('Checking passphrase…');
      note = (await app.snapshot.unlock(app.settings.passphrase)) ? ' Private snapshot unlocked.' : ' ✗ That passphrase doesn\'t open the private copy: check for typos and try again.';
    } else if (app.settings.passphrase) {
      note = ' (No private snapshot published yet.)';
    } else {
      app.snapshot.key = null;
    }
    rebuildLoader();
    renderSnapInfo();
    label();
    setStatus('Saved.' + note + (app.settings.remember ? '' : ' Token and passphrase are kept for this browser session only.'));
    // reload with the new access so the charts are ready when the user goes back
    if (!note.includes('✗')) {
      clearMessages();
      loadExplorer(false);
      const back = document.createElement('button');
      back.className = 'linkbtn'; back.textContent = ' → Back to the charts';
      back.onclick = () => document.querySelector('#tabs [data-tab=explorer]')?.click();
      $('settingsOut').append(back);
    }
  };
  $('testConn').onclick = async () => {
    const s2 = read();
    if (!s2.relayUrl || !s2.token) { setStatus('Enter the relay URL and token first.'); return; }
    setStatus('Testing…');
    try {
      const h = await fetch(s2.relayUrl + '/health');
      if (!h.ok) throw new Error(`Relay answered HTTP ${h.status}`);
      const c = new EntsoeClient(relayTransport(s2.relayUrl, s2.token), { retries: 2 });
      const end = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - DAY;
      const docs = await c.query({ documentType: 'A65', processType: 'A16', outBiddingZone_Domain: AREA_BY_KEY.FR.code, periodStart: toPeriodString(end - DAY), periodEnd: toPeriodString(end) });
      const pts = docs.reduce((n, d) => n + d.timeSeries.reduce((m, ts) => m + ts.periods.reduce((k, p) => k + p.points.length, 0), 0), 0);
      setStatus(`✓ Relay and token work (test: French load, ${pts} data points). Remember to Save.`);
    } catch (e) {
      let hint = '';
      if (/Failed to fetch|Load failed|NetworkError|Network error/i.test(e.message)) hint = ' The relay could not be reached from this page: check the relay URL, or whether the Worker is running the relay code (/health should answer {"ok":true}). Some company networks block the Cloudflare relay: then use the copy GitHub refreshes every 2 hours (nothing to set up, just your passphrase), or run npm start on your own computer and open http://localhost:8787 (the relay URL fills itself in).';
      else if (e.status >= 500 || e.retryable) hint = ' Your relay reached ENTSO-E, but ENTSO-E\'s servers are slow or overloaded right now (not a problem with your setup). Try again later; the dashboard retries automatically and falls back to saved data meanwhile.';
      else if (e.status === 401 || e.status === 403) hint = ' ENTSO-E rejected the token: check it on the Transparency Platform (My Account Settings).';
      setStatus('✗ ' + e.message + hint);
    }
  };
  $('clearCache').onclick = async () => {
    await idbStore.clear().catch(() => {});
    app.loader.mem.clear();
    setStatus('Browser cache cleared.');
  };
}

/** Status line under the Setup buttons, coloured by outcome (✓ ok, ✗ error, … in progress). */
function setStatus(text) {
  const out = $('settingsOut');
  out.textContent = text;
  out.className = 'status ' + (text.includes('✗') ? 'err' : /^(✓|Saved|Browser cache)/.test(text) ? 'ok' : /…$/.test(text) ? 'busy' : 'info');
}

function renderSnapInfo() {
  const s = app.snapshot.summary();
  const names = list => list.map(d => esc(DATASETS[d]?.label ?? d)).join(' · ');
  const row = (k, v) => `<div class="kv-row"><dt>${k}</dt><dd>${v}</dd></div>`;
  $('snapInfo').innerHTML = s
    ? `<dl class="kv">
        ${row('Updated', esc(new Date(s.generated).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })))}
        ${row('Covers', `${monthName(s.first)} → ${monthName(s.last)} <span class="muted">· ${fmtNum(s.chunks, 0)} files</span>`)}
        ${row('Zones', `<span class="ztags">${s.areas.map(a => `<span class="ztag" title="${esc(AREA_BY_KEY[a]?.label ?? a)}">${zoneTag(a)}</span>`).join('')}</span>`)}
        ${row('Open data', `${names(s.datasets)}<span class="badge ok">CC BY 4.0 · no token needed</span>`)}
        ${s.encrypted ? row('Private data', `${names(s.privateDatasets)}<span class="badge ${s.unlocked ? 'ok' : 'lock'}">${s.unlocked ? '🔓 Unlocked' : '🔒 Locked: enter your passphrase'}</span>`) : ''}
      </dl><p class="vnote">To change the zones, edit <code>snapshot.config.json</code> in the repository.</p>`
    : vempty('none', 'No snapshot published yet', 'It appears after the GitHub Actions workflow has run with the <code>ENTSOE_API_KEY</code> secret set.');
  sourceBadge();
}
