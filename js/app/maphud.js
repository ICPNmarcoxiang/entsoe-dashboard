// Glass panels laid over the 3D map. They show what the map shows (the period's totals, or one hour):
// production by source, production vs consumption, and the exchanges with the neighbours.
import { fmtNum, esc } from './format.js';
import { flagImg } from './flags.js';

const RENEWABLE = new Set(['Bio', 'Other RES', 'Hydro', 'Wind', 'Solar']);
const FOSSIL = new Set(['Coal', 'Gas', 'Oil', 'Other fossil']);

/** A value in a readable unit: MWh → GWh → TWh (and MW → GW) past 10 000. Returns [number text, unit]. */
export function readable(v, unit) {
  const steps = { MWh: 'GWh', GWh: 'TWh', MW: 'GW' };
  let x = v; let u = unit;
  while (steps[u] && Math.abs(x) >= 10000) { x /= 1000; u = steps[u]; }
  return [fmtNum(x, x === v || Math.abs(x) >= 1000 ? 0 : 1), u];
}
function qty(v, unit) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  const [n, u] = readable(v, unit);
  return `${n}<small>${esc(u)}</small>`;
}

const arc = (cx, cy, r, a0, a1) => {
  const p = a => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(a0); const [x1, y1] = p(a1);
  return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${Math.abs(a1 - a0) > Math.PI ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
};

function gauge(prod, cons) {
  // left half: production, right half: consumption, both relative to the larger of the two
  const max = Math.max(prod || 0, cons || 0) || 1;
  const fp = (prod || 0) / max; const fc = (cons || 0) / max;
  const cx = 100; const cy = 96; const r = 78; const gap = 0.05;
  const L0 = Math.PI; const L1 = Math.PI * 1.5 - gap; // left quarter-arc ends just before the top
  const R0 = Math.PI * 1.5 + gap; const R1 = Math.PI * 2;
  return `<svg viewBox="0 0 200 104" class="hud-gauge" aria-hidden="true">
    <defs>
      <linearGradient id="gProd" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#f5a524" stop-opacity=".35"/><stop offset="1" stop-color="#ffd166"/></linearGradient>
      <linearGradient id="gCons" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5fe3ff"/><stop offset="1" stop-color="#3d63ff" stop-opacity=".5"/></linearGradient>
    </defs>
    <path d="${arc(cx, cy, r, L0, L1)}" class="trk"/><path d="${arc(cx, cy, r, R0, R1)}" class="trk"/>
    ${fp > 0.003 ? `<path d="${arc(cx, cy, r, L0, L0 + (L1 - L0) * fp)}" stroke="url(#gProd)" class="val"/>` : ''}
    ${fc > 0.003 ? `<path d="${arc(cx, cy, r, R1 - (R1 - R0) * fc, R1)}" stroke="url(#gCons)" class="val"/>` : ''}
    <line x1="${cx}" y1="${cy - r - 8}" x2="${cx}" y2="${cy - r + 8}" class="tick"/>
  </svg>`;
}

/**
 * @param host  .map-hud element
 * @param d     { period, when (the reference period or hour, shown on every panel), layers:[{name,color,v}], unit, load, loadUnit, price, priceUnit, net, flows:[{nb,color,v,unit}] }
 */
export function renderHud(host, d) {
  if (!host) return;
  const gen = d.layers.filter(L => L.name !== 'Net imports');
  const total = gen.reduce((s, L) => s + (L.v > 0 ? L.v : 0), 0);
  const ren = gen.filter(L => RENEWABLE.has(L.name)).reduce((s, L) => s + L.v, 0);
  const fos = gen.filter(L => FOSSIL.has(L.name)).reduce((s, L) => s + L.v, 0);
  const pct = x => (total > 0 ? Math.round((x / total) * 100) : 0);
  const shown = gen.filter(L => L.v > 0).sort((a, b) => b.v - a.v).slice(0, 5);
  const vmax = Math.max(1e-9, ...shown.map(L => L.v));

  const when = d.when ? `<span class="when">${esc(d.when)}</span>` : '';
  const panels = [];
  if (gen.length) {
    panels.push(`<section class="hud-card hud-mix">
      <h5>Production by source${when}</h5>
      <div class="hud-split">
        <div class="ren"><span class="lbl">Renewable</span><b>${qty(ren, d.unit)}</b><em>${pct(ren)}%</em></div>
        <div class="fos"><span class="lbl">Fossil</span><b>${qty(fos, d.unit)}</b><em>${pct(fos)}%</em></div>
      </div>
      <div class="hud-bars">${shown.map(L => `
        <div class="hud-bar" style="--c:${L.color}">
          <div class="col"><i style="height:${Math.max(6, (L.v / vmax) * 100).toFixed(0)}%"></i></div>
          <span class="nm">${esc(L.name)}</span><span class="v">${qty(L.v, d.unit)}</span>
        </div>`).join('')}
      </div>
    </section>`);
  }

  if (total > 0 || d.load > 0) {
    const ratio = d.load > 0 && total > 0 ? total / d.load : null;
    panels.push(`<section class="hud-card hud-balance">
      <h5>Production vs consumption${when}</h5>
      <div class="hud-gwrap">
        ${gauge(total, d.load)}
        <div class="hud-gvals">
          <div class="p"><b>${qty(total, d.unit)}</b><span>Production</span></div>
          <div class="c"><b>${qty(d.load, d.loadUnit || d.unit)}</b><span>Consumption</span></div>
        </div>
        ${ratio ? `<div class="hud-ratio">${ratio >= 1 ? 'produces' : 'covers'} <b>${Math.round(ratio * 100)}%</b> of its demand</div>` : ''}
      </div>
      <div class="hud-foot">
        <div><b>${d.price === null || Number.isNaN(d.price) ? '–' : fmtNum(d.price, 0) + `<small>${esc(d.priceUnit)}</small>`}</b><span>${d.period ? 'Average price' : 'Price'}</span></div>
        <div class="${d.net >= 0 ? 'pos' : 'neg'}"><b>${Number.isNaN(d.net) || d.net === null ? '–' : (d.net >= 0 ? '+' : '−') + qty(Math.abs(d.net), d.unit)}</b><span>${d.net >= 0 ? 'Net imports' : 'Net exports'}</span></div>
      </div>
    </section>`);
  }

  const flows = d.flows.filter(f => !Number.isNaN(f.v));
  if (flows.length) {
    const fmax = Math.max(1e-9, ...flows.map(f => Math.abs(f.v)));
    panels.push(`<section class="hud-card hud-flows">
      <h5>Net exchanges with neighbours${when}</h5>
      <div class="hud-legend"><span class="neg">◀ net export</span><span class="pos">net import ▶</span></div>
      ${flows.sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 6).map(f => {
        const w = (Math.abs(f.v) / fmax) * 50;
        return `<div class="hud-flow" style="--c:${f.color}">
          <span class="nb"><i></i>${flagImg(f.nb)}${esc(f.nb.replace('_', '-'))}</span>
          <span class="track"><i class="${f.v >= 0 ? 'pos' : 'neg'}" style="${f.v >= 0 ? 'left:50%' : `left:${(50 - w).toFixed(1)}%`};width:${w.toFixed(1)}%"></i></span>
          <span class="v ${f.v >= 0 ? 'pos' : 'neg'}">${qty(Math.abs(f.v), f.unit)}</span>
        </div>`;
      }).join('')}
    </section>`);
  }
  // who takes part: the zone's own production and each neighbour, as shares of one bar (a glance is enough)
  const fl = d.flows.filter(f => !Number.isNaN(f.imp) || !Number.isNaN(f.exp));
  const impT = fl.reduce((a, f) => a + (f.imp > 0 ? f.imp : 0), 0);
  const expT = fl.reduce((a, f) => a + (f.exp > 0 ? f.exp : 0), 0);
  if (fl.length && (impT > 0 || expT > 0)) {
    const nbName = k => k.replace('_', '-');
    const seg = (items, tot) => items.filter(o => o.v > 0).map(o => {
      const p = (100 * o.v) / tot;
      return `<i style="flex-basis:${p.toFixed(3)}%;--c:${o.color}" title="${esc(o.name)}: ${fmtNum(p, 1)} %">${p >= 7 ? `<span>${o.flag ?? ''}${p >= 14 ? esc(o.short ?? o.name) + ' ' : ''}${fmtNum(p, 0)}%</span>` : ''}</i>`;
    }).join('');
    const chips = (items, tot) => items.filter(o => o.v > 0).map(o => `<span class="sh-chip" style="--c:${o.color}"><i></i>${o.flag ?? ''}<em>${esc(o.short ?? o.name)}</em><b>${fmtNum((100 * o.v) / tot, (100 * o.v) / tot < 10 ? 1 : 0)}%</b><small>${qty(o.v, d.unit)}</small></span>`).join('');
    const imps = fl.map(f => ({ name: `Imports from ${nbName(f.nb)}`, short: nbName(f.nb), flag: flagImg(f.nb), color: f.color, v: f.imp > 0 ? f.imp : 0 })).sort((x, y) => y.v - x.v);
    const exps = fl.map(f => ({ name: `Exports to ${nbName(f.nb)}`, short: nbName(f.nb), flag: flagImg(f.nb), color: f.color, v: f.exp > 0 ? f.exp : 0 })).sort((x, y) => y.v - x.v);
    const supT = total + impT;
    const ownP = supT > 0 ? (100 * total) / supT : 0;
    panels.push(`<section class="hud-card hud-share">
      <h5>How much each country takes part${when}</h5>
      ${supT > 0 && total > 0 ? `<div class="sh-split"><span>${esc(d.zoneName ?? 'Zone')}'s electricity: <b>${fmtNum(ownP, 0)}%</b> own production · <b>${fmtNum(100 - ownP, 0)}%</b> imported</span><div class="sh-thin"><i style="width:${ownP.toFixed(2)}%"></i></div></div>` : ''}
      ${impT > 0 ? `<div class="sh-row"><span class="sh-lab">Imports from<small>${qty(impT, d.unit)}</small></span><div class="sh-bar">${seg(imps, impT)}</div></div>
      <div class="sh-chips">${chips(imps, impT)}</div>` : ''}
      ${expT > 0 ? `<div class="sh-row exp"><span class="sh-lab">Exports to<small>${qty(expT, d.unit)}${total > 0 ? ` · ${fmtNum((100 * expT) / total, 0)}% of production` : ''}</small></span><div class="sh-bar">${seg(exps, expT)}</div></div>
      <div class="sh-chips">${chips(exps, expT)}</div>` : ''}
      <p class="sh-note">Each bar is 100%: every country's share of the zone's imports (top) and exports (bottom). Counted hour by hour, so an hour of export is not subtracted from the imports. Colours match the lines on the map.</p>
    </section>`);
  }
  host.innerHTML = panels.join('');
}
