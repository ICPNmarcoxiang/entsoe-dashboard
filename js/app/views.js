// Compare, Heatmap, Events, Statistics, Download and Setup views.
import { AREAS, AREA_BY_KEY, areaLabel } from '../core/areas.js';
import { DATASETS } from '../core/datasets.js';
import { resample, ENERGY_UNITS } from '../core/frame.js';
import { tzOffset, fmtLocal, toPeriodString, DAY, HOUR } from '../core/time.js';
import { computeStats, findDunkelflaute, findExtremes, findPriceRuns } from '../core/analysis.js';
import { PALETTE, PSR } from '../core/psr.js';
import { EntsoeClient, relayTransport } from '../core/client.js';
import { baseOption, INK } from './charts.js';
import { saveSettings, idbStore } from './sources.js';
import { fmtNum, esc, download, loadScript } from './format.js';
import { state, app, displayTz, rangeUtc, resampleFor, message, rebuildLoader, sourceBadge, csvCell, loadExplorer, clearMessages } from './main.js';

const $ = id => document.getElementById(id);
let cmpCharts = [];
let hmChart = null;
let statChart = null;

// ---------- metrics usable in Compare / Heatmap ----------
const METRICS = {
  price: { label: 'Day-ahead price', ds: ['price'] },
  load: { label: 'Actual load', ds: ['load'] },
  residual: { label: 'Residual load', ds: ['load', 'gen'] },
  'gen:vres': { label: 'Wind + solar generation', ds: ['gen'] },
  'gen:wind': { label: 'Wind generation', ds: ['gen'] },
  'gen:solar': { label: 'Solar generation', ds: ['gen'] },
  'share:res': { label: 'Renewable share of generation', ds: ['gen'] },
  'cf:wind': { label: 'Wind capacity factor', ds: ['gen', 'cap'] },
  'cf:solar': { label: 'Solar capacity factor', ds: ['gen', 'cap'] },
  'gen:B04': { label: 'Gas generation', ds: ['gen'] },
  'gen:B14': { label: 'Nuclear generation', ds: ['gen'] },
  'gen:B05': { label: 'Hard coal generation', ds: ['gen'] },
  'gen:B02': { label: 'Lignite generation', ds: ['gen'] },
  'gen:B12': { label: 'Hydro reservoir generation', ds: ['gen'] },
  'netflow:total': { label: 'Net physical imports', ds: ['flows'] },
  netpos: { label: 'Net position (day-ahead)', ds: ['netpos'] },
  'err:load': { label: 'Load forecast error', ds: ['load'] },
  hydro: { label: 'Hydro reservoir filling', ds: ['hydro'] },
  imb: { label: 'Imbalance price', ds: ['imb'] },
};

function zonePicker(host, selected, max = 8) {
  host.innerHTML = AREAS.map(a => `<label title="${esc(a.label)}"><input type="checkbox" value="${a.key}" ${selected.includes(a.key) ? 'checked' : ''}>${a.key.replace('_', '-')}</label>`).join('');
  // header: "Zones · 3 of 8 selected · Clear", and an inline note instead of stacked banners
  const label = host.parentElement.querySelector('label');
  const base = label.textContent.replace(/\s*\(.*\)\s*$/, '');
  label.classList.add('pickhead');
  label.innerHTML = `${esc(base)} <span class="count"></span> <button type="button" class="linkbtn">Clear</button>`;
  const warn = document.createElement('div');
  warn.className = 'pickwarn';
  host.after(warn);
  const refresh = () => {
    const n = host.querySelectorAll('input:checked').length;
    host.querySelectorAll('label').forEach(l => l.classList.toggle('on', l.querySelector('input').checked));
    label.querySelector('.count').textContent = `· ${n} of ${max} selected`;
  };
  label.querySelector('.linkbtn').onclick = e => {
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
  return () => [...host.querySelectorAll('input:checked')].map(i => i.value);
}

let getCmpZones; let getDlZones;

export function init() {
  $('cmpMetric').innerHTML = Object.entries(METRICS).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('');
  $('hmMetric').innerHTML = $('cmpMetric').innerHTML;
  getCmpZones = zonePicker($('cmpZones'), [state.zone]);
  getDlZones = zonePicker($('dlZones'), [state.zone], 20);
  $('cmpLoad').onclick = runCompare;
  $('cmpLayout').onchange = () => cmpLast && drawCompare(cmpLast);
  $('hmMetric').onchange = renderHeatmap;
  $('dfRun').onclick = runDunkelflaute;
  $('exRun').onclick = runExtremes;
  $('nrRun').onclick = runPriceRuns;
  $('dlDatasets').innerHTML = Object.entries(DATASETS).map(([k, d]) => `<label><input type="checkbox" value="${k}" ${['gen', 'load', 'price'].includes(k) ? 'checked' : ''}>${d.label} <span class="hint">(${d.article})</span></label>`).join('');
  $('dlRun').onclick = runDownload;
  initSettings();
}

export function render(tab) {
  if (tab === 'heatmap') renderHeatmap();
  if (tab === 'stats') renderStats();
  if (tab === 'events') eventsReady();
  if (tab === 'settings') renderSnapInfo();
  if (tab === 'compare' && cmpLast) drawCompare(cmpLast);
}

export function resize() {
  [...cmpCharts, hmChart, statChart].forEach(c => c?.resize());
}

function needFrame(outId) {
  if (!app.frame || app.frame.area !== state.zone) {
    if (outId) $(outId).innerHTML = '<div class="empty">Load data in the Explorer first (zone and period on the left).</div>';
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
    message('error', esc(e.message));
  } finally {
    btn.disabled = false; btn.textContent = 'Compare';
  }
  cmpLast = { zones, metric, frames };
  drawCompare(cmpLast);
}

function drawCompare({ zones, metric, frames }) {
  cmpCharts.forEach(c => c.dispose());
  cmpCharts = [];
  const host = $('cmpCharts');
  host.innerHTML = '';
  const tz = displayTz(zones[0]);
  const Rs = frames.map(f => { const R = resampleFor(f, [metric], zones[0]); return R; });
  const any = Rs.find(R => R.cols[metric]);
  if (!any) { host.innerHTML = '<div class="empty">No data for this metric in the selected zones and period.</div>'; $('cmpTable').innerHTML = ''; return; }
  const unit = any.cols[metric].unit;
  const layout = $('cmpLayout').value;
  const mkSeries = (R, k) => {
    const col = R.cols[metric];
    const data = col ? R.t.map((t, i) => [t, Number.isNaN(col.values[i]) ? null : col.values[i]]) : [];
    return { name: areaLabel(zones[k]), type: 'line', step: ['day', 'week', 'month', 'year'].includes(R.res) ? false : 'end', showSymbol: false, data, lineStyle: { width: 2, color: PALETTE[k] }, itemStyle: { color: PALETTE[k] }, emphasis: { disabled: true } };
  };
  if (layout === 'overlay') {
    const box = document.createElement('div');
    box.className = 'chartbox';
    box.innerHTML = `<h4>${esc(METRICS[metric].label)}<span class="sub">${esc(unit)} · times in ${esc(tz)}</span></h4><div class="chart big"></div>`;
    host.appendChild(box);
    const opt = baseOption(any, { unit, slider: true });
    opt.series = Rs.map(mkSeries);
    opt.yAxis.scale = true;
    const c = echarts.init(box.querySelector('.chart'));
    c.setOption(opt);
    c.dispatchAction({ type: 'takeGlobalCursor', key: 'dataZoomSelect', dataZoomSelectActive: true });
    cmpCharts.push(c);
  } else {
    let lo = Infinity; let hi = -Infinity;
    for (const R of Rs) for (const v of R.cols[metric]?.values ?? []) if (!Number.isNaN(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    Rs.forEach((R, k) => {
      const box = document.createElement('div');
      box.className = 'chartbox';
      box.innerHTML = `<h4><span class="sw" style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${PALETTE[k]}"></span>${esc(areaLabel(zones[k]))}<span class="sub">${esc(METRICS[metric].label)} · ${esc(unit)}</span></h4><div class="chart" style="height:${k === Rs.length - 1 ? 220 : 170}px"></div>`;
      host.appendChild(box);
      const opt = baseOption(any, { unit, slider: k === Rs.length - 1, legend: false });
      opt.grid.right = 24;
      opt.series = [mkSeries(R, k)];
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
  const rows = Rs.map((R, k) => {
    const v = R.cols[metric]?.values ?? [];
    let s = 0; let n = 0; let mn = Infinity; let mx = -Infinity; let tMx = 0; let tMn = 0;
    v.forEach((x, i) => { if (Number.isNaN(x)) return; s += x; n++; if (x > mx) { mx = x; tMx = R.t[i]; } if (x < mn) { mn = x; tMn = R.t[i]; } });
    const kind = R.cols[metric]?.kind;
    const total = kind === 'power' && unit in ENERGY_UNITS ? s : NaN;
    return `<tr><td><span class="sw" style="background:${PALETTE[k]}"></span>${esc(areaLabel(zones[k]))}</td><td>${fmtNum(n ? s / n : NaN)}</td><td>${fmtNum(mn)}</td><td>${n ? fmtLocal(tMn, R.res) : '–'}</td><td>${fmtNum(mx)}</td><td>${n ? fmtLocal(tMx, R.res) : '–'}</td><td>${fmtNum(total)}</td><td>${n ? Math.round((100 * n) / v.length) : 0} %</td></tr>`;
  });
  $('cmpTable').innerHTML = `<div class="tablewrap"><table class="data"><thead><tr><th>Zone</th><th>Mean [${esc(unit)}]</th><th>Min</th><th>at</th><th>Max</th><th>at</th><th>Total [${esc(unit)}]</th><th>Coverage</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

// ---------------- Heatmap ----------------
function renderHeatmap() {
  const frame = needFrame();
  const host = $('hmChart');
  hmChart?.dispose(); hmChart = null;
  if (!frame) { host.innerHTML = '<div class="empty">Load data in the Explorer first.</div>'; return; }
  host.innerHTML = '';
  const metric = $('hmMetric').value;
  if (!frame.has(metric)) {
    host.innerHTML = `<div class="empty">“${esc(METRICS[metric].label)}” is not loaded for this zone. Turn on the matching Explorer panel, or use Compare.</div>`;
    return;
  }
  const tz = displayTz();
  const unit = { MWh: 'MW', GWh: 'GW', TWh: 'GW' }[state.unit] ?? state.unit; // hourly energy = average power
  const R = resample(frame, [metric], { res: 'hour', tz, unit, levelUnit: 'GWh' });
  const col = R.cols[metric];
  const days = []; const dayIdx = new Map(); const data = [];
  let lo = Infinity; let hi = -Infinity;
  R.t.forEach((t, i) => {
    const day = Math.floor(t / DAY);
    if (!dayIdx.has(day)) { dayIdx.set(day, days.length); days.push(fmtLocal(day * DAY, 'day')); }
    const v = col.values[i];
    if (Number.isNaN(v)) return;
    lo = Math.min(lo, v); hi = Math.max(hi, v);
    data.push([dayIdx.get(day), new Date(t).getUTCHours(), +v.toFixed(2)]);
  });
  const diverging = lo < 0;
  const M = Math.max(Math.abs(lo), Math.abs(hi));
  hmChart = echarts.init(host);
  hmChart.setOption({
    animation: false,
    textStyle: { fontFamily: 'Inter, system-ui, sans-serif' },
    grid: { left: 54, right: 90, top: 30, bottom: 70 },
    title: { text: `${METRICS[metric].label} · ${areaLabel(state.zone)} · hour of day in ${tz}`, left: 8, top: 4, textStyle: { fontSize: 13, color: INK.primary } },
    tooltip: { backgroundColor: INK.tooltipBg, borderColor: INK.tooltipBorder, textStyle: { color: INK.primary }, formatter: p => `${days[p.value[0]]} ${String(p.value[1]).padStart(2, '0')}:00<br><b>${fmtNum(p.value[2])}</b> ${esc(col.unit)}` },
    xAxis: { type: 'category', data: days, axisLabel: { color: INK.secondary, fontSize: 10, hideOverlap: true }, splitArea: { show: false } },
    yAxis: { type: 'category', data: Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0')), inverse: true, axisLabel: { color: INK.secondary, fontSize: 10 } },
    visualMap: {
      min: diverging ? -M : lo, max: diverging ? M : hi, calculable: true, orient: 'vertical', right: 8, top: 'middle', itemHeight: 220,
      text: [col.unit, ''], textStyle: { color: INK.secondary, fontSize: 11 },
      inRange: { color: diverging ? INK.heatDiv : INK.heatSeq },
    },
    dataZoom: [{ type: 'slider', xAxisIndex: 0, height: 18, bottom: 16, borderColor: INK.axis, textStyle: { color: INK.secondary } }],
    series: [{ type: 'heatmap', data, progressive: 5000, emphasis: { itemStyle: { borderColor: INK.primary, borderWidth: 1 } } }],
  });
}

// ---------------- Events ----------------
function eventsReady() {
  const f = needFrame();
  ['dfOut', 'exOut', 'nrOut'].forEach(id => { if (!f) $(id).innerHTML = '<div class="hint">Load data in the Explorer first.</div>'; });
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

function eventTable(host, head, rows, spans) {
  host.innerHTML = rows.length
    ? `<div class="tablewrap"><table class="data"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}<th></th></tr></thead><tbody>${rows.map((r, i) => `<tr>${r.map(c => `<td>${c}</td>`).join('')}<td><button class="linkbtn" data-i="${i}">Show ›</button></td></tr>`).join('')}</tbody></table></div>`
    : '<div class="hint">Nothing found with these settings.</div>';
  host.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => goTo(...spans[b.dataset.i]); });
}

const mw = v => fmtNum(v / 1000, 1); // GW display in event tables

function runDunkelflaute() {
  const f = needFrame('dfOut'); if (!f) return;
  const metric = $('dfMetric').value;
  const { events, missing } = findDunkelflaute(f, { metric, threshold: +$('dfThr').value, window: +$('dfWin').value, minHours: +$('dfMin').value });
  if (missing) { $('dfOut').innerHTML = '<div class="hint">Needs generation and installed capacity: open the Explorer with “Capacity factors” on, or reload.</div>'; return; }
  const tz = displayTz();
  eventTable($('dfOut'), ['Start', 'End', 'Hours', 'Mean CF %', 'Min CF %', 'Mean residual GW', 'Peak residual GW', 'Mean price', 'Max price', 'Net import GW'],
    events.map(e => [fmtLocal(e.start + tzOffset(tz, e.start), 'hour'), fmtLocal(e.end + tzOffset(tz, e.end), 'hour'), e.hours, fmtNum(e.meanCf, 1), fmtNum(e.minCf, 1), mw(e.meanResidual), mw(e.maxResidual), fmtNum(e.meanPrice, 0), fmtNum(e.maxPrice, 0), mw(e.meanNetImport)]),
    events.map(e => [e.start, e.end, 12]));
}

function runExtremes() {
  const f = needFrame('exOut'); if (!f) return;
  const [id, mode] = $('exMetric').value.split('|');
  if (!f.has(id)) { $('exOut').innerHTML = '<div class="hint">This metric is not loaded for the current zone.</div>'; return; }
  const tz = displayTz();
  const unit = f.col(id).kind === 'price' ? f.col(id).unit : f.col(id).kind === 'share' ? '%' : 'GW';
  const conv = v => (f.col(id).kind === 'power' ? v / 1000 : v);
  const list = findExtremes(f, tz, id, { n: +$('exN').value, mode });
  eventTable($('exOut'), ['Hour', `Value [${esc(unit)}]`, 'Price', 'Load GW', 'Residual GW', 'Wind+solar GW', 'RES share %', 'Net import GW'],
    list.map(e => [fmtLocal(e.t + tzOffset(tz, e.t), 'hour'), fmtNum(conv(e.value)), fmtNum(e.price, 0), mw(e.load), mw(e.residual), mw(e.vres), fmtNum(e.resShare, 0), mw(e.netImport)]),
    list.map(e => [e.t, e.t + HOUR, 36]));
}

function runPriceRuns() {
  const f = needFrame('nrOut'); if (!f) return;
  const runs = findPriceRuns(f, { threshold: +$('nrThr').value, minHours: +$('nrMin').value });
  const tz = displayTz();
  const total = runs.reduce((s, r) => s + r.hours, 0);
  eventTable($('nrOut'), ['Start', 'End', 'Hours', 'Min price', 'Mean price', 'Wind+solar GW', 'Load GW', 'RES share %', 'Net import GW'],
    runs.map(r => [fmtLocal(r.start + tzOffset(tz, r.start), 'hour'), fmtLocal(r.end + tzOffset(tz, r.end), 'hour'), fmtNum(r.hours, 2), fmtNum(r.minPrice, 2), fmtNum(r.meanPrice, 2), mw(r.meanVres), mw(r.meanLoad), fmtNum(r.meanResShare, 0), mw(r.meanNetImport)]),
    runs.map(r => [r.start, r.end, 12]));
  if (runs.length) $('nrOut').insertAdjacentHTML('afterbegin', `<div class="hint">${runs.length} runs, ${fmtNum(total, 2)} hours in total.</div>`);
}

// ---------------- Statistics ----------------
function renderStats() {
  statChart?.dispose(); statChart = null;
  const f = needFrame('statsOut'); if (!f) return;
  const tz = displayTz();
  const st = computeStats(f, tz);
  const eu = state.unit in ENERGY_UNITS ? state.unit : (state.unit === 'GW' ? 'GWh' : 'MWh');
  const es = ENERGY_UNITS[eu];
  const E = v => fmtNum(v / es, eu === 'MWh' ? 0 : eu === 'GWh' ? 1 : 3);
  const p = st.price;
  const kpi = (v, l) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`;
  const when = t => fmtLocal(t + tzOffset(tz, t), 'hour');
  const priceUnit = p?.unit ?? '€/MWh';
  const html = [];
  html.push(`<div class="cards">`);
  if (p) {
    html.push(`<div class="card"><h3>Prices <span class="hint">${esc(priceUnit)}</span></h3><div class="kpis">
      ${kpi(fmtNum(p.base, 2), 'Baseload average')}${kpi(fmtNum(p.peak, 2), 'Peak (Mon–Fri 08–20)')}${kpi(fmtNum(p.offPeak, 2), 'Off-peak')}
      ${kpi(fmtNum(p.loadWeighted, 2), 'Load-weighted')}${kpi(fmtNum(p.min, 2), 'Minimum')}${kpi(fmtNum(p.max, 2), 'Maximum')}
      ${kpi(fmtNum(p.negHours, 2), 'Hours with negative price')}${kpi(fmtNum(p.captureWind, 2), `Wind capture price (${fmtNum(p.captureRateWind, 0)} %)`)}${kpi(fmtNum(p.captureSolar, 2), `Solar capture price (${fmtNum(p.captureRateSolar, 0)} %)`)}
    </div></div>`);
  }
  const L = st.load; const Rr = st.residual; const NI = st.netImport;
  html.push(`<div class="card"><h3>Demand and trade</h3><div class="kpis">
    ${L ? kpi(E(L.energyMWh) + ' ' + eu, 'Total load') + kpi(fmtNum(L.maxMW / 1000, 1) + ' GW', 'Peak load · ' + when(L.tMax)) + kpi(fmtNum(L.minMW / 1000, 1) + ' GW', 'Minimum load · ' + when(L.tMin)) : ''}
    ${Rr ? kpi(fmtNum(Rr.maxMW / 1000, 1) + ' GW', 'Peak residual load · ' + when(Rr.tMax)) + kpi(fmtNum(Rr.minMW / 1000, 1) + ' GW', 'Min residual load · ' + when(Rr.tMin)) : ''}
    ${NI ? kpi(E(NI.energyMWh) + ' ' + eu, 'Net physical imports') + kpi(fmtNum(NI.maxMW / 1000, 1) + ' GW', 'Max net import') : ''}
    ${st.resShare ? kpi(fmtNum(st.resShare.meanMW, 1) + ' %', 'Mean renewable share (time avg.)') : ''}
  </div></div>`);
  html.push('</div>');
  if (st.gen.length) {
    const rows = st.gen.map(g => `<tr><td><span class="sw" style="background:${PSR[g.psr]?.color ?? '#888'}"></span>${esc(g.name)}</td><td>${E(g.energyMWh)}</td><td>${fmtNum(g.share, 1)}</td><td>${fmtNum(g.meanMW, 0)}</td><td>${fmtNum(g.maxMW, 0)}</td><td>${fmtNum(g.capacityMW, 0)}</td><td>${fmtNum(g.cf, 1)}</td><td>${fmtNum(g.capturePrice, 2)}</td><td>${Math.round(g.coverage * 100)} %</td></tr>`);
    html.push(`<div class="card wide" style="margin-top:12px"><h3>Generation by production type <span class="hint">${esc(areaLabel(f.area))} · ${state.from} → ${state.to}</span></h3>
      <div id="statBars" style="height:${Math.max(160, st.gen.length * 24 + 40)}px"></div>
      <div class="tablewrap"><table class="data"><thead><tr><th>Type</th><th>Energy [${eu}]</th><th>Share %</th><th>Mean MW</th><th>Max MW</th><th>Capacity MW</th><th>Cap. factor %</th><th>Capture price [${esc(priceUnit)}]</th><th>Coverage</th></tr></thead>
      <tbody>${rows.join('')}<tr><td><b>Total generation</b></td><td><b>${E(st.totalGenMWh)}</b></td><td>100</td><td colspan="6"></td></tr></tbody></table></div></div>`);
  }
  $('statsOut').innerHTML = html.join('');
  const bars = st.gen.filter(g => !g.cons);
  if (bars.length) {
    statChart = echarts.init($('statBars'));
    statChart.setOption({
      animation: false, textStyle: { fontFamily: 'Inter, system-ui, sans-serif' },
      grid: { left: 150, right: 60, top: 10, bottom: 24 },
      tooltip: { trigger: 'item', backgroundColor: INK.tooltipBg, borderColor: INK.tooltipBorder, textStyle: { color: INK.primary }, formatter: q => `${esc(q.name)}: <b>${E(q.value * es)}</b> ${eu} (${fmtNum(bars[q.dataIndex].share, 1)} %)` },
      xAxis: { type: 'value', name: eu, nameTextStyle: { color: INK.secondary }, axisLabel: { color: INK.secondary }, splitLine: { lineStyle: { color: INK.grid } } },
      yAxis: { type: 'category', inverse: true, data: bars.map(g => g.name), axisLabel: { color: INK.primary, fontSize: 11 }, axisTick: { show: false }, axisLine: { show: false } },
      series: [{ type: 'bar', barWidth: '60%', data: bars.map(g => ({ value: g.energyMWh / es, itemStyle: { color: PSR[g.psr]?.color ?? '#888', borderRadius: [0, 6, 6, 0] } })),
        label: { show: true, position: 'right', color: INK.primary, fontSize: 11, formatter: q => `${fmtNum(bars[q.dataIndex].share, 1)} %` } }],
    });
  }
}

// ---------------- Download ----------------
const RAW_RE = /^(gen:B\d\d(:cons)?|load(:fcst)?|price(:\w+)?|cap:B\d\d|wsf:B\d\d|flow:.*|sched:.*|netpos|hydro|imb(:\w+)?|imbvol)$/;

async function runDownload() {
  const zones = getDlZones();
  const ds = [...$('dlDatasets').querySelectorAll('input:checked')].map(i => i.value);
  const derived = $('dlDerived').checked;
  const fmt = $('dlFormat').value;
  if (!zones.length || !ds.length) return message('warn', 'Pick at least one zone and one dataset.');
  const btn = $('dlRun'); btn.disabled = true;
  const out = $('dlOut');
  const tables = [];
  try {
    for (let k = 0; k < zones.length; k++) {
      out.textContent = `Loading ${zones[k]} (${k + 1}/${zones.length})…`;
      const { start, end } = rangeUtc(zones[0]);
      const f = await app.loader.load(zones[k], ds, start, end, (d, t) => { out.textContent = `Loading ${zones[k]} (${k + 1}/${zones.length}): ${d}/${t} chunks`; });
      const ids = [...f.cols.keys()].filter(id => RAW_RE.test(id) || (derived && !id.startsWith('cap:')) || (id.startsWith('cap:') && ds.includes('cap')));
      const R = resampleFor(f, ids, zones[0]);
      tables.push({ zone: zones[k], R, ids: ids.filter(id => R.cols[id]), errors: f.errors });
    }
    const stamp = `${state.from}_${state.to}_${state.res}`;
    if (fmt === 'xlsx') {
      out.textContent = 'Building Excel file…';
      if (!window.XLSX) await loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
      const wb = XLSX.utils.book_new();
      const about = [['ENTSO-E Power Explorer export'], ['Source', 'ENTSO-E Transparency Platform (transparency.entsoe.eu)'], ['Period', `${state.from} to ${state.to} (inclusive)`],
        ['Resolution', state.res], ['Units', `${state.unit} for power/energy series; prices as published`], ['Time zone', tables[0]?.R.tz], ['Generated', new Date().toISOString()],
        ['Note', 'MW = average power over the interval; MWh/GWh/TWh = energy within the interval. Net imports: + import. Net position: + export.'],
        ['Licence', "Items on ENTSO-E's List of Data Available for Free Re-use (e.g. physical flows, balancing data) are CC BY 4.0: credit ENTSO-E Transparency Platform and state that values were aggregated. Day-ahead prices, actual load, generation and capacity are not on that list: re-publication needs the primary data owner's agreement."]];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(about), 'About');
      for (const t of tables) {
        const head = [`Time (${t.R.tz})`, 'Time (UTC)', ...t.ids.map(id => `${t.R.cols[id].label} [${t.R.cols[id].unit}]`)];
        const rows = t.R.t.map((tt, i) => [
          { t: 'n', v: tt / DAY + 25569, z: 'yyyy-mm-dd hh:mm' }, { t: 'n', v: t.R.tUtc[i] / DAY + 25569, z: 'yyyy-mm-dd hh:mm' },
          ...t.ids.map(id => { const v = t.R.cols[id].values[i]; return Number.isNaN(v) ? null : +v.toFixed(3); }),
        ]);
        const ws = XLSX.utils.aoa_to_sheet([head, ...rows]);
        ws['!cols'] = head.map((h, j) => ({ wch: j < 2 ? 17 : Math.min(28, Math.max(10, h.length)) }));
        ws['!freeze'] = { xSplit: 1, ySplit: 1 };
        XLSX.utils.book_append_sheet(wb, ws, t.zone.slice(0, 31));
      }
      XLSX.writeFile(wb, `entsoe_${zones.join('-')}_${stamp}.xlsx`);
    } else if (fmt === 'csv-wide') {
      const R0 = tables[0].R;
      const head = [`time_local (${R0.tz})`, 'time_utc', ...tables.flatMap(t => t.ids.map(id => `${t.zone} | ${t.R.cols[id].label} [${t.R.cols[id].unit}]`))];
      const lines = [head.map(csvCell).join(',')];
      for (let i = 0; i < R0.t.length; i++) {
        lines.push([fmtLocal(R0.t[i], state.res === 'month' || state.res === 'year' ? state.res : 'hour'), new Date(R0.tUtc[i]).toISOString(),
          ...tables.flatMap(t => t.ids.map(id => { const v = t.R.cols[id].values[i]; return Number.isNaN(v) || v === undefined ? '' : +v.toFixed(3); }))].map(csvCell).join(','));
      }
      download(`entsoe_${zones.join('-')}_${stamp}.csv`, lines.join('\n'), 'text/csv');
    } else {
      const lines = ['zone,series_id,series,unit,time_local,time_utc,value'];
      for (const t of tables) for (const id of t.ids) {
        const c = t.R.cols[id];
        t.R.t.forEach((tt, i) => {
          const v = c.values[i]; if (Number.isNaN(v)) return;
          lines.push([t.zone, id, c.label, c.unit, fmtLocal(tt, 'hour'), new Date(t.R.tUtc[i]).toISOString(), +v.toFixed(3)].map(csvCell).join(','));
        });
      }
      download(`entsoe_${zones.join('-')}_${stamp}_long.csv`, lines.join('\n'), 'text/csv');
    }
    const errs = tables.flatMap(t => t.errors || []);
    out.textContent = `Done: ${tables.length} zone(s), ${tables.reduce((s, t) => s + t.ids.length, 0)} series.` + (errs.length ? ` ${errs.length} chunk(s) failed.` : '');
  } catch (e) {
    out.textContent = '';
    message('error', esc(e.message));
  } finally { btn.disabled = false; }
}

// ---------------- Setup ----------------
function initSettings() {
  const s = app.settings;
  $('relayUrl').value = s.relayUrl; $('token').value = s.token; $('passphrase').value = s.passphrase || ''; $('remember').checked = s.remember; $('mode').value = s.mode;
  const read = () => ({ relayUrl: $('relayUrl').value.trim().replace(/\/+$/, ''), token: $('token').value.trim(), passphrase: $('passphrase').value, remember: $('remember').checked, mode: $('mode').value });
  $('saveSettings').onclick = async () => {
    Object.assign(app.settings, read());
    saveSettings(app.settings);
    let note = '';
    if (app.settings.passphrase && app.snapshot.manifest?.crypto) {
      $('settingsOut').textContent = 'Checking passphrase…';
      note = (await app.snapshot.unlock(app.settings.passphrase)) ? ' Private snapshot unlocked.' : ' ✗ The passphrase does not open the private snapshot.';
    } else if (app.settings.passphrase) {
      note = ' (No private snapshot published yet.)';
    } else {
      app.snapshot.key = null;
    }
    rebuildLoader();
    renderSnapInfo();
    $('settingsOut').textContent = 'Saved.' + note + (app.settings.remember ? '' : ' Token and passphrase are kept for this browser session only.');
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
    if (!s2.relayUrl || !s2.token) { $('settingsOut').textContent = 'Enter the relay URL and token first.'; return; }
    $('settingsOut').textContent = 'Testing…';
    try {
      const h = await fetch(s2.relayUrl + '/health');
      if (!h.ok) throw new Error(`Relay answered HTTP ${h.status}`);
      const c = new EntsoeClient(relayTransport(s2.relayUrl, s2.token), { retries: 2 });
      const end = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - DAY;
      const docs = await c.query({ documentType: 'A65', processType: 'A16', outBiddingZone_Domain: AREA_BY_KEY.FR.code, periodStart: toPeriodString(end - DAY), periodEnd: toPeriodString(end) });
      const pts = docs.reduce((n, d) => n + d.timeSeries.reduce((m, ts) => m + ts.periods.reduce((k, p) => k + p.points.length, 0), 0), 0);
      $('settingsOut').textContent = `✓ Relay and token work (test: French load, ${pts} data points). Remember to Save.`;
    } catch (e) {
      let hint = '';
      if (/Failed to fetch|Load failed|NetworkError|Network error/i.test(e.message)) hint = ' The relay could not be reached from this page: check the relay URL, or whether the Worker is running the relay code (/health should answer {"ok":true}).';
      else if (e.status >= 500 || e.retryable) hint = ' Your relay reached ENTSO-E, but ENTSO-E\'s servers are slow or overloaded right now (not a problem with your setup). Try again later; the dashboard retries automatically and falls back to saved data meanwhile.';
      else if (e.status === 401 || e.status === 403) hint = ' ENTSO-E rejected the token: check it on the Transparency Platform (My Account Settings).';
      $('settingsOut').textContent = '✗ ' + e.message + hint;
    }
  };
  $('clearCache').onclick = async () => {
    await idbStore.clear().catch(() => {});
    app.loader.mem.clear();
    $('settingsOut').textContent = 'Browser cache cleared.';
  };
}

function renderSnapInfo() {
  const s = app.snapshot.summary();
  const priv = s?.encrypted ? `<br>Private, encrypted: ${s.encrypted} chunks of ${s.privateDatasets.map(d => DATASETS[d]?.label ?? d).join('; ')}. <b>${s.unlocked ? '🔓 Unlocked' : '🔒 Locked: enter your passphrase above'}</b>.` : '';
  $('snapInfo').innerHTML = s
    ? `Updated ${new Date(s.generated).toLocaleString('en-GB')}. ${s.chunks} chunks, ${esc(s.first)} → ${esc(s.last)}.<br>Zones: <b>${s.areas.map(a => a.replace('_', '-')).join(', ')}</b><br>Open (CC BY 4.0, no token needed): ${s.datasets.map(d => DATASETS[d]?.label ?? d).join('; ')}.${priv}<br>Edit <code>snapshot.config.json</code> in the repository to change zones.`
    : 'No snapshot published yet. It appears after the GitHub Actions workflow has run with the <code>ENTSOE_API_KEY</code> secret set.';
  sourceBadge();
}

