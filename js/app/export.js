// Spreadsheet exports (Download tab and the CSV button on each chart).
// Columns come in a fixed, readable order (price, load, generation by type, exchanges, derived
// series). CSV files are plain tables (header row first, ready for Excel, pandas or R; the period
// is in the file name); Excel files add an About sheet and a sheet describing each series and how
// complete it is.
import { PSR } from '../core/psr.js';
import { DAY, fmtLocal } from '../core/time.js';

// ---- column order ----
const PSR_ORDER = Object.keys(PSR);
const RANK = [
  [/^price(:|$)/, 0], [/^load$/, 10], [/^load:fcst$/, 11], [/^residual$/, 12], [/^err:load$/, 13],
  [/^gen:total$/, 20], [/^gen:res$/, 21], [/^share:res$/, 22], [/^gen:vres$/, 23], [/^gen:wind$/, 24], [/^gen:solar$/, 25],
  [/^gen:B\d\d$/, 30], [/^gen:B\d\d:cons$/, 40], [/^gen:cons$/, 41], [/^gen:/, 42],
  [/^cap:/, 50], [/^cf:/, 55], [/^wsf:/, 60], [/^err:/, 65],
  [/^netflow:total$/, 70], [/^flow:/, 71], [/^netflow:/, 72], [/^netsched:total$/, 75], [/^sched:/, 76], [/^netsched:/, 77], [/^netpos$/, 78],
  [/^hydro$/, 80], [/^imb/, 90],
];
const rankOf = id => (RANK.find(([re]) => re.test(id)) ?? [null, 99])[1];
const psrIdx = id => { const m = /B\d\d/.exec(id); return m ? PSR_ORDER.indexOf(m[0]) : 0; };
/** Series ids in a stable, readable order. */
export function orderIds(ids) {
  return ids.slice().sort((a, b) => rankOf(a) - rankOf(b) || psrIdx(a) - psrIdx(b) || a.localeCompare(b));
}

// ---- number style ----
/** 'eu' (semicolon + decimal comma, what Excel expects in Italy and most of Europe) or 'intl' (comma + dot). */
/** US / English Excel (1234.5, comma-separated) unless the user picked the European style. */
export const CSV_KEY = 'entsoe-csv-fmt';
export function defaultCsvStyle() { return 'intl'; }
export const csvStyle = () => localStorage.getItem(CSV_KEY) || defaultCsvStyle();
function cellWriter(style) {
  const sep = style === 'eu' ? ';' : ',';
  const quote = s => (s.includes(sep) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const num = v => (v === null || v === undefined || Number.isNaN(v) ? '' : style === 'eu' ? String(+v.toFixed(3)).replace('.', ',') : String(+v.toFixed(3)));
  return { sep, row: cells => cells.map(c => (typeof c === 'number' || c === null ? num(c) : quote(String(c ?? '')))).join(sep) };
}
const BOM = '﻿';
/** Any small table (first row = header) as CSV text in the chosen style. */
export function csvRows(rows, style) { const w = cellWriter(style); return BOM + rows.map(w.row).join('\r\n') + '\r\n'; } // lets Excel read the file as UTF-8 (€, accents, dashes)
const tLocal = (R, i) => fmtLocal(R.t[i], R.res === 'month' || R.res === 'year' ? R.res : 'hour');
const tUtc = (R, i) => new Date(R.tUtc[i]).toISOString().replace('.000Z', 'Z');
const head = (R, id) => `${R.cols[id].label} [${R.cols[id].unit}]`;

/** One wide table: time columns then one column per series (zone | series when several zones). */
export function csvWide(tables, meta, style, rows) {
  const w = cellWriter(style);
  const R0 = tables[0].R;
  const many = tables.length > 1;
  const lines = [w.row([`Time (${R0.tz})`, 'Time (UTC)', ...tables.flatMap(t => t.ids.map(id => (many ? `${t.zone} | ` : '') + head(t.R, id)))])];
  for (const i of rows ?? R0.t.keys()) {
    lines.push(w.row([tLocal(R0, i), tUtc(R0, i), ...tables.flatMap(t => t.ids.map(id => t.R.cols[id].values[i] ?? null))]));
  }
  return BOM + lines.join('\r\n') + '\r\n';
}

/** Tidy table: one row per zone, series and time (rows without data are left out). */
export function csvLong(tables, meta, style) {
  const w = cellWriter(style);
  const lines = [w.row(['zone', 'series_id', 'series', 'unit', `time_local (${tables[0].R.tz})`, 'time_utc', 'value'])];
  for (const t of tables) for (const id of t.ids) {
    const c = t.R.cols[id];
    for (let i = 0; i < t.R.t.length; i++) {
      const v = c.values[i];
      if (v === undefined || Number.isNaN(v)) continue;
      lines.push(w.row([t.zone, id, c.label, c.unit, tLocal(t.R, i), tUtc(t.R, i), v]));
    }
  }
  return BOM + lines.join('\r\n') + '\r\n';
}

// ---- per-series facts (for the Excel "Series" sheet) ----
const isEnergy = u => /Wh$/.test(u || '');
export function seriesFacts(R, id) {
  const v = R.cols[id].values;
  let n = 0; let s = 0; let lo = Infinity; let hi = -Infinity; let first = -1; let last = -1;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (x === undefined || Number.isNaN(x)) continue;
    n++; s += x; if (x < lo) lo = x; if (x > hi) hi = x;
    if (first < 0) first = i; last = i;
  }
  return { n, total: v.length, missing: v.length - n, coverage: v.length ? n / v.length : 0, mean: n ? s / n : NaN, sum: s, min: n ? lo : NaN, max: n ? hi : NaN, first, last };
}

const xlDate = ms => ({ t: 'n', v: ms / DAY + 25569, z: 'yyyy-mm-dd hh:mm' });
const xlNum = (v, z) => (v === null || v === undefined || Number.isNaN(v) ? null : { t: 'n', v: +v.toFixed(3), ...(z ? { z } : {}) });
const sheetName = (s, used) => { let n = s.replace(/[\\/?*[\]:]/g, '-').slice(0, 31); let k = 2; while (used.has(n)) n = `${s.slice(0, 28)}-${k++}`; used.add(n); return n; };

/** Excel workbook: About, Series (dictionary + completeness), then one data sheet per zone. */
export function workbook(XLSX, tables, meta, licence) {
  const wb = XLSX.utils.book_new();
  const used = new Set();
  const R0 = tables[0].R;
  const facts = tables.map(t => t.ids.map(id => seriesFacts(t.R, id)));
  const cov = facts.flat();
  const avgCov = cov.length ? cov.reduce((s, f) => s + f.coverage, 0) / cov.length : 0;
  const about = [
    ['Wattlas export (data: ENTSO-E Transparency Platform)'],
    [],
    ['Source', 'ENTSO-E Transparency Platform (transparency.entsoe.eu)'],
    ['Zones', meta.zones.join(', ')],
    ['Reference period', `${meta.from} to ${meta.to} (inclusive)`],
    ['Resolution', meta.res],
    ['Time zone', `${R0.tz} (a UTC column is included too)`],
    ['Units', `${meta.unit} for power and energy series; prices as published (€/MWh)`],
    ['Rows per zone', R0.t.length],
    ['Series', cov.length],
    ['Data present', `${(avgCov * 100).toFixed(1)} % of all cells (see the Series sheet for each series)`],
    ['Generated', new Date().toISOString().replace(/\.\d+Z$/, 'Z')],
    [],
    ['How to read', 'MW = average power over the interval; MWh/GWh/TWh = energy in the interval.'],
    ['', 'Net imports and border flows: + import into the zone, − export. Net position: + export.'],
    ['', 'Empty cell = no value published by ENTSO-E for that interval.'],
    [],
    ['Licence', licence],
  ];
  const wsA = XLSX.utils.aoa_to_sheet(about);
  wsA['!cols'] = [{ wch: 18 }, { wch: 110 }];
  XLSX.utils.book_append_sheet(wb, wsA, sheetName('About', used));

  const sh = [['Zone', 'Column', 'Series', 'Unit', 'Series id', 'Values', 'Missing', 'Data present %', 'First value', 'Last value', 'Min', 'Mean', 'Max', 'Total (energy)']];
  tables.forEach((t, k) => t.ids.forEach((id, j) => {
    const f = facts[k][j]; const c = t.R.cols[id];
    sh.push([t.zone, j + 3, c.label, c.unit, id, f.n, f.missing, xlNum(f.coverage * 100, '0.0'),
      f.first >= 0 ? xlDate(t.R.t[f.first]) : null, f.last >= 0 ? xlDate(t.R.t[f.last]) : null,
      xlNum(f.min), xlNum(f.mean), xlNum(f.max), isEnergy(c.unit) ? xlNum(f.sum) : null]);
  }));
  const wsS = XLSX.utils.aoa_to_sheet(sh);
  wsS['!cols'] = [10, 7, 34, 8, 18, 8, 8, 14, 17, 17, 11, 11, 11, 14].map(wch => ({ wch }));
  wsS['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sh.length - 1, c: sh[0].length - 1 } }) };
  XLSX.utils.book_append_sheet(wb, wsS, sheetName('Series', used));

  for (const t of tables) {
    const hd = [`Time (${t.R.tz})`, 'Time (UTC)', ...t.ids.map(id => head(t.R, id))];
    const rows = t.R.t.map((tt, i) => [xlDate(tt), xlDate(t.R.tUtc[i]), ...t.ids.map(id => xlNum(t.R.cols[id].values[i]))]);
    const ws = XLSX.utils.aoa_to_sheet([hd, ...rows]);
    ws['!cols'] = hd.map((h, j) => ({ wch: j < 2 ? 17 : Math.min(30, Math.max(11, h.length * 0.9)) }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: hd.length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, ws, sheetName(t.zone, used));
  }
  return wb;
}
