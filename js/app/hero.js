// Headline tiles above the Explorer charts: the period at a glance, with a sparkline each.
import { computeStats } from '../core/analysis.js';
import { PSR, GROUPS } from '../core/psr.js';
import { tzOffset, fmtRange } from '../core/time.js';
import { fmtNum, esc } from './format.js';

// Average a series down to at most `max` points so a sparkline stays light.
function downsample(values, max = 140) {
  const n = values.length;
  if (!n) return [];
  const step = Math.max(1, Math.ceil(n / max));
  const out = [];
  for (let i = 0; i < n; i += step) {
    let s = 0; let k = 0;
    for (let j = i; j < Math.min(n, i + step); j++) if (!Number.isNaN(values[j])) { s += values[j]; k++; }
    out.push(k ? s / k : NaN);
  }
  return out;
}

function sparkline(values, color, { zero = false } = {}) {
  const pts = downsample(values ?? []);
  const ok = pts.filter(v => !Number.isNaN(v));
  if (ok.length < 2) return '';
  let lo = Math.min(...ok); let hi = Math.max(...ok);
  if (zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (hi === lo) { hi += 1; lo -= 1; }
  const W = 120; const H = 34; const pad = 2;
  const x = i => (i / (pts.length - 1)) * W;
  const y = v => pad + (1 - (v - lo) / (hi - lo)) * (H - 2 * pad);
  const segs = [];
  let cur = [];
  pts.forEach((v, i) => {
    if (Number.isNaN(v)) { if (cur.length) segs.push(cur); cur = []; } else cur.push([x(i), y(v)]);
  });
  if (cur.length) segs.push(cur);
  const line = segs.map(s => 'M' + s.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join('L')).join('');
  const base = zero ? y(0) : H;
  const area = segs.filter(s => s.length > 1).map(s => `M${s[0][0].toFixed(1)},${base.toFixed(1)}L${s.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join('L')}L${s[s.length - 1][0].toFixed(1)},${base.toFixed(1)}Z`).join('');
  const id = 'g' + Math.random().toString(36).slice(2, 8);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <defs><filter id="${id}f" x="-10%" y="-50%" width="120%" height="200%"><feGaussianBlur stdDeviation="2.4"/></filter></defs>
    <path d="${area}" fill="url(#${id})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="3" opacity=".55" filter="url(#${id}f)" vector-effect="non-scaling-stroke"/>
    ${zero ? `<line x1="0" x2="${W}" y1="${base.toFixed(1)}" y2="${base.toFixed(1)}" stroke="#7a8194" stroke-opacity=".6" stroke-width=".8" stroke-dasharray="2 2" vector-effect="non-scaling-stroke"/>` : ''}
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
  </svg>`;
}

function energy(mwh) {
  const a = Math.abs(mwh);
  if (a >= 1e6) return `${fmtNum(mwh / 1e6, 2)} TWh`;
  if (a >= 1e3) return `${fmtNum(mwh / 1e3, a >= 1e5 ? 0 : 1)} GWh`;
  return `${fmtNum(mwh, 0)} MWh`;
}

// line icons (stroke follows the tile colour)
const svg = d => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  price: svg('<path d="M17 6.5A6.5 6.5 0 1 0 17 17.5"/><path d="M4 10.5h9M4 13.5h9"/>'),
  leaf: svg('<path d="M5 19c0-8 5-13 14-14 0 9-5 14-13 14"/><path d="M5 19 13 11"/>'),
  plant: svg('<path d="M3 20h18M5 20V10l5 3V10l5 3V6h4v14"/>'),
  peak: svg('<path d="M3 17l5-6 4 3 6-8"/><path d="M14 6h4v4"/>'),
  swap: svg('<path d="M4 8h14l-3-3M20 16H6l3 3"/>'),
};

const tile = ({ cls = '', icon, color, label, value, unit = '', sub = '', spark = '', help = '', extra = '', period = '' }) => `
  <div class="tile ${cls}" style="--tile:${color}">
    <div class="tile-head"><span class="tile-icon" aria-hidden="true">${icon}</span><span class="tile-label">${label}</span>${help ? `<span class="help" data-help="${esc(help)}">?</span>` : ''}</div>
    <div class="tile-value">${value}${unit ? `<span class="tile-unit">${unit}</span>` : ''}</div>
    ${extra}
    <div class="tile-sub">${sub}</div>
    ${period ? `<div class="tile-period">${period}</div>` : ''}
    ${spark}
  </div>`;

/** Fill `host` with headline tiles for the loaded frame (hidden when nothing to show). */
export function renderHero(host, frame, R, tz) {
  let st;
  try { st = computeStats(frame, tz); } catch { host.hidden = true; return; }
  const col = id => R.cols[id]?.values;
  const when = t => new Date(t + tzOffset(tz, t)).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  const tiles = [];
  // every tile states the period it sums up
  const loc = t => t + tzOffset(tz, t);
  const t0 = loc(frame.start); const t1 = loc(frame.end - 1); // end is exclusive
  const days = Math.max(1, Math.round((frame.end - frame.start) / 86400000));
  const range = fmtRange(t0, t1);
  const tileRaw = tile;
  const tileP = o => tileRaw({ period: esc(range), ...o });

  const p = st.price;
  if (p && Number.isFinite(p.base)) {
    const priceId = R.cols.price ? 'price' : Object.keys(R.cols).find(id => id.startsWith('price:'));
    const neg = p.negHours > 0 ? ` · <b class="neg">${fmtNum(p.negHours, p.negHours < 10 ? 1 : 0)} h below zero</b>` : '';
    tiles.push(tileP({
      icon: ICON.price, color: '#7c8cff', label: 'Average price', value: fmtNum(p.base, 0), unit: (p.unit || '€/MWh').replace('EUR', '€'),
      sub: `from ${fmtNum(p.min, 0)} to ${fmtNum(p.max, 0)}${neg}`, spark: sparkline(col(priceId), '#7c8cff', { zero: p.min < 0 }),
      help: 'Average wholesale (day-ahead) price over the period, in euros per megawatt-hour. 100 €/MWh is 10 cents per kWh, before network costs and taxes.',
    }));
  }

  if (st.resShare && Number.isFinite(st.resShare.meanMW)) {
    const share = st.resShare.meanMW;
    tiles.push(tileP({
      icon: ICON.leaf, color: '#3ddc97', label: 'Renewables', value: fmtNum(share, 0), unit: '%',
      sub: `ranged ${fmtNum(st.resShare.minMW, 0)}–${fmtNum(st.resShare.maxMW, 0)} %`,
      extra: `<div class="meter"><span style="width:${Math.max(0, Math.min(100, share)).toFixed(1)}%"></span></div>`,
      spark: sparkline(col('share:res'), '#3ddc97'),
      help: 'Share of generation from renewable sources (wind, solar, hydro, biomass, geothermal…), averaged over time.',
    }));
  }

  const gen = st.gen.filter(g => !g.cons && g.share > 0);
  if (gen.length) {
    // group by fuel family for a readable split bar
    const byGroup = new Map();
    for (const g of gen) {
      const grp = PSR[g.psr]?.group ?? 'Other';
      byGroup.set(grp, (byGroup.get(grp) ?? 0) + g.share);
    }
    const groups = [...byGroup.entries()].sort((a, b) => b[1] - a[1]);
    const [topName, topShare] = groups[0];
    const second = groups[1];
    const bar = `<div class="mixbar">${groups.filter(([, s]) => s >= 0.5).map(([g, s]) => `<span style="width:${s.toFixed(2)}%;background:${GROUPS[g]?.color ?? '#aaa'}" title="${esc(g)}: ${fmtNum(s, 1)} %"></span>`).join('')}</div>`;
    tiles.push(tileP({
      icon: ICON.plant, color: GROUPS[topName]?.color ?? '#e8892b', label: 'Main source', value: esc(topName), unit: `${fmtNum(topShare, 0)} %`,
      sub: second ? `then ${esc(second[0])} ${fmtNum(second[1], 0)} %` : '', extra: bar, cls: 'tile-mix',
      help: 'The type of power plant that produced the most electricity in this period. The bar shows the whole mix.',
    }));
  }

  if (st.load) {
    tiles.push(tileP({
      icon: ICON.peak, color: '#9aa6c4', label: 'Peak demand', value: fmtNum(st.load.maxMW / 1000, 1), unit: 'GW',
      sub: `${when(st.load.tMax)} · total ${energy(st.load.energyMWh)}`, spark: sparkline(col('load'), '#9aa6c4'),
      help: 'The highest electricity consumption in the period (average power in that interval), and the total energy consumed.',
    }));
  }

  if (st.netImport) {
    const ni = st.netImport.energyMWh;
    const ofLoad = st.load?.energyMWh > 0 ? ` · ${fmtNum((100 * Math.abs(ni)) / st.load.energyMWh, 0)} % of demand` : '';
    tiles.push(tileP({
      icon: ICON.swap, color: '#4f8dff', label: ni >= 0 ? 'Net imports' : 'Net exports', value: energy(Math.abs(ni)).split(' ')[0], unit: energy(Math.abs(ni)).split(' ')[1],
      sub: `${ni >= 0 ? 'more in than out' : 'more out than in'}${ofLoad}`, spark: sparkline(col('netflow:total'), '#4f8dff', { zero: true }),
      help: 'Electricity received from neighbouring zones minus electricity sent to them (physical flows). Above the dashed line = importing.',
    }));
  }

  host.hidden = !tiles.length;
  const head = range ? `<div class="hero-period"><span class="lbl">Reference period</span><b>${esc(range)}</b><span>${days} day${days > 1 ? 's' : ''} · ${esc(tz === 'UTC' ? 'UTC' : 'time zone ' + tz.replace(/_/g, ' '))} · all figures below refer to this period</span></div>` : '';
  host.style.setProperty('--tiles', tiles.length);
  host.innerHTML = head + tiles.join('');
  host.querySelectorAll('.help:not([tabindex])').forEach(h => { h.tabIndex = 0; h.setAttribute('role', 'note'); h.setAttribute('aria-label', h.dataset.help); });
}
