// 3D map above the Explorer charts (three.js). It always shows the same hour as the charts:
// the zone is a column stacked by fuel (colours of the Generation mix panel), and arcs to the
// neighbours carry the cross-border flows (colours of the Cross-border panel).
import { PSR, GROUPS, OTHER_COLOR } from '../core/psr.js';
import { AREA_BY_KEY } from '../core/areas.js';
import { fmtLocal } from '../core/time.js';
import { borderLayout } from './charts.js';
import { fmtNum, esc } from './format.js';
import { THEME } from './theme.js';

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

const BASE_H = 0.35;

let THREE = null;
let OrbitControls = null;
async function loadThree() {
  if (THREE) return;
  THREE = await import('three');
  ({ OrbitControls } = await import('three/addons/controls/OrbitControls.js'));
}

let geoPromise = null;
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
  constructor(host, { onSelectZone, onTimeChange } = {}) {
    this.host = host;
    this.onSelectZone = onSelectZone;
    this.onTimeChange = onTimeChange; // called while playing, so the charts follow the map
    this.ready = this.init();
    this.i = 0;
    this.playing = false;
  }

  async init() {
    await loadThree();
    const geo = await loadGeo();
    this.features = new Map(geo.features.map(f => [f.properties.key, f]));

    const canvasBox = this.host.querySelector('.map-canvas');
    this.canvasBox = canvasBox;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    canvasBox.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;
    const camera = new THREE.PerspectiveCamera(32, 2, 0.1, 1000);
    camera.up.set(0, 0, 1);
    this.camera = camera;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0xc9d3e3, 1.6);
    scene.add(this.hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0005;
    sun.shadow.radius = 4;
    scene.add(sun, sun.target);
    this.sun = sun;

    this.controls = new OrbitControls(camera, renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: 1.2, rotateSpeed: 0.6, zoomSpeed: 0.8 });

    this.world = new THREE.Group();
    scene.add(this.world);
    this.labels = this.host.querySelector('.map-labels');

    // click a neighbour to open it
    this.raycaster = new THREE.Raycaster();
    let down = null;
    renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    renderer.domElement.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const key = this.pick(e);
      if (key && key !== this.area && AREA_BY_KEY[key]) this.onSelectZone?.(key);
    });
    renderer.domElement.addEventListener('pointermove', e => {
      const key = this.pick(e);
      renderer.domElement.style.cursor = key && key !== this.area && AREA_BY_KEY[key] ? 'pointer' : 'grab';
    });

    this.host.querySelector('.map-play').onclick = () => this.togglePlay();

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

  resize() {
    if (!this.renderer) return;
    const w = this.canvasBox.clientWidth; const h = this.canvasBox.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ---------- data ----------
  /** Rebuild the scene for a loaded frame (resampled as R) and the Explorer options. */
  async update(frame, R, opts) {
    await this.ready;
    this.stop();
    this.R = R;
    this.area = frame.area;
    this.opts = opts;
    this.disposeWorld();

    const members = partsOf(this.area).filter(k => this.features.has(k));
    if (!members.length) { this.host.hidden = true; return; }
    this.host.hidden = false;

    // projection centred on the zone (equirectangular, corrected for latitude)
    const c = this.centroid(this.area);
    const k = Math.cos((c[1] * Math.PI) / 180);
    this.proj = ([lon, lat]) => [(lon - c[0]) * k, lat - c[1]];

    this.span0 = 8;
    // borders and their colours (same as the Cross-border panel)
    const layout = borderLayout(R, this.area, opts.sched);
    this.layout = layout;
    const neighbourKeys = new Set([
      ...(AREA_BY_KEY[this.area]?.neighbours ?? []),
      ...layout.borderIds.map(id => id.slice(layout.pre.length)),
    ]);
    const neighbourParts = new Set([...neighbourKeys].flatMap(partsOf));

    // land: every shape, zone parts and neighbours tinted
    this.pickables = [];
    const M = THEME.map; // colours follow the dark/light theme
    this.hemi.color.setHex(M.sky); this.hemi.groundColor.setHex(M.ground); this.hemi.intensity = M.hemi;
    this.sun.intensity = M.sun;
    const landMat = new THREE.MeshStandardMaterial({ color: M.land, roughness: 0.95 });
    const nbMat = new THREE.MeshStandardMaterial({ color: M.neighbour, roughness: 0.9 });
    const plateMat = new THREE.MeshStandardMaterial({ color: M.plate, roughness: 0.6, emissive: M.plate, emissiveIntensity: 0.25 });
    const edgeMat = new THREE.LineBasicMaterial({ color: M.edge, transparent: true, opacity: 0.9 });
    const nbEdgeMat = new THREE.LineBasicMaterial({ color: M.nbEdge });
    const keyOfPart = part => [...neighbourKeys].find(n => partsOf(n).includes(part)) ?? part;
    for (const [key, f] of this.features) {
      const isMember = members.includes(key);
      const isNb = neighbourParts.has(key);
      const shapes = this.shapesOf(f.geometry);
      if (!shapes.length) continue;
      const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(shapes, { depth: BASE_H, bevelEnabled: false, curveSegments: 1 }), isMember ? plateMat : isNb ? nbMat : landMat);
      mesh.receiveShadow = true;
      mesh.userData.key = isMember ? this.area : keyOfPart(key);
      this.world.add(mesh);
      this.pickables.push(mesh);
      for (const line of this.outlines(f.geometry, BASE_H + 0.01)) this.world.add(new THREE.Line(line, isNb || isMember ? nbEdgeMat : edgeMat));
    }

    // the zone column: one mesh per fuel group, sharing the zone's shape (depth 1, scaled in z)
    const zoneShapes = members.flatMap(m => this.shapesOf(this.features.get(m).geometry));
    this.zoneGeom = new THREE.ExtrudeGeometry(zoneShapes, { depth: 1, bevelEnabled: false, curveSegments: 1 });
    this.layers = this.stackLayers(R, opts);
    this.layerMeshes = this.layers.map(L => {
      const m = new THREE.Mesh(this.zoneGeom, new THREE.MeshStandardMaterial({ color: L.color, roughness: 0.55, metalness: 0.05 }));
      m.castShadow = true; m.receiveShadow = true;
      m.userData.key = this.area;
      this.world.add(m);
      this.pickables.push(m);
      return m;
    });
    if (!this.layers.length) {
      const m = new THREE.Mesh(this.zoneGeom, new THREE.MeshStandardMaterial({ color: M.plate, roughness: 0.5, transparent: true, opacity: 0.85 }));
      m.position.z = BASE_H; m.scale.z = 1.2; m.castShadow = true;
      this.world.add(m);
    }

    // arcs to neighbours
    const zc = this.proj(c);
    this.arcs = layout.borderIds.map(id => {
      const nb = id.slice(layout.pre.length);
      const p = this.centroid(nb);
      if (!p) return null;
      const a = this.proj(p);
      const dist = Math.hypot(a[0] - zc[0], a[1] - zc[1]);
      const lift = 0.8 + dist * 0.55 + this.span0 * 0.04;
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(a[0], a[1], BASE_H + 0.1),
        new THREE.Vector3((a[0] + zc[0]) / 2, (a[1] + zc[1]) / 2, BASE_H + lift),
        new THREE.Vector3(zc[0], zc[1], BASE_H + 0.1),
      );
      const color = new THREE.Color(layout.color[id] ?? OTHER_COLOR);
      const tubeMat = new THREE.MeshStandardMaterial({ color, roughness: 0.4, transparent: true, opacity: 0.6, emissive: color, emissiveIntensity: THEME.map.hemi < 1.4 ? 0.55 : 0.15 });
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 1, 8, false), tubeMat);
      this.world.add(tube);
      const dotMat = new THREE.MeshBasicMaterial({ color });
      const dotGeom = new THREE.SphereGeometry(1, 12, 10);
      const dots = Array.from({ length: 7 }, (_, j) => {
        const d = new THREE.Mesh(dotGeom, dotMat);
        d.userData.u = j / 7;
        this.world.add(d);
        return d;
      });
      const values = R.cols[id].values;
      return { id, nb, curve, tube, dots, values, color: layout.color[id] ?? OTHER_COLOR, end: a };
    }).filter(Boolean);
    this.maxFlow = Math.max(1e-9, ...this.arcs.flatMap(A => Array.from(A.values, v => (Number.isNaN(v) ? 0 : Math.abs(v)))));

    this.buildLabels(neighbourKeys);
    this.frameCamera(members, neighbourParts);
    this.lastIndex = this.defaultIndex();
    this.setIndex(this.lastIndex, true);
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
    let max = 0;
    for (let i = 0; i < R.t.length; i++) max = Math.max(max, layers.reduce((s, L) => s + L.vals[i], 0));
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

  outlines(geometry, z) {
    const out = [];
    for (const poly of polygonsOf(geometry)) {
      for (const ring of poly) {
        const pts = ring.map(p => { const [x, y] = this.proj(p); return new THREE.Vector3(x, y, z); });
        out.push(new THREE.BufferGeometry().setFromPoints(pts));
      }
    }
    return out;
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
    const span = Math.max(size.x / Math.max(this.camera.aspect, 1), size.y, 6);
    // tallest hour of the period = about a third of the view, whatever the zone's size
    this.stackH = Math.min(Math.max(span * 0.32, 1.5), 7);
    const dist = span * 2.25;
    this.controls.target.set(center.x, center.y + span * 0.06, this.stackH * 0.3);
    this.camera.position.set(center.x, center.y - dist * 0.82, dist * 0.78);
    this.controls.minDistance = dist * 0.3;
    this.controls.maxDistance = dist * 2.5;
    this.controls.update();
    const s = this.sun.shadow.camera;
    Object.assign(s, { left: -span, right: span, top: span, bottom: -span, near: 0.5, far: dist * 4 });
    s.updateProjectionMatrix();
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
    this.zoneLabel = add('', 'zone', [zc[0], zc[1], 0]);
    for (const A of this.arcs) {
      A.label = add('', 'nb', [A.end[0], A.end[1], BASE_H + 0.2]);
      A.label.el.style.setProperty('--c', A.color);
    }
    // other neighbours without flow data: just their name
    for (const nb of neighbourKeys) {
      if (this.arcs.some(A => A.nb === nb)) continue;
      const p = this.centroid(nb); if (!p) continue;
      const q = this.proj(p);
      add(`<b>${esc(nb.replace('_', '-'))}</b>`, 'nb muted', [q[0], q[1], BASE_H + 0.2]);
    }
  }

  // ---------- time ----------
  /** Show the interval that contains local time t (as used on the charts' x axis). */
  setTime(t) {
    if (!this.R || t === null || t === undefined) return;
    const T = this.R.t;
    let lo = 0; let hi = T.length - 1;
    if (t < T[0]) return;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (T[mid] <= t) lo = mid; else hi = mid - 1; }
    this.setIndex(lo);
  }

  setIndex(i, force = false) {
    if (!this.R || (!force && i === this.i)) return;
    this.i = i;
    const R = this.R;
    // stack
    let z = BASE_H; let total = 0;
    this.layers.forEach((L, k) => {
      const h = (L.vals[i] / this.stackMax) * this.stackH;
      const m = this.layerMeshes[k];
      m.visible = h > 0.001;
      m.scale.z = Math.max(h, 0.0001);
      m.position.z = z;
      z += h; total += L.vals[i];
    });
    this.zoneLabel.pos.z = Math.max(z, BASE_H + 1.2) + 0.6;
    // arcs
    for (const A of this.arcs) {
      const v = A.values[i];
      const a = Number.isNaN(v) ? 0 : Math.abs(v) / this.maxFlow;
      A.v = v;
      A.dir = v >= 0 ? 1 : -1; // + import: from neighbour into the zone
      const r = Number.isNaN(v) ? 0.02 : 0.04 + 0.32 * Math.sqrt(a);
      A.tube.scale.set(1, 1, 1);
      A.tube.geometry.dispose();
      A.tube.geometry = new THREE.TubeGeometry(A.curve, 48, r, 8, false);
      A.tube.material.opacity = Number.isNaN(v) ? 0.15 : 0.5;
      A.speed = 0.08 + 0.5 * a;
      A.dots.forEach(d => { d.visible = !Number.isNaN(v) && a > 0.01; d.scale.setScalar(r * 1.25 + 0.05); });
      const unit = R.cols[A.id]?.unit ?? '';
      A.label.el.innerHTML = `<b>${esc(A.nb.replace('_', '-'))}</b><span>${Number.isNaN(v) ? '–' : (v >= 0 ? '→ ' : '← ') + fmtNum(Math.abs(v), 0) + ' ' + esc(unit)}</span>`;
      A.label.el.classList.toggle('exp', v < 0);
    }
    // zone label: name, price, production
    const priceCol = R.cols.price ?? Object.entries(R.cols).find(([id]) => id.startsWith('price:'))?.[1];
    const price = priceCol?.values[i];
    const genUnit = this.layers.length ? (R.cols[Object.keys(R.cols).find(id => /^gen:B\d\d$/.test(id))]?.unit ?? '') : '';
    const parts = [`<b>${esc(AREA_BY_KEY[this.area]?.label ?? this.area)}</b>`];
    if (priceCol && !Number.isNaN(price)) parts.push(`<span class="price">${fmtNum(price, 0)} ${esc(priceCol.unit.replace('EUR', '€'))}</span>`);
    if (this.layers.length) {
      const top = this.layers.filter(L => L.name !== 'Net imports').sort((a, b) => b.vals[i] - a.vals[i])[0];
      if (total > 0) parts.push(`<span>${fmtNum(total, 0)} ${esc(genUnit)}${top && top.vals[i] > 0 ? ` · mostly ${esc(top.name.toLowerCase())}` : ''}</span>`);
    }
    this.zoneLabel.el.innerHTML = parts.join('');
    for (const L of this.labelItems) L.size = null;
    this.host.querySelector('.map-time').textContent = fmtLocal(R.t[i], R.res);
    this.host.querySelector('.map-legend').innerHTML = this.layers.filter(L => L.vals[i] > 0)
      .slice().reverse().map(L => `<span><i style="background:${L.color}"></i>${esc(L.name)}</span>`).join('');
  }

  togglePlay() { if (this.playing) this.stop(); else this.play(); }
  play() {
    if (!this.R) return;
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
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.controls.update();
    for (const A of this.arcs ?? []) {
      for (const d of A.dots) {
        if (!d.visible) continue;
        d.userData.u = (d.userData.u + dt * A.speed * A.dir + 1) % 1;
        d.position.copy(A.curve.getPointAt(d.userData.u));
      }
    }
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
  }

  // Labels follow their 3D anchor; the ones that would overlap are nudged apart (zone label first).
  placeLabels() {
    const w = this.canvasBox.clientWidth; const h = this.canvasBox.clientHeight;
    const v = new THREE.Vector3();
    const placed = [];
    const hits = r => placed.some(q => r.x < q.x + q.w + 4 && r.x + r.w + 4 > q.x && r.y < q.y + q.h + 3 && r.y + r.h + 3 > q.y);
    for (const L of this.labelItems ?? []) {
      v.copy(L.pos).project(this.camera);
      const off = v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1;
      L.el.style.display = off ? 'none' : '';
      if (off) continue;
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
      placed.push(r);
      L.el.style.transform = `translate(${r.x.toFixed(1)}px, ${r.y.toFixed(1)}px)`;
    }
  }

  disposeWorld() {
    this.world?.traverse(o => { o.geometry?.dispose(); if (o.material && o.material !== this._keep) o.material.dispose?.(); });
    this.world?.clear();
    this.arcs = [];
    this.layers = [];
    this.layerMeshes = [];
  }
}
