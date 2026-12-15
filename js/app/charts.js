// ECharts option builders for the Explorer panels (all share one time axis).
import { PSR, GROUPS, PALETTE, OTHER_COLOR, psrOrder } from '../core/psr.js';
import { AREA_BY_KEY } from '../core/areas.js';
import { fmtNum } from './format.js';
import { fmtLocal } from '../core/time.js';
import { THEME, alpha } from './theme.js';

// Chart ink follows the active theme (theme.js mutates THEME in place).
export const INK = THEME;
const COARSE = new Set(['day', 'week', 'month', 'year']);

// ---------- panel catalogue ----------
// `help` explains each panel in plain words; `color` is its accent in the UI.
export const PANELS = [
  { id: 'balance', title: 'Demand vs supply', color: '#ef6b5b', datasets: () => ['load', 'gen'], on: false,
    help: 'Demand (what was consumed) against the electricity produced inside the zone. Red band: demand above domestic production, covered by imports. Green band: production above demand, exported.' },
  { id: 'gen', title: 'Generation mix', color: '#e8892b', datasets: o => ['gen', 'load', ...(o.imports ? [o.sched ? 'sched' : 'flows'] : [])], on: true,
    help: 'Which power plants produced the electricity, stacked by type (gas, nuclear, wind, solar…). The black line is total demand: any gap is filled by imports.' },
  { id: 'price', title: 'Day-ahead price', color: '#7c8cff', datasets: () => ['price'], on: true,
    help: 'The wholesale price set each day for every hour of the next day, in euros per megawatt-hour. Prices can go below zero when there is more sun or wind than the grid needs.' },
  { id: 'border', title: 'Cross-border net imports', color: '#257de0', datasets: o => [o.sched ? 'sched' : 'flows'], on: true,
    help: 'Electricity flowing in from (above zero) or out to (below zero) each neighbouring zone through the interconnectors.' },
  { id: 'load', title: 'Load and residual load', color: '#c9cdd8', datasets: () => ['load', 'gen'], on: true,
    help: 'Load is how much electricity was consumed. Residual load is what is left after wind and solar: the part that other plants or imports must cover.' },
  { id: 'vres', title: 'Wind and solar', color: '#16a085', datasets: o => ['gen', ...(o.fcst ? ['wsf'] : [])], on: true,
    help: 'Actual wind and solar production (solid) compared with what was forecast the day before (dashed).' },
  { id: 'cf', title: 'Capacity factors', color: '#2f7d32', datasets: () => ['gen', 'cap'], on: false,
    help: 'How hard wind and solar plants worked, as a % of what they could produce at full power. Very low values for days in a row are a "dunkelflaute".' },
  { id: 'netpos', title: 'Net position (day-ahead)', color: '#6a4ce2', datasets: () => ['netpos'], on: false,
    help: 'Whether the zone planned to be a net exporter (above zero) or importer (below zero) in the day-ahead market.' },
  { id: 'err', title: 'Forecast errors', color: '#8a5a00', datasets: () => ['load', 'gen', 'wsf'], on: false,
    help: 'Actual value minus the day-ahead forecast, for demand, wind and solar. Big errors must be balanced at short notice.' },
  { id: 'hydro', title: 'Hydro reservoir filling', color: '#1f5fa8', datasets: () => ['hydro'], on: false,
    help: 'Energy stored as water in hydro reservoirs, reported weekly.' },
  { id: 'imb', title: 'Imbalance prices', color: '#ec4647', datasets: () => ['imb'], on: false,
    help: 'The price paid by market players who produced or consumed more or less than they announced. Spikes show stress in real time.' },
  { id: 'imbvol', title: 'Imbalance volume', color: '#9b59b6', datasets: () => ['imbvol'], on: false,
    help: 'How much the grid as a whole was out of balance (surplus above zero, deficit below) and had to be corrected by the grid operator.' },
];

// Narrow screens: legend under the chart instead of on the right.
// narrow charts (phones, or the Explorer's column beside the map): legend under the chart, small margins
export const isCompact = () => typeof window !== 'undefined' && window.innerWidth < 760;

// ---------- helpers ----------
function pairs(R, values, { step = true } = {}) {
  const out = new Array(R.t.length);
  for (let i = 0; i < R.t.length; i++) {
    const v = values[i];
    out[i] = [R.t[i], Number.isNaN(v) ? null : v];
  }
  if (step && R.t.length) out.push([R.xMax, out[out.length - 1][1]]);
  return out;
}

function lineSeries(R, name, values, color, extra = {}) {
  const coarse = COARSE.has(R.res);
  const { lineStyle, glow, ...rest } = extra;
  // "glow": luminous line with a fading gradient under it (main single-series panels)
  const glowStyle = glow && /^#/.test(color) ? {} : {};
  const glowArea = glow && /^#/.test(color) && typeof echarts !== 'undefined' && !rest.areaStyle
    ? { areaStyle: { origin: 'start', color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: alpha(color, 0.14) }, { offset: 1, color: alpha(color, 0) }]) } } : {};
  return {
    name, type: 'line', data: pairs(R, values, { step: !coarse }), step: coarse ? false : 'end', showSymbol: false,
    symbolSize: 8, itemStyle: { color }, connectNulls: false, emphasis: { disabled: true },
    ...glowArea, ...rest, lineStyle: { width: 2, color, ...glowStyle, ...(lineStyle || {}) },
  };
}

function stackSeries(R, name, values, color, stack) {
  const coarse = COARSE.has(R.res);
  if (coarse) {
    return { name, type: 'bar', stack, data: pairs(R, values, { step: false }), itemStyle: { color, borderColor: INK.bg, borderWidth: 0.5 }, barCategoryGap: '8%', stackStrategy: 'samesign', emphasis: { disabled: true } };
  }
  return {
    name, type: 'line', stack, stackStrategy: 'samesign', step: 'end', showSymbol: false, data: pairs(R, values),
    lineStyle: { width: 0 }, areaStyle: { color, opacity: 0.92 }, itemStyle: { color }, emphasis: { disabled: true },
  };
}

// Which chart the mouse is over: while following the pointer, only that chart shows its box.
let hoveredChart = null;
if (typeof document !== 'undefined') {
  document.addEventListener('mousemove', e => { hoveredChart = e.target.closest?.('.chart') ?? null; }, { passive: true });
}
// When pinned (click), every panel shows its box at the pinned time.
let pinned = false;
export function setPinned(v) { pinned = v; }

function tooltipFormatter(R, unitOf) {
  return params => {
    if (!params.length) return '';
    const t = params[0].value[0];
    const vals = params.filter(p => p.value[1] !== null && p.value[1] !== undefined && p.seriesName);
    const maxAbs = Math.max(0, ...vals.map(p => Math.abs(p.value[1])));
    const rows = vals.slice().reverse()
      .filter(p => vals.length <= 6 || Math.abs(p.value[1]) >= maxAbs * 0.002) // hide zero rows in long lists
      .map(p => {
        const u = unitOf(p.seriesName);
        return `<tr><td style="padding:0;white-space:nowrap"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${p.color};margin-right:5px"></span>${p.seriesName}</td><td style="text-align:right;padding:0 0 0 10px;white-space:nowrap;font-variant-numeric:tabular-nums">${fmtNum(p.value[1])} <span style="color:${INK.secondary}">${u}</span></td></tr>`;
      });
    return `<div style="font-weight:600;margin-bottom:2px">${pinned ? '📌 ' : ''}${fmtLocal(t, R.res)}</div><table style="font-size:11px;line-height:1.3;border-collapse:collapse">${rows.join('')}</table>`;
  };
}

// Box next to the pointer (right of it, or left near the right edge), always inside its own panel,
// so boxes of different panels never overlap.
function tooltipPosition() {
  return (point, params, dom, rect, size) => {
    const active = pinned || dom.closest('.chart') === hoveredChart;
    dom.style.visibility = active ? 'visible' : 'hidden';
    const [w, h] = size.contentSize;
    const [vw, vh] = size.viewSize;
    let x = point[0] + 16;
    if (x + w > vw - 2) x = point[0] - w - 16;
    x = Math.max(0, Math.min(x, vw - w - 2));
    const y = Math.max(0, Math.min(point[1] - h / 2, vh - h - 2));
    return [x, y];
  };
}

export function baseOption(R, { unit, slider = false, legend = true, tooltipUnits, right = 214 }) {
  const compact = isCompact();
  const legendOpt = !legend ? { show: false } : compact ? {
    type: 'scroll', orient: 'horizontal', left: 4, right: 4, bottom: 2, itemWidth: 10, itemHeight: 8, itemGap: 10,
    textStyle: { fontSize: 10.5, color: INK.primary }, pageIconSize: 9, icon: 'roundRect',
  } : {
    type: 'scroll', orient: 'vertical', right: 4, top: 6, bottom: 6, itemWidth: 12, itemHeight: 10, itemGap: 7,
    textStyle: { fontSize: 11, color: INK.primary, width: 168, overflow: 'truncate' }, pageIconSize: 9, icon: 'roundRect', tooltip: { show: true },
  };
  const legendRow = compact && legend ? 26 : 0;
  return {
    animation: false,
    useUTC: true,
    textStyle: { fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
    grid: compact
      ? { left: 50, right: 12, top: 22, bottom: (slider ? 62 : 24) + legendRow, containLabel: false }
      : { left: 70, right, top: 22, bottom: slider ? 62 : 24, containLabel: false },
    legend: legendOpt,
    tooltip: {
      trigger: 'axis', confine: true, axisPointer: { type: 'line', lineStyle: { color: '#8a8f98', width: 1 } },
      backgroundColor: INK.tooltipBg, borderColor: INK.tooltipBorder, borderRadius: 12, textStyle: { color: INK.primary, fontSize: 11 },
      padding: [7, 10], extraCssText: 'box-shadow:0 12px 32px rgba(0,0,0,.28);backdrop-filter:blur(8px);',
      position: tooltipPosition(),
      formatter: tooltipFormatter(R, tooltipUnits || (() => unit)),
    },
    toolbox: { show: true, right: -60, top: -60, itemSize: 1, feature: { dataZoom: { yAxisIndex: 'none' } } },
    xAxis: {
      type: 'time', min: R.xMin, max: R.xMax,
      axisLabel: { color: INK.secondary, hideOverlap: true, fontSize: 11 },
      axisLine: { lineStyle: { color: INK.axis } }, axisTick: { lineStyle: { color: INK.axis } }, splitLine: { show: false },
    },
    yAxis: {
      type: 'value', name: unit, nameLocation: 'end', nameGap: 6, nameTextStyle: { color: INK.secondary, fontSize: 11, align: isCompact() ? 'left' : 'right', padding: isCompact() ? [0, 0, 0, -40] : 0 }, // phones: keep the unit inside the narrow left margin
      axisLabel: { color: INK.secondary, fontSize: 11, formatter: v => fmtNum(v, Math.abs(v) >= 100 || v === 0 ? 0 : undefined) },
      splitLine: { lineStyle: { color: INK.grid } }, scale: false,
    },
    dataZoom: [
      { type: 'inside', filterMode: 'none', zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false, moveOnMouseMove: false },
      ...(slider ? [{ type: 'slider', filterMode: 'none', height: 22, bottom: 8 + legendRow, fillerColor: alpha(INK.accent, 0.14), handleStyle: { color: INK.bg, borderColor: INK.accent }, moveHandleStyle: { color: INK.accent, opacity: 0.3 }, dataBackground: { lineStyle: { color: alpha(INK.accent, 0.5) }, areaStyle: { color: alpha(INK.accent, 0.12) } }, selectedDataBackground: { lineStyle: { color: INK.accent }, areaStyle: { color: alpha(INK.accent, 0.25) } }, borderColor: INK.axis, textStyle: { color: INK.secondary, fontSize: 10 }, labelFormatter: v => fmtLocal(v, R.res === '15min' ? 'hour' : R.res) }] : []),
    ],
    series: [],
  };
}

const zeroLine = () => ({ silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: '#9aa0a6', width: 1, type: 'solid' }, data: [{ yAxis: 0 }] });

function unitOfCols(R, ids) {
  for (const id of ids) if (R.cols[id]) return R.cols[id].unit;
  return '';
}

/**
 * Borders of the zone, the colour each one gets and whether it is folded into "Other".
 * Shared by the border panel and the 3D map so a neighbour has the same colour in both.
 */
export function borderLayout(R, area, sched) {
  const pre = sched ? 'netsched:' : 'netflow:';
  const borderIds = Object.keys(R.cols).filter(id => id.startsWith(pre) && id !== pre + 'total');
  const vol = id => R.cols[id].values.reduce((s, x) => s + (Number.isNaN(x) ? 0 : Math.abs(x)), 0);
  const ranked = [...borderIds].sort((a, b) => vol(b) - vol(a));
  const shown = ranked.length > 8 ? ranked.slice(0, 7) : ranked;
  const rest = ranked.filter(id => !shown.includes(id));
  const order = AREA_BY_KEY[area]?.neighbours ?? [];
  shown.sort((a, b) => order.indexOf(a.slice(pre.length)) - order.indexOf(b.slice(pre.length)));
  const color = {};
  shown.forEach((id, k) => { color[id] = PALETTE[k]; });
  rest.forEach(id => { color[id] = OTHER_COLOR; });
  return { pre, borderIds, shown, rest, color };
}

// ---------- panel builders: return {option, ids} or null when no data ----------
export function buildPanel(panelId, R, frame, opts) {
  const c = id => R.cols[id];
  const v = id => R.cols[id]?.values;
  const area = frame.area;

  switch (panelId) {
    case 'gen': {
      const genIds = Object.keys(R.cols).filter(id => /^gen:B\d\d(:cons)?$/.test(id));
      if (!genIds.length) return null;
      const unit = unitOfCols(R, genIds);
      const opt = baseOption(R, { unit, slider: opts.slider });
      const series = [];
      if (opts.group) {
        const groups = new Map();
        for (const id of genIds) {
          const psr = id.slice(4, 7);
          const g = id.endsWith(':cons') ? 'Storage' : (PSR[psr]?.group ?? 'Other');
          const key = id.endsWith(':cons') ? `${g} (consumption)` : g;
          const arr = groups.get(key) ?? { g, vals: new Float64Array(R.t.length).fill(NaN) };
          const src = v(id);
          for (let i = 0; i < src.length; i++) if (!Number.isNaN(src[i])) arr.vals[i] = (Number.isNaN(arr.vals[i]) ? 0 : arr.vals[i]) + src[i];
          groups.set(key, arr);
        }
        [...groups.entries()].sort((a, b) => GROUPS[a[1].g].order - GROUPS[b[1].g].order)
          .forEach(([name, { g, vals }]) => series.push(stackSeries(R, name, vals, GROUPS[g].color, 'gen')));
      } else {
        genIds.sort((a, b) => psrOrder(a.slice(4, 7)) - psrOrder(b.slice(4, 7)))
          .forEach(id => series.push(stackSeries(R, c(id).label, v(id), PSR[id.slice(4, 7)]?.color ?? '#888', 'gen')));
      }
      const netId = opts.sched ? 'netsched:total' : 'netflow:total';
      if (opts.imports && c(netId)) {
        const s = stackSeries(R, 'Net imports', v(netId), OTHER_COLOR, 'gen');
        if (s.areaStyle) s.areaStyle = { color: OTHER_COLOR, opacity: 0.45 };
        series.push(s);
      }
      if (c('load')) series.push(lineSeries(R, 'Load', v('load'), INK.primary, { z: 5, lineStyle: { width: 1.6 } }));
      if (opts.fcst && c('load:fcst')) series.push(lineSeries(R, 'Load forecast', v('load:fcst'), '#6a4ce2', { z: 5, lineStyle: { width: 1.2, type: 'dashed' } }));
      opt.series = series;
      return { option: opt, ids: [...genIds, netId, 'load', 'load:fcst'].filter(c), sub: `${unit} · stacked by production type` };
    }

    case 'balance': {
      const L = v('load'); const G = v('gen:total');
      if (!L || !G) return null;
      const unit = c('load').unit;
      const opt = baseOption(R, { unit, slider: opts.slider });
      const n = R.t.length;
      const base = new Float64Array(n); const short = new Float64Array(n); const sur = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const l = L[i]; const g = G[i];
        if (Number.isNaN(l) || Number.isNaN(g)) { base[i] = short[i] = sur[i] = NaN; continue; }
        base[i] = Math.min(l, g); short[i] = Math.max(l - g, 0); sur[i] = Math.max(g - l, 0);
      }
      // the gap between the two lines, as a band: red where demand is above production, green where below
      const band = (name, vals, color) => ({ ...lineSeries(R, name, vals, color, { stack: 'bal', lineStyle: { width: 0 }, areaStyle: { color, opacity: 0.38 } }), stackStrategy: 'all' });
      opt.series = [
        { ...lineSeries(R, '', base, 'rgba(0,0,0,0)', { stack: 'bal', lineStyle: { width: 0 } }), stackStrategy: 'all', legendHoverLink: false },
        band('Shortfall · imported', short, '#ef5350'),
        band('Surplus · exported', sur, '#2fbf71'),
        lineSeries(R, 'Domestic production', G, '#e8892b', { z: 4, lineStyle: { width: 1.8 } }),
        lineSeries(R, 'Demand', L, INK.primary, { z: 5, lineStyle: { width: 2 } }),
      ];
      opt.legend = { ...opt.legend, data: ['Demand', 'Domestic production', 'Shortfall · imported', 'Surplus · exported'] };
      let lo = Infinity; for (const x of base) if (x < lo) lo = x;
      if (Number.isFinite(lo) && lo > 0) opt.yAxis.min = Math.floor(lo * 0.9 / 1000) * 1000; // the lines fill the height: the gap is what matters
      opt.tooltip.formatter = (f => ps => f(ps.filter(x => !/^(Shortfall|Surplus)/.test(x.seriesName) || x.value[1] > 0)))(opt.tooltip.formatter); // only the band that applies
      return { option: opt, ids: ['load', 'gen:total'].filter(c), sub: `${unit} · red: demand above production · green: surplus` };
    }

    case 'price': {
      const zoneIds = Object.keys(R.cols).filter(id => id.startsWith('price:'));
      if (zoneIds.length > 1) {
        // a country with several bidding zones: one line per zone, fixed colour per zone
        const order = AREA_BY_KEY[area]?.priceZones ?? [];
        zoneIds.sort((x, y) => order.indexOf(x.slice(6)) - order.indexOf(y.slice(6)));
        const unit = c(zoneIds[0]).unit;
        const opt = baseOption(R, { unit, slider: opts.slider });
        opt.series = zoneIds.map((id, k) => lineSeries(R, c(id).label, v(id), k < PALETTE.length ? PALETTE[order.indexOf(id.slice(6)) % PALETTE.length] : OTHER_COLOR, k === 0 ? { markLine: zeroLine() } : { lineStyle: { width: 1.6 } }));
        opt.yAxis.scale = true;
        return { option: opt, ids: zoneIds, sub: `${unit} · one line per bidding zone (no national price)` };
      }
      if (!c('price')) return null;
      const opt = baseOption(R, { unit: c('price').unit, slider: opts.slider, legend: false });
      const p = v('price');
      const s = lineSeries(R, c('price').label, p, INK.price, { markLine: zeroLine(), glow: true });
      const negVals = Float64Array.from(p, x => (x < 0 ? x : NaN));
      const neg = lineSeries(R, 'Negative price', negVals, INK.negative, { areaStyle: { color: INK.negative, opacity: 0.4, origin: 0 }, lineStyle: { width: 0 }, tooltip: { show: false } });
      opt.series = [neg, s];
      opt.tooltip.formatter = ((f) => ps => f(ps.filter(x => x.seriesName !== 'Negative price')))(opt.tooltip.formatter);
      opt.yAxis.scale = true;
      return { option: opt, ids: ['price'], sub: `${c('price').unit} · negative prices in green${AREA_BY_KEY[area]?.priceKey ? ' · ' + c('price').label : ''}` };
    }

    case 'load': {
      if (!c('load')) return null;
      const unit = c('load').unit;
      const opt = baseOption(R, { unit, slider: opts.slider });
      const s = [lineSeries(R, 'Load', v('load'), INK.primary)];
      if (opts.fcst && c('load:fcst')) s.push(lineSeries(R, 'Load forecast', v('load:fcst'), '#6a4ce2', { lineStyle: { type: 'dashed', width: 1.5 } }));
      if (c('residual')) s.push(lineSeries(R, 'Residual load', v('residual'), '#f47230', { areaStyle: { color: '#f47230', opacity: 0.12 } }));
      if (c('gen:vres')) s.push(lineSeries(R, 'Wind + solar', v('gen:vres'), '#3ddc97', { lineStyle: { width: 1.5 } }));
      opt.series = s;
      return { option: opt, ids: ['load', 'load:fcst', 'residual', 'gen:vres'].filter(c), sub: `${unit} · residual = load − wind − solar` };
    }

    case 'vres': {
      const ids = ['gen:wind', 'gen:solar'].filter(c);
      if (!ids.length) return null;
      const unit = unitOfCols(R, ids);
      const opt = baseOption(R, { unit, slider: opts.slider });
      const s = [];
      if (c('gen:wind')) s.push(lineSeries(R, 'Wind', v('gen:wind'), '#2bb8a4', { glow: true }));
      if (opts.fcst && c('wsf:wind')) s.push(lineSeries(R, 'Wind forecast', v('wsf:wind'), '#2bb8a4', { lineStyle: { type: 'dashed', width: 1.3 } }));
      if (c('gen:solar')) s.push(lineSeries(R, 'Solar', v('gen:solar'), '#f2b51d', { glow: true }));
      if (opts.fcst && c('wsf:B16')) s.push(lineSeries(R, 'Solar forecast', v('wsf:B16'), '#f2b51d', { lineStyle: { type: 'dashed', width: 1.3 } }));
      opt.series = s;
      return { option: opt, ids: ['gen:wind', 'wsf:wind', 'gen:solar', 'wsf:B16'].filter(c), sub: `${unit} · actual (solid) vs day-ahead forecast (dashed)` };
    }

    case 'cf': {
      const ids = ['cf:wind', 'cf:solar', 'cf:vres'].filter(c);
      if (!ids.length) return null;
      const opt = baseOption(R, { unit: '%', slider: opts.slider });
      const colors = { 'cf:wind': '#2bb8a4', 'cf:solar': '#f2b51d', 'cf:vres': '#5b7cff' };
      opt.series = ids.map(id => lineSeries(R, c(id).label.replace(' capacity factor', ''), v(id), colors[id], id === 'cf:vres' ? {
        markLine: { silent: true, symbol: 'none', lineStyle: { color: '#8a8f98', type: 'dashed' }, label: { formatter: `${opts.dfThreshold ?? 10} %`, color: INK.secondary, fontSize: 10 }, data: [{ yAxis: opts.dfThreshold ?? 10 }] },
      } : {}));
      opt.yAxis.max = v => Math.min(100, Math.ceil(v.max / 10) * 10);
      return { option: opt, ids, sub: '% of installed capacity · dashed line = dunkelflaute threshold' };
    }

    case 'border': {
      // biggest 7 borders by volume individually, the rest folded into "Other"
      const { pre, borderIds, shown, rest, color } = borderLayout(R, area, opts.sched);
      if (!borderIds.length) return null;
      const unit = unitOfCols(R, borderIds);
      const opt = baseOption(R, { unit, slider: opts.slider });
      const s = shown.map(id => stackSeries(R, c(id).label, v(id), color[id], 'b'));
      if (rest.length) {
        const vals = new Float64Array(R.t.length);
        for (const id of rest) R.cols[id].values.forEach((x, i) => { if (!Number.isNaN(x)) vals[i] += x; });
        s.push(stackSeries(R, `Other (${rest.map(id => id.slice(pre.length).replace('_', '-')).join(', ')})`, vals, OTHER_COLOR, 'b'));
      }
      if (c(pre + 'total')) s.push(lineSeries(R, 'Net import (total)', v(pre + 'total'), INK.primary, { z: 5, lineStyle: { width: 1.4 }, markLine: zeroLine() }));
      opt.series = s;
      return { option: opt, ids: [...borderIds, pre + 'total'], sub: `${unit} · + import into ${area.replace('_', '-')}, − export · ${opts.sched ? 'scheduled commercial exchanges' : 'physical flows'}` };
    }

    case 'netpos': {
      if (!c('netpos')) return null;
      const opt = baseOption(R, { unit: c('netpos').unit, slider: opts.slider, legend: false });
      opt.series = [lineSeries(R, 'Net position', v('netpos'), '#8b7bff', { markLine: zeroLine(), glow: true })];
      return { option: opt, ids: ['netpos'], sub: `${c('netpos').unit} · + net export, − net import (day-ahead coupling)` };
    }

    case 'err': {
      const ids = ['err:load', 'err:wind', 'err:solar'].filter(c);
      if (!ids.length) return null;
      const unit = unitOfCols(R, ids);
      const opt = baseOption(R, { unit, slider: opts.slider });
      const colors = { 'err:load': INK.primary, 'err:wind': '#16756b', 'err:solar': '#d99a00' };
      opt.series = ids.map((id, k) => lineSeries(R, c(id).label, v(id), colors[id], k === 0 ? { markLine: zeroLine() } : {}));
      return { option: opt, ids, sub: `${unit} · actual − day-ahead forecast` };
    }

    case 'hydro': {
      if (!c('hydro')) return null;
      const opt = baseOption(R, { unit: c('hydro').unit, slider: opts.slider, legend: false });
      opt.series = [lineSeries(R, 'Reservoir filling', v('hydro'), '#4f8dff', { glow: true })];
      return { option: opt, ids: ['hydro'], sub: `${c('hydro').unit} stored energy · weekly` };
    }

    case 'imb': {
      const ids = ['imb', 'imb:long', 'imb:short'].filter(c);
      if (!ids.length) return null;
      const unit = unitOfCols(R, ids);
      const opt = baseOption(R, { unit, slider: opts.slider });
      const colors = { imb: '#b4471d', 'imb:long': '#257de0', 'imb:short': '#ec4647' };
      opt.series = ids.map((id, k) => lineSeries(R, c(id).label, v(id), colors[id], k === 0 ? { markLine: zeroLine() } : {}));
      if (c('price')) opt.series.push(lineSeries(R, 'Day-ahead price', v('price'), '#8a8f98', { lineStyle: { width: 1.2, type: 'dashed' } }));
      opt.yAxis.scale = true;
      return { option: opt, ids: [...ids, 'price'].filter(c), sub: `${unit} · day-ahead price dashed for reference` };
    }

    case 'imbvol': {
      if (!c('imbvol')) return null;
      const opt = baseOption(R, { unit: c('imbvol').unit, slider: opts.slider, legend: false });
      opt.series = [lineSeries(R, 'Imbalance volume', v('imbvol'), '#b8a6ff', { markLine: zeroLine(), glow: true })];
      return { option: opt, ids: ['imbvol'], sub: `${c('imbvol').unit} · + system surplus, − deficit` };
    }
    default: return null;
  }
}
