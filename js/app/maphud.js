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

/**
 * Replace host's content, letting every bar glide from its old length to the new one
 * (bars are elements with an inline width or flex-basis; matched by position and colour).
 */
export function morph(host, html) {
  const SEL = '[style*="width"], [style*="flex-basis"]';
  const sig = e => `${e.parentElement?.className}|${e.className}|${e.style.getPropertyValue('--c')}`;
  const old = [...host.querySelectorAll(SEL)].map(e => ({ s: sig(e), w: e.style.width, b: e.style.flexBasis }));
  host.innerHTML = html;
  if (!old.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const now = [...host.querySelectorAll(SEL)];
  const fin = [];
  now.forEach((e, k) => {
    const o = old[k]; if (!o || o.s !== sig(e)) return;
    const w = e.style.width; const b = e.style.flexBasis;
    if ((w && w !== o.w) || (b && b !== o.b)) { fin.push([e, w, b]); if (w) e.style.width = o.w; if (b) e.style.flexBasis = o.b; }
  });
  if (!fin.length) return;
  void host.offsetWidth; // apply the old lengths, then let the CSS transition run to the new ones
  for (const [e, w, b] of fin) { if (w) e.style.width = w; if (b) e.style.flexBasis = b; }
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
  // the production mix is already on the zone card at the top left: no second copy here
  if (gen.length && d.showMix) {
    const oth = Math.max(0, total - ren - fos);
    const rows = gen.filter(L => L.v > 0).sort((x, y) => y.v - x.v).slice(0, 6);
    panels.push(`<section class="hud-card hud-mix">
      <h5>Production by source${when}</h5>
      <div class="hc-big"><b>${qty(total, d.unit)}</b><span>${d.period ? 'produced in the period' : 'produced in this hour'}</span></div>
      <div class="hc-split" title="Renewable ${pct(ren)}% · fossil ${pct(fos)}% · other ${pct(oth)}%">
        <i class="ren" style="width:${pct(ren)}%"></i><i class="fos" style="width:${pct(fos)}%"></i><i class="oth" style="width:${pct(oth)}%"></i>
      </div>
      <div class="hc-split-leg"><span class="ren"><i></i>Renewable <b>${pct(ren)}%</b></span><span class="fos"><i></i>Fossil <b>${pct(fos)}%</b></span>${pct(oth) ? `<span class="oth"><i></i>Other <b>${pct(oth)}%</b></span>` : ''}</div>
      <div class="hc-rows">${rows.map(L => `
        <div class="hc-row" style="--c:${L.color}">
          <span class="nm"><i></i>${esc(L.name)}</span>
          <span class="tr"><i style="width:${Math.max(1.5, (L.v / vmax) * 100).toFixed(1)}%"></i></span>
          <span class="pc">${pct(L.v)}%</span><span class="v">${qty(L.v, d.unit)}</span>
        </div>`).join('')}
      </div>
    </section>`);
  }

  if (total > 0 || d.load > 0) {
    const ratio = d.load > 0 && total > 0 ? total / d.load : null;
    const m = Math.max(total || 0, d.load || 0) || 1;
    panels.push(`<section class="hud-card hud-balance">
      <h5>Production vs consumption${when}</h5>
      <div class="hc-bal">
        <div class="r p"><span>Production</span><span class="tr"><i style="width:${((100 * (total || 0)) / m).toFixed(1)}%"></i></span><b>${qty(total, d.unit)}</b></div>
        <div class="r c"><span>Consumption</span><span class="tr"><i style="width:${((100 * (d.load || 0)) / m).toFixed(1)}%"></i></span><b>${qty(d.load, d.loadUnit || d.unit)}</b></div>
      </div>
      ${ratio ? `<div class="hc-ratio ${ratio >= 1 ? 'pos' : 'neg'}">Own production ${ratio >= 1 ? 'exceeds' : 'covers'} <b>${Math.round(ratio * 100)}%</b> of demand</div>` : ''}
      <div class="hc-stats">
        <div><span>${d.period ? 'Average price' : 'Price'}</span><b>${d.price === null || Number.isNaN(d.price) ? '–' : fmtNum(d.price, 0) + `<small>${esc(d.priceUnit)}</small>`}</b></div>
        <div class="${d.net >= 0 ? 'pos' : 'neg'}"><span>${d.net >= 0 ? 'Net imports' : 'Net exports'}</span><b>${Number.isNaN(d.net) || d.net === null ? '–' : (d.net >= 0 ? '+' : '−') + qty(Math.abs(d.net), d.unit)}</b></div>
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
  morph(host, panels.join(''));
}
