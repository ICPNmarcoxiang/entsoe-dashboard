// 3D map above the Explorer charts (three.js). It shows the selected period's totals, or (hour view) the same hour as the charts:
// the zone is a column stacked by fuel (colours of the Generation mix panel), and arcs to the
// neighbours carry the cross-border flows (colours of the Cross-border panel).
import { PSR, GROUPS, OTHER_COLOR } from '../core/psr.js';
import { AREA_BY_KEY } from '../core/areas.js';
import { fmtLocal, fmtRange } from '../core/time.js';
import { borderLayout } from './charts.js';
import { fmtNum, esc } from './format.js';
import { THEME } from './theme.js';
import { renderHud, readable, morph } from './maphud.js';
import { flagImg } from './flags.js';

// Bidding zones made of several shapes in geo/zones.geojson.
const COMPOSITE = {
  DE_LU: ['DE', 'LU'],
  IT: ['IT_NORD', 'IT_CNOR', 'IT_CSUD', 'IT_SUD', 'IT_CALA', 'IT_SICI', 'IT_SARD'],
  DK: ['DK_1', 'DK_2'],
  NO: ['NO_1', 'NO_2', 'NO_3', 'NO_4', 'NO_5'],
  SE: ['SE_1', 'SE_2', 'SE_3', 'SE_4'],
  IE_SEM: ['IE', 'NIE'],
  DE_AT_LU: ['DE', 'AT', 'LU'],
};
const partsOf = key => COMPOSITE[key] ?? [key];

const BASE_H = 0.05; // land is a thin flat plate

let THREE = null;
async function loadThree() {
  if (THREE) return;
  THREE = await import('three');
}

// Dot-matrix land: points on a global lon/lat grid that fall inside the shapes (scanline fill).

function radialTexture(inner, outer, size = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, inner); grad.addColorStop(1, outer);
  g.fillStyle = grad; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
// The map data is cut to a rectangle: land and borders fade out towards its edges, so the map has no hard end.
const edgeFade = { uBox: { value: null }, uFade: { value: 6 } };
function fadeAtEdges(mat) {
  mat.transparent = true;
  mat.onBeforeCompile = sh => {
    sh.uniforms.uBox = edgeFade.uBox; sh.uniforms.uFade = edgeFade.uFade;
    sh.vertexShader = 'varying vec2 vEdgeP;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vEdgeP = transformed.xy;');
    sh.fragmentShader = 'uniform vec4 uBox; uniform float uFade; varying vec2 vEdgeP;\n' + sh.fragmentShader.replace('#include <fog_fragment>',
      'float edgeD = min(min(vEdgeP.x - uBox.x, uBox.z - vEdgeP.x), min(vEdgeP.y - uBox.y, uBox.w - vEdgeP.y));\n  gl_FragColor.a *= smoothstep(0.0, uFade, edgeD);\n  #include <fog_fragment>');
  };
  return mat;
}
let geoBox = null; // lon/lat bounds of the map data
const hex = n => '#' + n.toString(16).padStart(6, '0');

let geoPromise = null;
/**
 * The outer border of a group of shapes, as runs of points: edges shared by two shapes of the group (the line
 * between two zones of one country, say) are left out. Shared borders have the very same points in both shapes.
 * @param target the geometry whose rings to walk; group: every geometry of the group (target included)
 */
function outerRuns(target, group) {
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

/** A flat strip along a curve, in the map plane: uv.x runs along it, uv.y across it (0..1). */
function ribbon(curve, width, n = 160) { return stripAlong(curve.getSpacedPoints(n), width); }
/** Same strip along a list of points; uv.x is the distance along it (normalised unless raw = true). */
function stripAlong(pts, width, raw = false) {
  const pos = []; const uv = []; const idx = [];
  const n = pts.length - 1;
  let total = 0; const acc = [0];
  for (let i = 1; i <= n; i++) { total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); acc.push(total); }
  for (let i = 0; i <= n; i++) {
    const a = pts[Math.max(0, i - 1)]; const b = pts[Math.min(n, i + 1)];
    let tx = b.x - a.x; let ty = b.y - a.y; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    const p = pts[i]; const h = width / 2;
    pos.push(p.x - ty * h, p.y + tx * h, p.z, p.x + ty * h, p.y - tx * h, p.z);
    const ux = raw ? acc[i] : acc[i] / (total || 1);
    uv.push(ux, 0, ux, 1);
    if (i < n) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
// ---- choropleth: countries coloured by an indicator ----
const CHORO = {
  price: { label: 'Average price', hourLabel: 'Price', stops: ['#00e5ff', '#3d7bff', '#b14dff', '#ff2bd6', '#ffb020'] },
  renew: { label: 'Renewable share', hourLabel: 'Renewable share', stops: ['#ff5c39', '#ffd23f', '#3dffa8', '#00f0ff'], fixed: [0, 100] },
  net: { label: 'Net imports', hourLabel: 'Net imports', stops: ['#ff2b74', '#ff7ab0', '#5a6178', '#5cf2ff', '#00ffa3'], diverging: true },
};
const hexRgb = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16) / 255);
function rampColor(stops, t) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const k = Math.min(stops.length - 2, Math.floor(x)); const f = x - k;
  const a = hexRgb(stops[k]); const b = hexRgb(stops[k + 1]);
  return a.map((v, j) => v + (b[j] - v) * f);
}
/** The indicator for one zone: the period's value (P) or hour i. */
function choroValue(R, metric, P, i) {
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

// glowing, pulsing border of a coloured zone (one material per zone: its colour and rhythm)
function choroGlowMat(THREE) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uT: { value: 0 }, uSpeed: { value: 2 }, uPhase: { value: 0 }, uNight: { value: 1 }, uLen: { value: 10 } },
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 uColor; uniform float uT; uniform float uSpeed; uniform float uPhase; uniform float uNight; uniform float uLen; varying vec2 vUv;
      void main() {
        float k = abs(vUv.y - 0.5) * 2.0;
        float core = exp(-k * k * 22.0); float halo = exp(-k * k * 2.6);
        vec3 c = mix(uColor, vec3(1.0), core * 0.3 * uNight);
        float a = (core * 0.9 + halo * 0.3) * mix(0.75, 1.0, uNight);
        gl_FragColor = vec4(c, a);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false,
  });
}

const REGION = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; } })();
const placeName = key => AREA_BY_KEY[key]?.label ?? (REGION && /^[A-Z]{2}$/.test(key) ? REGION.of(key) : key);

function loadGeo() {
  geoPromise ??= fetch(new URL('../../geo/zones.geojson', import.meta.url)).then(r => {
    if (!r.ok) throw new Error('zones.geojson: HTTP ' + r.status);
    return r.json();
  });
  return geoPromise;
}

// ---------- geometry helpers ----------
function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return a / 2;
}
function ringCentroid(ring) {
  let x = 0; let y = 0; let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    x += (ring[j][0] + ring[i][0]) * f; y += (ring[j][1] + ring[i][1]) * f; a += f;
  }
  return a ? [x / (3 * a), y / (3 * a)] : ring[0];
}
const polygonsOf = g => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);

export class PowerMap {
  constructor(host, { onSelectZone, onTimeChange, onIndex, onPlay } = {}) {
    this.host = host;
    this.onSelectZone = onSelectZone;
    this.onIndex = onIndex; // every time the shown hour changes (charts draw a marker there)
    this.onPlay = onPlay;
    this.onTimeChange = onTimeChange; // called while playing, so the charts follow the map
    this.ready = this.init();
    this.i = 0;
    this.playing = false;
    this.period = true; // show the selected period's totals (default) or one hour
  }

  async init() {
    await loadThree();
    const geo = await loadGeo();
    this.features = new Map(geo.features.map(f => [f.properties.key, f]));

    const canvasBox = this.host.querySelector('.map-canvas');
    this.canvasBox = canvasBox;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.shadowMap.enabled = false; // flat map seen from above: no shadows to cast
    canvasBox.appendChild(renderer.domElement);
    this.renderer = renderer;
    this.dotTex = radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)', 64);

    const scene = new THREE.Scene();
    this.scene = scene;
    // 2D map: an orthographic camera looking straight down (north up)
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
    camera.up.set(0, 1, 0);
    this.camera = camera;
    this.aspect = 2;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0xc9d3e3, 1.6);
    scene.add(this.hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    scene.add(sun, sun.target);
    this.sun = sun;

    this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // phones and tablets: no bloom pass (battery, heat); the night look stays
    this.lite = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;

    this.world = new THREE.Group();
    scene.add(this.world);

    this.labels = this.host.querySelector('.map-labels');

    // click a neighbour to open it
    this.raycaster = new THREE.Raycaster();
    let down = null; let drag = null;
    const cv = renderer.domElement;
    // drag with the mouse to pan, wheel to zoom round the pointer, double-click (or the button) to frame the zone again
    cv.addEventListener('pointerdown', e => {
      down = [e.clientX, e.clientY];
      if (e.button === 0 && e.pointerType !== 'touch') drag = { x: e.clientX, y: e.clientY, cx: this.camera.position.x, cy: this.camera.position.y, moved: false };
    });
    cv.addEventListener('pointerup', e => {
      if (drag?.moved) { cv.releasePointerCapture?.(e.pointerId); cv.style.cursor = 'grab'; }
      drag = null;
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const key = this.pick(e);
      if (key && key !== this.area && AREA_BY_KEY[key]) this.onSelectZone?.(key);
    });
    cv.addEventListener('wheel', e => {
      if (!this.view) return;
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const nx = ((e.clientX - r.left) / r.width) * 2 - 1; const ny = 1 - ((e.clientY - r.top) / r.height) * 2;
      // zoom round the pointer, from where the glide is heading (several notches add up smoothly)
      const base = this.camTo ?? { x: this.camera.position.x, y: this.camera.position.y, h: this.camera.top };
      const wx = base.x + nx * base.h * this.aspect; const wy = base.y + ny * base.h;
      const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const h2 = Math.min(70, Math.max((this.frameH || 6) / 2.5, base.h * Math.exp(step * 0.0015))); // lines and markers are drawn for the zone's scale: not too close
      this.fly = null;
      this.camTo = { x: wx - nx * h2 * this.aspect, y: wy - ny * h2, h: h2 };
      if (this.reduceMotion) { this.applyCam(this.camTo); this.camTo = null; }
      this.setUserView(true);
    }, { passive: false });
    cv.addEventListener('dblclick', () => { if (this.view) { this.setUserView(false); this.frameView(); } });
    cv.addEventListener('pointermove', e => {
      if (drag && e.buttons & 1) {
        const dx = e.clientX - drag.x; const dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; this.camTo = null; drag.cx = this.camera.position.x; drag.cy = this.camera.position.y; drag.x = e.clientX; drag.y = e.clientY; cv.setPointerCapture?.(e.pointerId); cv.style.cursor = 'grabbing'; this.setHover(null); this.fly = null; }
        if (drag.moved) {
          const h = this.camera.top; const r = cv.getBoundingClientRect();
          this.applyCam({ x: drag.cx - (dx / r.width) * 2 * h * this.aspect, y: drag.cy + (dy / r.height) * 2 * h, h });
          this.setUserView(true);
          return;
        }
      }
      this.pickEv = e;
      if (this.pickRaf) return;
      this.pickRaf = requestAnimationFrame(() => { this.pickRaf = 0; const ev = this.pickEv; if (!ev || drag?.moved) return; this.hoverAt(ev); });
    });
    this.hoverAt = e => {
      const key = this.pick(e);
      renderer.domElement.style.cursor = key && key !== this.area && AREA_BY_KEY[key] ? 'pointer' : 'grab';
      if (e.pointerType === 'mouse') this.setHover(key, e);
    };
    renderer.domElement.addEventListener('pointerleave', () => { this.pickEv = null; this.setHover(null); });

    this.host.querySelector('.map-play').onclick = () => this.togglePlay();
    const mb = this.host.querySelector('.map-mode');
    if (mb) mb.onclick = e => { const b = e.target.closest('button[data-mode]'); if (b) this.setMode(b.dataset.mode); };
    this.metric = localStorage.getItem('entsoe-map-metric') || 'price';
    const mc = this.host.querySelector('.map-choro');
    if (mc) mc.onclick = e => { const b = e.target.closest('button[data-m]'); if (b) { localStorage.setItem('entsoe-map-metric', b.dataset.m); this.setMetric(b.dataset.m); } };
    this.syncChoroUi();
    this.syncMode();

    new ResizeObserver(() => this.resize()).observe(canvasBox);
    this.visible = true;
    new IntersectionObserver(es => { this.visible = es[0].isIntersecting; }).observe(canvasBox);
    this.resize();
    this.clock = new THREE.Clock();
    renderer.setAnimationLoop(() => this.frame());
  }

  pick(e) {
    if (!this.pickables?.length) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const p = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(p, this.camera);
    const hit = this.raycaster.intersectObjects(this.pickables, false)[0];
    return hit?.object.userData.key ?? null;
  }

  // ---------- choropleth ----------
  /** data: { zoneKey: { R } } for every zone with data (resampled like the charts). */
  setChoro(data, note = '') { this.choroData = data; this.choroNote = note; this.applyChoro(); }
  setMetric(m) { this.metric = m; this.applyChoro(); this.syncChoroUi(); }
  syncChoroUi() {
    const box = this.host.querySelector('.map-choro'); if (!box) return;
    box.querySelectorAll('button[data-m]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.m === (this.metric ?? 'price'))));
  }
  choroText(v, metric = this.metric ?? 'price') {
    if (v === undefined || Number.isNaN(v)) return '–';
    if (metric === 'price') return `${fmtNum(v, 0)} €/MWh`;
    if (metric === 'renew') return `${fmtNum(v, 0)} %`;
    const u = this.choroUnit ?? 'MWh';
    return `${v >= 0 ? '+' : '−'}${readable(Math.abs(v), u).join(' ')}`;
  }
  applyChoro() {
    this.busyUntil = performance.now() + 1500; // let the colours glide
    if (!this.R || !this.choroData || !this.pickables || !THREE) return;
    const metric = this.metric ?? 'price'; const S = CHORO[metric];
    const P = this.period; const i = this.i ?? 0;
    this.choroUnit = this.R.cols['netflow:total']?.unit ?? this.choroUnit;
    // value per map part: single bidding zones first, country aggregates fill the gaps
    const partVal = new Map();
    const t0 = this.R.t[i];
    const entries = Object.entries(this.choroData).map(([z, d]) => [z, choroValue(d.R, metric, P, d.R === this.R ? i : d.R.t.indexOf(t0))]).filter(([, v]) => !Number.isNaN(v));
    for (const pass of [false, true]) {
      for (const [z, v] of entries) {
        if (!!AREA_BY_KEY[z]?.members !== pass) continue;
        for (const part of partsOf(z)) if (!partVal.has(part)) partVal.set(part, { z, v });
      }
    }
    this.partVal = partVal;
    const vs = [...partVal.values()].map(o => o.v);
    let lo = Math.min(...vs); let hi = Math.max(...vs);
    if (S.fixed) { lo = Math.max(S.fixed[0], Math.floor(lo / 10) * 10); hi = Math.min(S.fixed[1], Math.ceil(hi / 10) * 10); }
    if (S.diverging) { const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1; lo = -m; hi = m; }
    if (!(hi > lo)) { hi = lo + 1; }
    const M = THEME.map; const night = M.bloom > 0;
    const land = new THREE.Color(M.land);
    for (const m of this.pickables) {
      if (m.userData.viz) continue;
      m.userData.baseMat ??= m.material;
      const pv = partVal.get(m.userData.part);
      if (!pv) { m.material = m.userData.baseMat; continue; }
      const mat = m.userData.choroMat ??= fadeAtEdges(new THREE.MeshLambertMaterial({}));
      const tv = (pv.v - lo) / (hi - lo);
      const [r, g, b] = rampColor(S.stops, tv);
      const c = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
      const fresh = !mat.userData.to;
      mat.userData.to = { color: land.clone().lerp(c, night ? 0.2 : 0.5), emissive: c };
      if (fresh) { mat.color.copy(mat.userData.to.color); mat.emissive.copy(c); }
      m.userData.choroPulse = { c, speed: 1.1 + 2.2 * Math.abs(S.diverging ? 2 * tv - 1 : tv), phase: (m.userData.part.length * 1.7) % 6.28 };
      m.material = mat;
    }
    this.updateChoroGlow(partVal, S, lo, hi, night);
    // legend
    const box = this.host.querySelector('.map-choro'); if (!box) return;
    box.hidden = false;
    box.querySelector('.mc-title').textContent = `${P ? S.label : S.hourLabel}${P ? '' : ' · this hour'}`;
    box.querySelector('.mc-bar').style.background = `linear-gradient(90deg, ${S.stops.join(', ')})`;
    box.querySelector('.mc-lo').textContent = S.diverging ? `${this.choroText(lo, metric)} export` : this.choroText(lo, metric);
    box.querySelector('.mc-hi').textContent = S.diverging ? `${this.choroText(hi, metric)} import` : this.choroText(hi, metric);
    const nz = new Set([...partVal.values()].map(o => o.z)).size;
    const zr = this.zoneLabel?.el?.querySelector('.zrank');
    if (zr) {
      const own = entries.find(([z]) => z === this.area);
      if (own && entries.length > 1) {
        const sorted = entries.map(([, v]) => v).sort((a, b) => b - a);
        const rank = sorted.indexOf(own[1]) + 1;
        const ord = n => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
        const what = { price: 'most expensive', renew: 'greenest', net: 'biggest importer' }[metric];
        const [r, g, b] = rampColor(S.stops, (own[1] - lo) / (hi - lo));
        zr.innerHTML = `<i style="--c:rgb(${(r * 255) | 0},${(g * 255) | 0},${(b * 255) | 0})"></i>${esc(P ? S.label : S.hourLabel)} <b>${esc(this.choroText(own[1], metric))}</b> · ${rank === 1 ? 'the' : ord(rank)} ${what} of ${entries.length}`;
        zr.hidden = false;
      } else zr.hidden = true;
    }
    box.querySelector('.mc-note').textContent = `${nz} zone${nz === 1 ? '' : 's'} with data${this.choroNote ? ' · ' + this.choroNote : ''} · grey: no data`;
    this.dirty = true;
  }

  /** Neon borders round every coloured zone: they glow and pulse, faster where the value is more extreme. */
  updateChoroGlow(partVal, S, lo, hi, night) {
    const G = this.choroGlow ??= { group: new THREE.Group(), parts: new Map() };
    if (!G.group.parent) this.world.add(G.group);
    const V = THREE.Vector3;
    for (const [part, e] of G.parts) if (!partVal.has(part)) e.group.visible = false;
    for (const [part, pv] of partVal) {
      let e = G.parts.get(part);
      if (!e) {
        const feat = this.features.get(part); if (!feat) continue;
        const mat = choroGlowMat(THREE);
        const group = new THREE.Group();
        const mates = [...partVal].filter(([, q]) => q.z === pv.z).map(([k]) => this.features.get(k)?.geometry).filter(Boolean);
        for (const ring of outerRuns(feat.geometry, mates)) {
          const pts = ring.map(p => { const q = this.proj(p); return new V(q[0], q[1], BASE_H + 0.015); });
          const band = new THREE.Mesh(stripAlong(pts, this.u * (night ? 0.5 : 0.24), true), mat);
          band.renderOrder = 15; group.add(band);
        }
        e = { group, mat }; G.parts.set(part, e); G.group.add(group);
      }
      const tv = (pv.v - lo) / (hi - lo);
      const [r, g, b] = rampColor(S.stops, tv);
      const U = e.mat.uniforms;
      e.to ??= new THREE.Color();
      e.to.setRGB(r, g, b, THREE.SRGBColorSpace);
      if (!e.shown) { U.uColor.value.copy(e.to); e.shown = true; }
      U.uSpeed.value = 1.1 + 2.2 * Math.abs(S.diverging ? 2 * tv - 1 : tv);
      U.uPhase.value = (part.length * 1.7) % 6.28;
      U.uNight.value = night ? 1 : 0;
      U.uLen.value = this.u * 14;
      e.mat.blending = night ? THREE.AdditiveBlending : THREE.NormalBlending;
      e.group.visible = true;
    }
  }
  tickChoro(t, dt = 0.04) {
    const G = this.choroGlow; if (!G) return;
    const k = this.reduceMotion ? 1 : 1 - Math.exp(-dt * 7); // colours glide to their new value
    for (const e of G.parts.values()) if (e.group.visible) { e.mat.uniforms.uT.value = t; if (e.to) e.mat.uniforms.uColor.value.lerp(e.to, k); }
    const night = THEME.map.bloom > 0;
    for (const m of this.pickables ?? []) {
      const P = m.userData.choroPulse; if (!P || m.material !== m.userData.choroMat) continue;
      const to = m.material.userData.to; if (to) { m.material.color.lerp(to.color, k); m.material.emissive.lerp(to.emissive, k); }
      m.material.emissiveIntensity = night ? 0.12 : 0.05;
    }
  }

  // ---------- hover: the country under the mouse lights up, a spark runs along its border ----------
  setHover(key, e) {
    const tip = this.tip ??= Object.assign(document.createElement('div'), { className: 'map-tip' });
    if (!tip.isConnected) this.labels.appendChild(tip);
    if (key && e) {
      const r = this.canvasBox.getBoundingClientRect();
      const x = e.clientX - r.left; const y = e.clientY - r.top;
      const flip = x > r.width - 180;
      tip.style.transform = `translate(${(flip ? x - 14 : x + 14).toFixed(0)}px, ${(y + 16).toFixed(0)}px) translateX(${flip ? '-100%' : '0'})`;
    }
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    if (this.hover) { this.hover.group.traverse(o => { if (o.geometry && !o.userData.shared) o.geometry.dispose(); o.material?.dispose?.(); }); this.hover.group.removeFromParent(); this.hover = null; }
    tip.classList.toggle('on', !!key);
    this.dirty = true;
    if (!key) return;
    const selectable = key !== this.area && AREA_BY_KEY[key];
    const pv0 = (this.pickables ?? []).find(o => o.userData.key === key && !o.userData.viz && this.partVal?.has(o.userData.part));
    const pv = pv0 && this.partVal.get(pv0.userData.part);
    const S = CHORO[this.metric ?? 'price'];
    const valLine = pv ? `<em>${esc(this.period ? S.label : S.hourLabel)}: <b>${esc(this.choroText(pv.v))}</b>${pv.z !== key && AREA_BY_KEY[pv.z]?.members ? ` <small>(${esc(placeName(pv.z))})</small>` : ''}</em>` : '<em>no data for this view</em>';
    tip.innerHTML = `<b>${flagImg(key)}${esc(placeName(key))}</b>${valLine}<span>${key === this.area ? 'the zone shown' : selectable ? 'click to open' : ''}</span>`;
    const M = THEME.map; const night = M.bloom > 0;
    const accent = new THREE.Color(night ? 0x7fe0ff : M.zoneEdge);
    const group = new THREE.Group();
    // fill: the country's own slab, tinted, fading in
    const fillMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0, depthWrite: false, blending: night ? THREE.AdditiveBlending : THREE.NormalBlending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const meshes = (this.pickables ?? []).filter(o => o.userData.key === key && !o.userData.viz);
    for (const m of meshes) { const f = new THREE.Mesh(m.geometry, fillMat); f.position.z = 0.004; f.renderOrder = 20; f.userData.shared = true; group.add(f); }
    this.hoverMeshes = meshes.length;
    // border: a band of light along it, with a spark running round
    const lineMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: accent }, uT: { value: 0 }, uFade: { value: 0 }, uLen: { value: this.u * 10 }, uNight: { value: night ? 1 : 0 } },
      vertexShader: `varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uT; uniform float uFade; uniform float uLen; uniform float uNight; varying vec2 vUv;
        void main() {
          float k = abs(vUv.y - 0.5) * 2.0;
          float core = exp(-k * k * 18.0); float halo = exp(-k * k * 3.0) * 0.35;
          float ph = fract(vUv.x / uLen - uT * 0.4);
          float spark = pow(ph, 14.0);
          vec3 c = mix(uColor, vec3(1.0), spark * 0.85 + core * 0.25 * uNight);
          gl_FragColor = vec4(c, (core * (0.75 + 0.25 * spark) + halo * (1.0 + 2.0 * spark)) * uFade);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, blending: night ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const V = THREE.Vector3;
    const hg = [...new Set(meshes.map(m => m.userData.part))].map(k => this.features.get(k)?.geometry).filter(Boolean);
    for (const geom of hg) {
      for (const ring of outerRuns(geom, hg)) {
        const pts = ring.map(p => { const q = this.proj(p); return new V(q[0], q[1], BASE_H + 0.02); });
        const band = new THREE.Mesh(stripAlong(pts, this.u * (night ? 0.42 : 0.22), true), lineMat);
        band.renderOrder = 21;
        group.add(band);
      }
    }
    this.world.add(group);
    this.hover = { group, fillMat, lineMat, t0: performance.now(), night };
  }

  tickHover(t) {
    const H = this.hover; if (!H) return;
    const e = Math.min(1, (performance.now() - H.t0) / 260);
    const ease = 1 - (1 - e) ** 3;
    H.fillMat.opacity = ease * ((H.night ? 0.2 : 0.22) + (this.reduceMotion ? 0 : 0.05 * Math.sin(t * 3)));
    H.lineMat.uniforms.uFade.value = ease;
    H.lineMat.uniforms.uT.value = this.reduceMotion ? 0 : t;
    if (e < 1) this.dirty = true;
  }

  resize() {
    if (!this.renderer) return;
    const w = this.canvasBox.clientWidth; const h = this.canvasBox.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.cw = w; this.ch = h; this.obst = null;
    this.dirty = true;
    this.aspect = w / h;
    if (this.userView) this.applyCam({ x: this.camera.position.x, y: this.camera.position.y, h: this.camera.top }); // keep the user's view
    else if (this.view) this.frameView();
  }
  /** The user panned or zoomed: keep their view (until the zone changes) and offer a button back to the zone. */
  setUserView(on) {
    this.userView = on;
    this.dirty = true;
    let b = this.host.querySelector('.map-reset');
    if (!b && on) {
      b = Object.assign(document.createElement('button'), { type: 'button', className: 'map-reset', title: 'Back to the zone (or double-click the map)', innerHTML: '⌖ Re-centre' });
      b.onclick = () => { this.setUserView(false); this.frameView(); };
      this.canvasBox.after(b);
    }
    if (b) b.hidden = !on;
  }

  // fit the orthographic frustum to the zone and its neighbours, leaving room for the glass panels at the bottom
  frameView() {
    this.busyUntil = performance.now() + 1500;
    const { center, size } = this.view;
    const h = this.canvasBox.clientHeight || 1;
    const hud = this.host.querySelector('.map-side') ?? this.host.querySelector('.map-hud');
    const w = this.canvasBox.clientWidth || 1;
    const over = hud && getComputedStyle(hud).position === 'absolute' && hud.childElementCount ? hud.getBoundingClientRect() : null;
    const side = over && over.width < w * 0.6; // panels in a column on the right (wide screens) or along the bottom
    const hudH = over && !side ? over.height + 16 : 0;
    const hudW = side ? over.width + 24 : 0;
    const free = Math.max(0.35, 1 - hudH / h); // share of the height not covered by the panels
    const freeW = Math.max(0.4, 1 - hudW / w); // share of the width not covered
    const halfH = Math.max((size.y / 2) / free, (size.x / 2) / (this.aspect * freeW), 3) * 1.12;
    const halfW = halfH * this.aspect;
    const cy = center.y - halfH * (1 - free); // the zone sits in the middle of the free area
    const cx = center.x + halfW * (1 - freeW);
    const to = { x: cx, y: cy, h: halfH };
    this.frameH = halfH;
    if (this.flyFrom && !this.reduceMotion) { this.fly = { from: this.flyFrom, to, t0: performance.now() }; this.flyFrom = null; }
    else if (this.fly) this.fly.to = to; // resized while flying: aim at the new frame
    else this.applyCam(to);
    this.flyFrom = null;
    this.dirty = true;
  }
  applyCam({ x, y, h }) {
    const w = h * this.aspect;
    Object.assign(this.camera, { left: -w, right: w, top: h, bottom: -h });
    this.camera.position.set(x, y, 100);
    this.camera.lookAt(x, y, 0);
    this.camera.updateProjectionMatrix();
  }
  /** Wheel zoom glides to its target view. */
  tickCam(dt) {
    const T = this.camTo; if (!T) return;
    if (this.fly) { this.camTo = null; return; }
    const k = 1 - Math.exp(-dt * 14);
    const c = this.camera; const h = c.top;
    const nh = h + (T.h - h) * k;
    this.applyCam({ x: c.position.x + (T.x - c.position.x) * k, y: c.position.y + (T.y - c.position.y) * k, h: nh });
    if (Math.abs(T.h - nh) < T.h * 0.002 && Math.hypot(T.x - c.position.x, T.y - c.position.y) < T.h * 0.002) { this.applyCam(T); this.camTo = null; }
    this.dirty = true;
  }
  tickFly() {
    const F = this.fly; if (!F) return;
    const e0 = Math.min(1, (performance.now() - F.t0) / 950);
    const e = e0 < 0.5 ? 4 * e0 ** 3 : 1 - (-2 * e0 + 2) ** 3 / 2;
    // zoom out a little mid-way, like a flight
    const lift = 1 + 0.18 * Math.sin(Math.PI * e0) * Math.min(1, Math.hypot(F.to.x - F.from.x, F.to.y - F.from.y) / (F.to.h * 2));
    this.applyCam({ x: F.from.x + (F.to.x - F.from.x) * e, y: F.from.y + (F.to.y - F.from.y) * e, h: (F.from.h + (F.to.h - F.from.h) * e) * lift });
    if (e0 >= 1) this.fly = null;
    this.dirty = true;
  }

  // ---------- data ----------
  /** Rebuild the scene for a loaded frame (resampled as R) and the Explorer options. */
  async update(frame, R, opts) {
    await this.ready;
    this.stop();
    // remember where the camera looked (lon/lat), to fly from there to the new zone
    this.oldLL = this.proj && this.camera && this.inv ? { ll: this.inv(this.camera.position.x, this.camera.position.y), h: this.camera.top } : null;
    const sameZone = this.area === frame.area;
    this.sameZone = sameZone;
    this.R = R;
    this.area = frame.area;
    this.fly = null;
    if (!sameZone) this.setUserView(false);
    if (!sameZone && this.renderer && !this.reduceMotion) { const cv = this.renderer.domElement; cv.style.transition = 'none'; cv.style.opacity = '0.25'; requestAnimationFrame(() => requestAnimationFrame(() => { cv.style.transition = 'opacity .6s ease'; cv.style.opacity = '1'; })); }
    this.opts = opts;
    this.disposeWorld();

    const members = partsOf(this.area).filter(k => this.features.has(k));
    if (!members.length) { this.host.hidden = true; return; }
    this.host.hidden = false;

    // projection centred on the zone (equirectangular, corrected for latitude)
    const c = this.centroid(this.area);
    const k = Math.cos((c[1] * Math.PI) / 180);
    this.proj = ([lon, lat]) => [(lon - c[0]) * k, lat - c[1]];
    this.inv = (x, y) => [x / k + c[0], y + c[1]];

    this.span0 = 8;
    // borders and their colours (same as the Cross-border panel)
    const layout = borderLayout(R, this.area, opts.sched);
    this.layout = layout;
    const neighbourKeys = new Set([
      ...(AREA_BY_KEY[this.area]?.neighbours ?? []),
      ...layout.borderIds.map(id => id.slice(layout.pre.length)),
    ]);
    const neighbourParts = new Set([...neighbourKeys].flatMap(partsOf));

    this.frameCamera(members, neighbourParts);
    const zc = this.proj(c);
    const M = THEME.map; // colours follow the dark/light theme
    const night = M.bloom > 0;
    const glow = night ? THREE.AdditiveBlending : THREE.NormalBlending;
    const u = this.u; // size unit, proportional to the view
    this.scene.background = new THREE.Color(M.bg);
    this.hemi.color.setHex(M.sky); this.hemi.groundColor.setHex(M.ground); this.hemi.intensity = M.hemi;
    this.sun.intensity = M.sun;

    // ground: radial glow under the zone + fine grid, fading into the fog
    const G = this.span * 16;
    this.groundTex?.dispose();
    this.groundTex = radialTexture(hex(M.glowIn), hex(M.bg));
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(G, G), new THREE.MeshBasicMaterial({ map: this.groundTex }));
    ground.position.set(this.viewCenter.x, this.viewCenter.y, -0.02);
    this.world.add(ground);
    const grid = new THREE.GridHelper(G, Math.round(G), M.grid, M.grid);
    grid.rotation.x = Math.PI / 2;
    grid.position.set(this.viewCenter.x, this.viewCenter.y, -0.01);
    Object.assign(grid.material, { transparent: true, opacity: night ? 0.12 : 0.35, depthWrite: false });
    this.world.add(grid);

    // land: solid slabs; the zone is a lit plate
    this.pickables = [];
    if (!geoBox) {
      geoBox = [Infinity, Infinity, -Infinity, -Infinity];
      for (const f of this.features.values()) for (const poly of polygonsOf(f.geometry)) for (const [x, y] of poly[0]) {
        geoBox[0] = Math.min(geoBox[0], x); geoBox[1] = Math.min(geoBox[1], y); geoBox[2] = Math.max(geoBox[2], x); geoBox[3] = Math.max(geoBox[3], y);
      }
    }
    const b0 = this.proj([geoBox[0], geoBox[1]]); const b1 = this.proj([geoBox[2], geoBox[3]]);
    edgeFade.uBox.value = new THREE.Vector4(b0[0], b0[1], b1[0], b1[1]);
    const landMat = fadeAtEdges(new THREE.MeshLambertMaterial({ color: M.land }));
    const nbMat = fadeAtEdges(new THREE.MeshLambertMaterial({ color: M.neighbour }));
    const plateMat = new THREE.MeshLambertMaterial({ color: M.plate, emissive: M.plate, emissiveIntensity: night ? 0.35 : 0.2 });
    const keyOfPart = part => [...neighbourKeys].find(n => partsOf(n).includes(part)) ?? part;
    const seg = { edge: [], nb: [], zone: [], top: [] };
        for (const [key, f] of this.features) {
      const isMember = members.includes(key);
      const isNb = neighbourParts.has(key);
      const shapes = this.shapesOf(f.geometry);
      if (!shapes.length) continue;
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shapes, 1), isMember ? plateMat : isNb ? nbMat : landMat);
      mesh.position.z = BASE_H;
      mesh.geometry.computeBoundingBox();
      mesh.receiveShadow = true;
      mesh.userData.key = isMember ? this.area : keyOfPart(key);
      mesh.userData.part = key;
      this.world.add(mesh);
      this.pickables.push(mesh);
      this.segments(f.geometry, BASE_H + 0.012, isMember ? seg.zone : isNb ? seg.nb : seg.edge);
    }
    const lines = (arr, color, opacity) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const l = new THREE.LineSegments(g, fadeAtEdges(new THREE.LineBasicMaterial({ color, transparent: true, opacity, blending: glow, depthWrite: false })));
      this.world.add(l);
      return l;
    };
    lines(seg.edge, M.edge, night ? 0.9 : 1);
    lines(seg.nb, M.nbEdge, 1);
    lines(seg.zone, M.zoneEdge, 1);
    // the zone's production: a grid of blocks, one block = 1 % of the period's peak
    this.layers = this.stackLayers(R, opts);
    this.vizCtx = {
      layers: this.layers, u, zc, M, night, glow, BASE_H, stackH: this.stackH, stackMax: this.stackMax, key: this.area,
      lite: this.lite, reduceMotion: this.reduceMotion,
      scale: () => this.renderer.domElement.height / 2,
    };
    // the zone: its lit plate, and a hub of light where the flow lines meet (production by source is in the panel below)
    const hub = new THREE.Group();
    hub.position.set(zc[0], zc[1], BASE_H + 0.33);
    const hubColor = new THREE.Color(night ? 0xd8f6ff : M.zoneEdge);
    const thin = new THREE.RingGeometry(0.965, 1, 128);
    const mk = (geo, opacity) => new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: hubColor, transparent: true, opacity, blending: glow, depthWrite: false, side: THREE.DoubleSide }));
    const hubCore = mk(new THREE.CircleGeometry(1, 40), 1); hubCore.scale.setScalar(u * 0.16);
    const hubRing = mk(thin, night ? 0.8 : 0.9); hubRing.scale.setScalar(u * 0.85);
    const hubHalo = mk(thin, 0.6);
    hub.add(hubRing, hubHalo, hubCore);
    if (night) {
      const star = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.dotTex, color: 0xbfefff, transparent: true, opacity: 1, blending: glow, depthWrite: false }));
      star.scale.setScalar(u * 3.2);
      hub.add(star);
      hub.userData.star = star;
    }
    Object.assign(hub.userData, { halo: hubHalo });
    this.world.add(hub);
    this.hub = hub;
    this.viz = null; this.pulses = [];

    // fly lines to the neighbours: a hairline trajectory with a dot of light travelling in the flow direction
    const white = new THREE.Color(0xffffff);
    const ballGeom = new THREE.SphereGeometry(1, 12, 10);
    const discGeom = new THREE.CircleGeometry(1, 40);
    const thinRing = new THREE.RingGeometry(0.955, 1, 96);
    this.arcs = layout.borderIds.map(id => {
      const nb = id.slice(layout.pre.length);
      const p = this.centroid(nb);
      if (!p) return null;
      const a = this.proj(p);
      const dist0 = Math.hypot(a[0] - zc[0], a[1] - zc[1]) || 1;
      const back = Math.min(dist0 * 0.3, u * 0.9); // stop at the hub's ring
      const e = [zc[0] + ((a[0] - zc[0]) / dist0) * back, zc[1] + ((a[1] - zc[1]) / dist0) * back];
      const dist = dist0 - back;
      // 2D: the arc bends sideways in the map plane (always to the same side of its direction)
      const bend = dist * 0.3;
      const nx = -(e[1] - a[1]) / (dist || 1); const ny = (e[0] - a[0]) / (dist || 1);
      const zz = BASE_H + 0.3; // above the land and the block grid
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(a[0], a[1], zz),
        new THREE.Vector3((a[0] + e[0]) / 2 + nx * bend, (a[1] + e[1]) / 2 + ny * bend, zz),
        new THREE.Vector3(e[0], e[1], zz),
      );
      const hexColor = layout.color[id] ?? OTHER_COLOR;
      const color = new THREE.Color(hexColor);
      // the trajectory (as in a night-globe view): a hairline of light with a soft glow around it, brighter near
      // its ends; a comet travels along it in the flow direction
      const W = night ? u * 0.62 : u * 0.12;
      const tube = new THREE.Mesh(ribbon(curve, W), new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: color }, uAlpha: { value: 0.8 }, uHead: { value: 0 }, uDir: { value: 1 }, uTrail: { value: 0.2 }, uNight: { value: night ? 1 : 0 },
        },
        vertexShader: `varying vec2 vUv;
          void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `uniform vec3 uColor; uniform float uAlpha; uniform float uHead; uniform float uDir; uniform float uTrail; uniform float uNight;
          varying vec2 vUv;
          void main() {
            float x = vUv.x;
            float k = abs(vUv.y - 0.5) * 2.0;                          // 0 on the line, 1 at the strip edge
            float core = exp(-k * k * mix(3.0, 75.0, uNight));
            float halo = exp(-k * k * 4.5) * 0.3 * uNight;
            float ends = smoothstep(0.0, 0.035, x) * smoothstep(1.0, 0.965, x);
            float d = (uHead - x) * uDir;                              // distance behind the comet
            float trail = (d >= 0.0 && d < uTrail) ? pow(1.0 - d / uTrail, 2.4) : 0.0;
            float lift = 0.55 + 0.45 * pow(abs(x - 0.5) * 2.0, 3.0);  // the line brightens towards its nodes
            vec3 tint = mix(uColor, mix(uColor, vec3(0.62, 0.9, 1.0), 0.6), uNight); // icy at night, chart colour by day
            vec3 c = tint * (core * lift + halo) + mix(tint, vec3(1.0), 0.7) * trail * (core + halo * 1.6) * mix(0.35, 1.0, uNight);
            float a = (core * (mix(0.75, 0.62, uNight) * lift + trail * 0.7) + halo * (0.7 + trail)) * ends * uAlpha;
            gl_FragColor = vec4(c, a);
            #include <colorspace_fragment>
          }`,
        transparent: true, blending: glow, depthWrite: false,
      }));
      this.world.add(tube);
      // the travelling dot: a bright core and, at night, a soft glow around it
      const dot = new THREE.Group();
      dot.add(new THREE.Mesh(ballGeom, new THREE.MeshBasicMaterial({ color: night ? color.clone().lerp(white, 0.6) : color, transparent: true, opacity: 1, blending: glow, depthWrite: false })));
      if (night) {
        const glowSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.dotTex, color: color.clone().lerp(new THREE.Color(0x9fe6ff), 0.6), transparent: true, opacity: 1, blending: glow, depthWrite: false }));
        glowSprite.scale.setScalar(11);
        dot.add(glowSprite);
      }
      this.world.add(dot);
      // node on the neighbour: a bright point of light inside a thin ring, and a ring that ripples out
      const marker = new THREE.Group();
      marker.position.set(a[0], a[1], BASE_H + 0.32);
      const ice = new THREE.Color(0xbfefff);
      const bright = night ? color.clone().lerp(ice, 0.75) : color;
      const disc = new THREE.Mesh(discGeom, new THREE.MeshBasicMaterial({ color: night ? white : color, transparent: true, opacity: 1, blending: glow, depthWrite: false }));
      const ring = new THREE.Mesh(thinRing, new THREE.MeshBasicMaterial({ color: bright, transparent: true, opacity: night ? 0.75 : 0.9, blending: glow, depthWrite: false, side: THREE.DoubleSide }));
      const halo = new THREE.Mesh(thinRing, new THREE.MeshBasicMaterial({ color: bright, transparent: true, opacity: 0.6, blending: glow, depthWrite: false, side: THREE.DoubleSide }));
      ring.scale.setScalar(u * 0.62);
      marker.add(ring, halo, disc);
      if (night) {
        const star = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.dotTex, color: bright, transparent: true, opacity: 0.95, blending: glow, depthWrite: false }));
        star.scale.setScalar(u * 1.5);
        marker.add(star);
        marker.userData.star = star;
      }
      Object.assign(marker.userData, { disc, halo, ring, phase: Math.random() });
      this.world.add(marker);
      const values = R.cols[id].values;
      return { id, nb, curve, tube, dot, u: Math.random(), marker, values, color: hexColor, end: a };
    }).filter(Boolean);
    this.maxFlow = Math.max(1e-9, ...this.arcs.flatMap(A => Array.from(A.values, v => (Number.isNaN(v) ? 0 : Math.abs(v)))));


    this.buildLabels(neighbourKeys);
    this.lastIndex = this.defaultIndex();
    this.setIndex(this.lastIndex, true);
    this.applyChoro();
  }

  stackLayers(R, opts) {
    const genIds = Object.keys(R.cols).filter(id => /^gen:B\d\d$/.test(id));
    const groups = new Map();
    for (const id of genIds) {
      const g = PSR[id.slice(4, 7)]?.group ?? 'Other';
      const arr = groups.get(g) ?? new Float64Array(R.t.length);
      R.cols[id].values.forEach((x, i) => { if (!Number.isNaN(x) && x > 0) arr[i] += x; });
      groups.set(g, arr);
    }
    const layers = [...groups.entries()].sort((a, b) => GROUPS[a[0]].order - GROUPS[b[0]].order)
      .map(([g, vals]) => ({ name: g, color: GROUPS[g].color, vals }));
    const netId = opts.sched ? 'netsched:total' : 'netflow:total';
    if (layers.length && opts.imports && R.cols[netId]) {
      layers.push({ name: 'Net imports', color: OTHER_COLOR, vals: Float64Array.from(R.cols[netId].values, x => (Number.isNaN(x) || x < 0 ? 0 : x)) });
    }
    // the tower's scale: the period's highest total (the cage's 100 % ring)
    let max = 0;
    for (let i = 0; i < R.t.length; i++) { let sum = 0; for (const L of layers) sum += L.vals[i]; if (sum > max) max = sum; }
    this.stackMax = max || 1;
    return layers;
  }

  defaultIndex() {
    // latest interval that has generation (or any flow) data
    const has = i => this.layers.some(L => L.vals[i] > 0) || this.arcs.some(A => !Number.isNaN(A.values[i]));
    for (let i = this.R.t.length - 1; i >= 0; i--) if (has(i)) return i;
    return 0;
  }

  centroid(key) {
    let sx = 0; let sy = 0; let sa = 0;
    for (const part of partsOf(key)) {
      const f = this.features.get(part);
      if (!f) continue;
      // centroid of the largest polygon only, so islands and overseas bits don't pull it away
      const polys = polygonsOf(f.geometry);
      let best = null; let bestA = 0;
      for (const p of polys) { const a = Math.abs(ringArea(p[0])); if (a > bestA) { bestA = a; best = p; } }
      if (!best) continue;
      const [x, y] = ringCentroid(best[0]);
      sx += x * bestA; sy += y * bestA; sa += bestA;
    }
    return sa ? [sx / sa, sy / sa] : null;
  }

  shapesOf(geometry) {
    const shapes = [];
    for (const poly of polygonsOf(geometry)) {
      const outer = poly[0].map(p => new THREE.Vector2(...this.proj(p)));
      if (outer.length < 3) continue;
      const shape = new THREE.Shape(outer);
      for (const hole of poly.slice(1)) shape.holes.push(new THREE.Path(hole.map(p => new THREE.Vector2(...this.proj(p)))));
      shapes.push(shape);
    }
    return shapes;
  }

  /** Push the rings of a geometry as line segments (x,y,z pairs) into out. */
  segments(geometry, z, out) {
    for (const poly of polygonsOf(geometry)) {
      for (const ring of poly) {
        let prev = null;
        for (const p of ring) {
          const [x, y] = this.proj(p);
          if (prev) out.push(prev[0], prev[1], z, x, y, z);
          prev = [x, y];
        }
      }
    }
  }

  frameCamera(members, neighbourParts) {
    const box = new THREE.Box2();
    const add = key => {
      const f = this.features.get(key); if (!f) return;
      for (const poly of polygonsOf(f.geometry)) {
        if (Math.abs(ringArea(poly[0])) < 0.3) continue; // skip small islands
        for (const p of poly[0]) box.expandByPoint(new THREE.Vector2(...this.proj(p)));
      }
    };
    members.forEach(add);
    neighbourParts.forEach(k => { if (!['RU', 'TR', 'UA', 'BY', 'DZ', 'MA', 'LY', 'KZ', 'IR', 'SY', 'IQ'].includes(k)) add(k); });
    const size = new THREE.Vector2(); box.getSize(size);
    const center = new THREE.Vector2(); box.getCenter(center);
    const span = Math.max(size.x / Math.max(this.aspect, 1), size.y, 6);
    // tallest hour of the period = about a third of the view, whatever the zone's size
    this.stackH = Math.min(Math.max(span * 0.42, 2), 9);
    this.span = span;
    this.u = span / 40;
    this.viewCenter = center;
    this.view = { center, size };
    if (this.oldLL && !this.sameZone) { const q = this.proj(this.oldLL.ll); this.flyFrom = { x: q[0], y: q[1], h: this.oldLL.h }; }
    this.oldLL = null;
    this.scene.fog = null;
    this.frameView();
    this.sun.position.set(center.x - span * 0.6, center.y - span * 0.9, span * 1.6);
    this.sun.target.position.set(center.x, center.y, 0);
  }

  // ---------- labels ----------
  buildLabels(neighbourKeys) {
    this.labels.innerHTML = '';
    this.labelItems = [];
    const add = (html, cls, pos) => {
      const el = document.createElement('div');
      el.className = 'map-label ' + cls;
      el.innerHTML = html;
      this.labels.appendChild(el);
      const item = { el, pos: new THREE.Vector3(...pos) };
      this.labelItems.push(item);
      return item;
    };
    const zc = this.proj(this.centroid(this.area));
    const name = k => `${flagImg(k)}${esc(k.replace('_', '-'))}`;
    // the zone's card sits in the top-left corner, so the hub and its lines stay clear
    const zel = document.createElement('div');
    zel.className = 'map-label zone fixed';
    zel.innerHTML = `<span class="ztag">Reference zone</span><b class="zn">${flagImg(this.area)}${esc(AREA_BY_KEY[this.area]?.label ?? this.area)}</b><span class="price"></span><span class="sub"></span><div class="zmix" aria-label="Production by source"><div class="zbar"></div><div class="zleg"></div></div><div class="zrank"></div>`;
    this.labels.appendChild(zel);
    this.zoneLabel = { el: zel, pos: new THREE.Vector3(zc[0], zc[1], 0) };
    // busy zones (e.g. DE-LU has ~12 borders): full cards for the 6 biggest flows, compact chips for the rest
    const mean = A => { let s = 0; let n = 0; for (const v of A.values) if (!Number.isNaN(v)) { s += Math.abs(v); n++; } return n ? s / n : 0; };
    const ranked = [...this.arcs].sort((a, b) => mean(b) - mean(a));
    for (const A of this.arcs) {
      const mini = this.arcs.length > 7 && ranked.indexOf(A) >= 6;
      A.label = add(`<b>${name(A.nb)}</b><span class="v"></span>`, mini ? 'nb mini' : 'nb', [A.end[0], A.end[1], BASE_H + 0.2]);
      A.label.el.style.setProperty('--c', A.color);
      A.label.v = A.label.el.querySelector('.v');
    }
    // other neighbours without flow data: just their name (skipped when the map is already busy)
    if (this.arcs.length <= 7) {
      for (const nb of neighbourKeys) {
        if (this.arcs.some(A => A.nb === nb)) continue;
        const p = this.centroid(nb); if (!p) continue;
        const q = this.proj(p);
        add(`<b>${name(nb)}</b>`, 'nb muted', [q[0], q[1], BASE_H + 0.2]);
      }
    }
  }

  // ---------- time ----------
  /** Show the interval that contains local time t (as used on the charts' x axis). */
  setTime(t) {
    if (!this.R || t === null || t === undefined) return;
    if (this.period) { this.hourT = t; return; } // period view: the map does not follow the pointer
    this.pendingT = t; // applied once per animation frame (pointer moves fire much faster)
    if (!this.visible || document.hidden) this.applyTime();
  }

  applyTime() {
    const t = this.pendingT;
    this.pendingT = undefined;
    if (t === undefined || !this.R) return;
    const T = this.R.t;
    let lo = 0; let hi = T.length - 1;
    if (t < T[0]) return;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (T[mid] <= t) lo = mid; else hi = mid - 1; }
    this.setIndex(lo);
  }

  setMode(mode) {
    const period = mode === 'period';
    if (period === this.period) return;
    this.period = period;
    if (period) this.stop();
    this.syncMode();
    if (!this.R) return;
    if (!period && this.hourT !== undefined) { this.pendingT = this.hourT; this.hourT = undefined; this.applyTime(); }
    this.setIndex(this.i, true);
  }

  syncMode() {
    for (const b of this.host.querySelectorAll('.map-mode button')) b.setAttribute('aria-pressed', String((b.dataset.mode === 'period') === this.period));
    this.host.classList.toggle('period', this.period);
    const sub = this.host.querySelector('.map-head .sub');
    if (sub) sub.textContent = this.period ? 'totals for the selected period' : 'same hour as the charts below';
  }

  setIndex(i, force = false) {
    if (!this.R || (!force && i === this.i)) return;
    this.i = i;
    this.dirty = true;
    const R = this.R;
    // values to show: hour i, or the whole period (energy is summed, power and prices are averaged)
    const P = this.period;
    const isEnergy = unit => /Wh$/.test(unit || '');
    const agg = (arr, unit, mean = false) => {
      let sum = 0; let n = 0;
      for (let k = 0; k < arr.length; k++) { const x = arr[k]; if (!Number.isNaN(x)) { sum += x; n++; } }
      return n ? (mean || !isEnergy(unit) ? sum / n : sum) : NaN;
    };
    const at = (arr, unit, mean = false) => (P ? agg(arr, unit, mean) : arr[i]);
    const txt = (v, unit) => readable(v, unit).join(' ');
    const genUnit = this.layers.length ? (R.cols[Object.keys(R.cols).find(id => /^gen:B\d\d$/.test(id))]?.unit ?? '') : '';
    const lv = this.layers.map(L => (P ? agg(L.vals, genUnit) : L.vals[i]) || 0);
    this.viz?.set(i, P ? { vals: lv, full: isEnergy(genUnit) } : null);
    // zone label just north of the block grid (seen from above it would otherwise cover it)

    // arcs
    const flowVals = this.arcs.map(A => at(A.values, R.cols[A.id]?.unit));
    const maxNow = P ? Math.max(1e-9, ...flowVals.map(v => (Number.isNaN(v) ? 0 : Math.abs(v)))) : this.maxFlow;
    // each label also says its share of all the zone's net imports (or of its net exports)
    const totImp = flowVals.reduce((t, v) => t + (v > 0 ? v : 0), 0);
    const totExp = flowVals.reduce((t, v) => t + (v < 0 ? -v : 0), 0);
    this.arcs.forEach((A, k) => {
      const v = flowVals[k];
      const a = Number.isNaN(v) ? 0 : Math.abs(v) / maxNow;
      A.v = v;
      A.dir = v >= 0 ? 1 : -1; // + import: from neighbour into the zone
      A.tube.material.uniforms.uAlpha.value = Number.isNaN(v) ? 0.3 : 0.6 + 0.4 * Math.sqrt(a);
      A.tube.material.uniforms.uDir.value = A.dir;
      A.speed = 0.07 + 0.4 * a;
      A.live = !Number.isNaN(v) && a > 0.01;
      A.dotSize = this.u * (0.07 + 0.07 * Math.sqrt(a));
      A.dot.visible = A.live;
      A.marker.visible = !Number.isNaN(v);
      A.marker.userData.disc.scale.setScalar(this.u * (0.09 + 0.09 * Math.sqrt(a)));
      const unit = R.cols[A.id]?.unit ?? '';
      const tot = v >= 0 ? totImp : totExp;
      const share = tot > 0 && Math.abs(v) > 0 ? Math.abs(v) / tot * 100 : NaN;
      const pctTxt = Number.isNaN(share) ? '' : `<b class="pct" title="share of all ${v >= 0 ? 'net imports' : 'net exports'}">${share >= 99.5 ? '100' : share < 1 ? '<1' : share.toFixed(0)}%</b>`;
      A.label.v.innerHTML = Number.isNaN(v) ? '–' : (v >= 0 ? '→ <em>net import </em>' : '← <em>net export </em>') + esc(txt(Math.abs(v), unit)) + pctTxt;
      A.label.el.classList.toggle('exp', v < 0);
    });
    // zone label: name, price, production
    const priceCol = R.cols.price ?? Object.entries(R.cols).find(([id]) => id.startsWith('price:'))?.[1];
    const price = priceCol ? at(priceCol.values, priceCol.unit, true) : NaN;
    const zl = this.zoneLabel.el;
    const pu = priceCol?.unit.replace('EUR', '€') ?? '';
    zl.querySelector('.price').textContent = priceCol && !Number.isNaN(price) ? `${P ? 'avg ' : ''}${fmtNum(price, 0)} ${pu}` : '';
    let sub = '';
    if (this.layers.length) {
      const own = this.layers.map((L, k) => [L, lv[k]]).filter(([L]) => L.name !== 'Net imports');
      const top = own.slice().sort((a, b) => b[1] - a[1])[0];
      const prod = own.reduce((s2, [, v]) => s2 + v, 0);
      const verb = isEnergy(genUnit) ? (P ? 'produced in the period' : 'produced') : (P ? 'average output' : 'output');
      if (prod > 0) sub = `${txt(prod, genUnit)} ${verb}${top && top[1] > 0 ? ` · mostly ${top[0].name.toLowerCase()}` : ''}`;
    }
    zl.querySelector('.sub').textContent = sub;
    // summed production of the zone: one stacked bar (same colours as the Generation mix chart)
    {
      const own = this.layers.map((L, k) => ({ name: L.name, color: L.color, v: Math.max(0, lv[k] || 0) })).filter(o => o.name !== 'Net imports' && o.v > 0);
      const tot = own.reduce((a, o) => a + o.v, 0);
      const mix = zl.querySelector('.zmix');
      mix.hidden = !(tot > 0);
      if (tot > 0) {
        own.sort((a, b) => b.v - a.v);
        morph(mix.querySelector('.zbar'), own.map(o => `<i style="width:${((100 * o.v) / tot).toFixed(2)}%;--c:${o.color}" title="${esc(o.name)} ${fmtNum((100 * o.v) / tot, 0)} %"></i>`).join(''));
        const top = own.slice(0, 4);
        const rest = tot - top.reduce((a, o) => a + o.v, 0);
        mix.querySelector('.zleg').innerHTML = top.map(o => `<span><i style="--c:${o.color}"></i>${esc(o.name)} <b>${fmtNum((100 * o.v) / tot, 0)}%</b></span>`).join('') + (rest / tot > 0.005 ? `<span><i style="--c:#8a8fa3"></i>Rest <b>${fmtNum((100 * rest) / tot, 0)}%</b></span>` : '');
      }
    }
    for (const L of this.labelItems) L.size = null;
    const last = this.lastIndex ?? R.t.length - 1;
    const when = P ? fmtRange(R.t[0], R.t[last]) : fmtLocal(R.t[i], R.res);
    this.host.querySelector('.map-time').textContent = when;
    this.onIndex?.(P ? null : R.t[i]); // the charts mark the map's hour only in the hour view
    const netCol = R.cols[this.opts.sched ? 'netsched:total' : 'netflow:total'];
    renderHud(this.host.querySelector('.map-hud'), {
      layers: this.layers.map((L, k) => ({ name: L.name, color: L.color, v: lv[k] })),
      unit: genUnit || R.cols.load?.unit || '',
      load: R.cols.load ? at(R.cols.load.values, R.cols.load.unit) : NaN, loadUnit: R.cols.load?.unit,
      period: P, when, price: priceCol ? price : NaN, priceUnit: pu,
      net: netCol ? at(netCol.values, netCol.unit) : NaN,
      flows: this.arcs.map(A => {
        const u = R.cols[A.id]?.unit ?? '';
        // gross per direction: hours of import and hours of export summed separately
        const imp = at(A.values.map(x => (x > 0 ? x : Number.isNaN(x) ? NaN : 0)), u);
        const exp = at(A.values.map(x => (x < 0 ? -x : Number.isNaN(x) ? NaN : 0)), u);
        return { nb: A.nb, color: A.color, v: A.v, unit: u, imp, exp };
      }),
      zoneName: AREA_BY_KEY[this.area]?.label ?? this.area,
    });
    const items = this.layers.filter((L, k) => lv[k] > 0).slice().reverse();
    const caption = !this.viz ? '' : !P ? this.viz.caption
      : isEnergy(genUnit) ? 'Period mix · 1 block = 1 % of production' : "Period average · 1 block = 1 % of the peak";
    this.host.querySelector('.map-legend').innerHTML = this.viz && items.length
      ? (caption ? `<span class="cap">${esc(caption)}</span>` : '') + items.map(L => `<span><i style="background:${L.color}"></i>${esc(L.name)}</span>`).join('')
      : '';
    if (this.choroData) this.applyChoro();
  }

  togglePlay() { if (this.playing) this.stop(); else this.play(); }
  play() {
    if (!this.R) return;
    if (this.period) this.setMode('hour'); // playing goes hour by hour
    this.onPlay?.();
    this.playing = true;
    this.host.classList.add('playing');
    this.host.querySelector('.map-play').setAttribute('aria-label', 'Pause');
    const end = this.lastIndex ?? this.R.t.length - 1;
    if (this.i >= end) { this.setIndex(0); this.onTimeChange?.(this.R.t[0]); }
    const stepMs = Math.max(30, Math.min(120, 12000 / this.R.t.length));
    this.timer = setInterval(() => {
      if (this.i >= end) { this.stop(); return; }
      this.setIndex(this.i + 1);
      this.onTimeChange?.(this.R.t[this.i]);
    }, stepMs);
  }
  stop() {
    clearInterval(this.timer);
    this.playing = false;
    this.host.classList.remove('playing');
    this.host.querySelector('.map-play')?.setAttribute('aria-label', 'Play through the period');
  }

  // ---------- render loop ----------
  frame() {
    if (!this.visible || document.hidden) return;
    if (this.pendingT !== undefined) this.applyTime();
    // ambient animation at ~30 fps; nothing when motion is reduced
    const now = performance.now();
    const moving = !this.reduceMotion && (this.fly || this.camTo || this.labelsMoving || this.hoverKey || now < (this.busyUntil || 0) || (this.arcs ?? []).some(A => A.live));
    if (!this.dirty && !moving) return;
    this.lastRender = now;
    this.dirty = false;
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const t = this.reduceMotion ? 0.35 : this.clock.elapsedTime;
    for (const A of this.arcs ?? []) {
      if (A.live) {
        if (!this.reduceMotion) A.u = (A.u + dt * A.speed * A.dir + 1) % 1;
        A.dot.position.copy(A.curve.getPointAt(A.u));
        const fade = Math.min(1, A.u / 0.05, (1 - A.u) / 0.05); // appear and vanish at the ends
        A.dot.scale.setScalar(A.dotSize * Math.max(fade, 0.001));
        A.tube.material.uniforms.uHead.value = A.u;
      }
      A.tube.material.uniforms.uTrail.value = A.live ? 0.34 : 0;
      const m = A.marker.userData;
      m.halo.scale.setScalar(this.u * 1.1);
      m.halo.material.opacity = 0.35;
    }
    this.viz?.tick(t, dt);
    if (this.hub) {
      const h = this.hub.userData;
      h.halo.scale.setScalar(this.u * 1.6);
      h.halo.material.opacity = 0.3;
    }
    this.tickFly();
    this.tickCam(dt);
    this.tickHover(t);
    this.tickChoro(t, dt);
    for (const r of this.pulses ?? []) r.visible = false;
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
  }

  // Labels follow their 3D anchor; the ones that would overlap are nudged apart (zone label first).
  placeLabels() {
    const w = this.cw ||= this.canvasBox.clientWidth; const h = this.ch ||= this.canvasBox.clientHeight; // sizes kept by resize(): no layout read per frame
    const now = performance.now(); const dt = Math.min(0.1, (now - (this.lastPlace || now)) / 1000); this.lastPlace = now;
    const ease = this.reduceMotion ? 1 : 1 - Math.exp(-dt * 9);
    let moving = false;
    const v = new THREE.Vector3();
    // the glass panels over the map and the zone card are obstacles too (measured at most 3 times a second)
    if (!this.obst || now - this.obstAt > 350) {
      this.obstAt = now; this.obst = [];
      const sr = this.canvasBox.getBoundingClientRect();
      const add = el => { const r = el.getBoundingClientRect(); if (r.width) this.obst.push({ x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height }); };
      const hud = this.host.querySelector('.map-side') ?? this.host.querySelector('.map-hud');
      if (hud && getComputedStyle(hud).position === 'absolute') hud.querySelectorAll('.tile, .hero-period, .hud-card, .strip-card').forEach(add);
      this.host.querySelectorAll('.map-choro:not([hidden]), .map-head').forEach(add);
      if (this.zoneLabel?.el?.isConnected) add(this.zoneLabel.el);
    }
    const placed = this.obst.slice();
    if (this.hub) { v.copy(this.hub.position).project(this.camera); const hx = ((v.x + 1) / 2) * w; const hy = ((1 - v.y) / 2) * h; placed.push({ x: hx - 22, y: hy - 22, w: 44, h: 44 }); }
    const hits = r => placed.some(q => r.x < q.x + q.w + 4 && r.x + r.w + 4 > q.x && r.y < q.y + q.h + 3 && r.y + r.h + 3 > q.y);
    for (const L of this.labelItems ?? []) {
      v.copy(L.pos).project(this.camera);
      const off = v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1;
      if (L.off !== off) { L.el.style.display = off ? 'none' : ''; L.off = off; }
      if (off) { L.ox = undefined; continue; }
      if (!L.size?.[0]) L.size = [L.el.offsetWidth, L.el.offsetHeight];
      const [lw, lh] = L.size;
      const ax = ((v.x + 1) / 2) * w; const ay = ((1 - v.y) / 2) * h;
      let r = { x: ax - lw / 2, y: ay - lh, w: lw, h: lh };
      // spiral outwards in small steps; keep the first free spot
      const sx = lw * 0.5 + 4; const sy = lh * 0.5 + 3;
      const dirs = [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]];
      if (hits(r)) {
        search: for (let k = 1; k <= 6; k++) {
          for (const [ux, uy] of dirs) {
            const c = { ...r, x: r.x + ux * k * sx, y: r.y + uy * k * sy };
            if (!hits(c)) { r = c; break search; }
          }
        }
      }
      r.x = Math.min(Math.max(r.x, 4), w - r.w - 4); // stay inside the frame
      r.y = Math.min(Math.max(r.y, 4), h - r.h - 4);
      placed.push(r);
      // the free spot can change from one frame to the next while the map moves: glide to it instead of jumping
      const tx = r.x - ax; const ty = r.y - ay;
      if (L.ox === undefined) { L.ox = tx; L.oy = ty; }
      else { L.ox += (tx - L.ox) * ease; L.oy += (ty - L.oy) * ease; }
      if (Math.abs(tx - L.ox) > 0.5 || Math.abs(ty - L.oy) > 0.5) moving = true;
      const x = Math.min(Math.max(ax + L.ox, 4), w - lw - 4); const y = Math.min(Math.max(ay + L.oy, 4), h - lh - 4);
      const tr = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      if (L.tr !== tr) { L.el.style.transform = tr; L.tr = tr; }
    }
    this.labelsMoving = moving;
  }

  disposeWorld() {
    if (this.hover) { this.hover.group.removeFromParent(); this.hover.group.traverse(o => { if (o.geometry && !o.userData.shared) o.geometry.dispose(); o.material?.dispose?.(); }); this.hover = null; this.hoverKey = null; this.tip?.classList.remove('on'); }
    this.world?.traverse(o => { o.geometry?.dispose(); if (o.material && o.material !== this._keep) o.material.dispose?.(); o.userData?.choroMat?.dispose(); o.userData?.baseMat?.dispose?.(); });
    this.world?.clear();
    this.arcs = [];
    this.pulses = [];
    this.hub = null;
    this.choroGlow = null;
    this.viz = null;
    this.layers = [];
  }
}
