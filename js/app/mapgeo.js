// Map data without any drawing: zone shapes (OpenStreetMap borders), polygon helpers, and the choropleth colours.
import { AREA_BY_KEY } from '../core/areas.js';

// Bidding zones made of several shapes in geo/zones.geojson.
export const COMPOSITE = {
  DE_LU: ['DE', 'LU'],
  IT: ['IT_NORD', 'IT_CNOR', 'IT_CSUD', 'IT_SUD', 'IT_CALA', 'IT_SICI', 'IT_SARD'],
  DK: ['DK_1', 'DK_2'],
  NO: ['NO_1', 'NO_2', 'NO_3', 'NO_4', 'NO_5'],
  SE: ['SE_1', 'SE_2', 'SE_3', 'SE_4'],
  IE_SEM: ['IE', 'NIE'],
  DE_AT_LU: ['DE', 'AT', 'LU'],
};
export const partsOf = key => COMPOSITE[key] ?? [key];

/**
 * The outer border of a group of shapes, as runs of points: edges shared by two shapes of the group (the line
 * between two zones of one country, say) are left out. Shared borders have the very same points in both shapes.
 * @param target the geometry whose rings to walk; group: every geometry of the group (target included)
 */
export function outerRuns(target, group) {
  const pk = p => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
  const ek = (a, b) => { const x = pk(a); const y = pk(b); return x < y ? x + '|' + y : y + '|' + x; };
  const count = new Map();
  if (group.length > 1) for (const g of group) for (const poly of polygonsOf(g)) { const r = poly[0]; for (let i = 1; i < r.length; i++) { const k = ek(r[i - 1], r[i]); count.set(k, (count.get(k) || 0) + 1); } }
  const runs = [];
  for (const poly of polygonsOf(target)) {
    const r = poly[0]; if (r.length < 4) continue;
    if (group.length < 2) { runs.push(r); continue; }
    const own = []; let cur = [];
    for (let i = 1; i < r.length; i++) {
      if ((count.get(ek(r[i - 1], r[i])) || 0) > 1) { if (cur.length > 1) own.push(cur); cur = []; continue; }
      if (!cur.length) cur.push(r[i - 1]);
      cur.push(r[i]);
    }
    // the ring is closed: a run that reaches its end goes on into the run that starts it
    if (cur.length > 1) {
      if (own.length && own[0][0] === r[0]) own[0] = cur.concat(own[0].slice(1));
      else own.push(cur);
    }
    runs.push(...own);
  }
  return runs;
}

// ---- choropleth: countries coloured by an indicator ----
export const CHORO = {
  price: { label: 'Average price', hourLabel: 'Price', stops: ['#00e5ff', '#3d7bff', '#b14dff', '#ff2bd6', '#ffb020'] },
  renew: { label: 'Renewable share', hourLabel: 'Renewable share', stops: ['#ff5c39', '#ffd23f', '#3dffa8', '#00f0ff'], fixed: [0, 100] },
  net: { label: 'Net imports', hourLabel: 'Net imports', stops: ['#ff2b74', '#ff7ab0', '#5a6178', '#5cf2ff', '#00ffa3'], diverging: true },
};
const hexRgb = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16) / 255);
export function rampColor(stops, t) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const k = Math.min(stops.length - 2, Math.floor(x)); const f = x - k;
  const a = hexRgb(stops[k]); const b = hexRgb(stops[k + 1]);
  return a.map((v, j) => v + (b[j] - v) * f);
}
/** The indicator for one zone: the period's value (P) or hour i. */
export function choroValue(R, metric, P, i) {
  const col = id => id === 'price' ? (R.cols.price ?? R.cols[Object.keys(R.cols).find(k => k.startsWith('price:'))]) : R.cols[id];
  const vals = c => c?.values;
  const mean = a => { let s = 0; let n = 0; for (const x of a) if (!Number.isNaN(x)) { s += x; n++; } return n ? s / n : NaN; };
  const sum = a => { let s = 0; let n = 0; for (const x of a) if (!Number.isNaN(x)) { s += x; n++; } return n ? s : NaN; };
  if (metric === 'price') { const a = vals(col('price')); return !a ? NaN : P ? mean(a) : a[i]; }
  if (metric === 'renew') {
    if (!P) { const a = vals(col('share:res')); return a ? a[i] : NaN; }
    const r = vals(col('gen:res')); const t = vals(col('gen:total'));
    if (r && t) { let a = 0; let b = 0; for (let k = 0; k < r.length; k++) if (!Number.isNaN(r[k]) && !Number.isNaN(t[k])) { a += r[k]; b += t[k]; } return b > 0 ? (100 * a) / b : NaN; }
    const sh = vals(col('share:res')); return sh ? mean(sh) : NaN;
  }
  const c = col('netflow:total'); if (!c) return NaN;
  return P ? (/Wh$/.test(c.unit) ? sum(c.values) : mean(c.values)) : c.values[i];
}

const REGION = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; } })();
export const placeName = key => AREA_BY_KEY[key]?.label ?? (REGION && /^[A-Z]{2}$/.test(key) ? REGION.of(key) : key);

export let geoPromise = null;
export function loadGeo() {
  geoPromise ??= fetch(new URL('../../geo/zones.geojson', import.meta.url)).then(r => {
    if (!r.ok) throw new Error('zones.geojson: HTTP ' + r.status);
    return r.json();
  });
  return geoPromise;
}

// ---------- geometry helpers ----------
export function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return a / 2;
}
export function ringCentroid(ring) {
  let x = 0; let y = 0; let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    x += (ring[j][0] + ring[i][0]) * f; y += (ring[j][1] + ring[i][1]) * f; a += f;
  }
  return a ? [x / (3 * a), y / (3 * a)] : ring[0];
}
export const polygonsOf = g => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);
