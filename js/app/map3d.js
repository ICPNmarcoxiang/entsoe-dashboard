// 3D map above the Explorer charts (three.js). It always shows the same hour as the charts:
// the zone is a column stacked by fuel (colours of the Generation mix panel), and arcs to the
// neighbours carry the cross-border flows (colours of the Cross-border panel).
import { PSR, GROUPS, OTHER_COLOR } from '../core/psr.js';
import { AREA_BY_KEY } from '../core/areas.js';
import { fmtLocal } from '../core/time.js';
import { borderLayout } from './charts.js';
import { fmtNum, esc } from './format.js';
import { THEME } from './theme.js';
import { renderHud } from './maphud.js';
import { flagImg } from './flags.js';
import { buildZoneViz } from './zoneviz.js';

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
let OrbitControls = null;
let FX = null; // post-processing (bloom)
async function loadThree() {
  if (THREE) return;
  THREE = await import('three');
  const [oc, ec, rp, ub, op] = await Promise.all([
    import('three/addons/controls/OrbitControls.js'),
    import('three/addons/postprocessing/EffectComposer.js'),
    import('three/addons/postprocessing/RenderPass.js'),
    import('three/addons/postprocessing/UnrealBloomPass.js'),
    import('three/addons/postprocessing/OutputPass.js'),
  ]);
  OrbitControls = oc.OrbitControls;
  FX = { ...ec, ...rp, ...ub, ...op };
}

// Dot-matrix land: points on a global lon/lat grid that fall inside the shapes (scanline fill).
const DOT_LAT = 0.1;
const DOT_LON = 0.15;
// "city lights": a fine grid, each point jittered and kept with a probability from clustered noise, so the land
// reads like the night side of a globe. Purely decorative (not population data); deterministic, so it never flickers.
const hash2 = (x, y) => { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); };
function vnoise(x, y) {
  const xi = Math.floor(x); const yi = Math.floor(y); const xf = x - xi; const yf = y - yi;
  const sx = xf * xf * (3 - 2 * xf); const sy = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi); const b = hash2(xi + 1, yi); const c = hash2(xi, yi + 1); const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
const lightCache = new Map();
function lightsOf(key, geometry) {
  if (lightCache.has(key)) return lightCache.get(key);
  const grid = dotsOf(key, geometry); const out = [];
  for (let k = 0; k < grid.length; k += 2) {
    const lon = grid[k]; const lat = grid[k + 1];
    const n = 0.65 * vnoise(lon * 0.9, lat * 0.9) + 0.35 * vnoise(lon * 3.1 + 17, lat * 3.1 + 5);
    const keep = Math.min(1, Math.max(0, (n - 0.42) * 2.6)) * 0.85 + 0.04;
    if (hash2(lon * 3.7, lat * 5.3) > keep) continue;
    const jx = (hash2(lon, lat * 1.7) - 0.5) * DOT_LON; const jy = (hash2(lon * 2.3, lat) - 0.5) * DOT_LAT;
    const b = Math.pow(hash2(lon * 9.1, lat * 7.7), 3.5) * (0.4 + n); // few bright cities, many faint towns
    out.push(lon + jx, lat + jy, Math.min(1, b));
  }
  lightCache.set(key, out);
  return out;
}
const dotCache = new Map();
function dotsOf(key, geometry) {
  if (dotCache.has(key)) return dotCache.get(key);
  const out = [];
  for (const poly of polygonsOf(geometry)) {
    let lo = Infinity; let hi = -Infinity;
    for (const [, y] of poly[0]) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    for (let lat = Math.ceil(lo / DOT_LAT) * DOT_LAT; lat <= hi; lat += DOT_LAT) {
      const xs = [];
      for (const ring of poly) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [x1, y1] = ring[j]; const [x2, y2] = ring[i];
          if ((y1 <= lat) !== (y2 <= lat)) xs.push(x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let lon = Math.ceil(xs[k] / DOT_LON) * DOT_LON; lon <= xs[k + 1]; lon += DOT_LON) out.push(lon, lat);
      }
    }
  }
  dotCache.set(key, out);
  return out;
}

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
// a flat, crisp disc (no glossy gradient) for the land's dot grid
function discTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const hex = n => '#' + n.toString(16).padStart(6, '0');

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
  constructor(host, { onSelectZone, onTimeChange, onIndex, onPlay } = {}) {
    this.host = host;
    this.onSelectZone = onSelectZone;
    this.onIndex = onIndex; // every time the shown hour changes (charts draw a marker there)
    this.onPlay = onPlay;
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
    this.dotTex = radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)', 64);
    this.discTex = discTexture();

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
    this.controls.addEventListener('change', () => { this.dirty = true; this.lastMove = performance.now(); });
    this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // phones and tablets: no bloom pass (battery, heat); the night look stays
    this.lite = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;

    this.world = new THREE.Group();
    scene.add(this.world);

    // glow: render → bloom → output (colour space)
    this.composer = new FX.EffectComposer(renderer);
    this.composer.addPass(new FX.RenderPass(scene, camera));
    this.bloom = new FX.UnrealBloomPass(new THREE.Vector2(512, 512), 0.65, 0.22, 0.78);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new FX.OutputPass());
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
    this.composer.setPixelRatio(Math.min(this.renderer.getPixelRatio(), 1.25)); // bloom is costly at full retina
    this.dirty = true;
    this.composer.setSize(w, h);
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
    const landMat = new THREE.MeshStandardMaterial({ color: M.land, roughness: 0.85, metalness: 0.1 });
    const nbMat = new THREE.MeshStandardMaterial({ color: M.neighbour, roughness: 0.8, metalness: 0.1 });
    const plateMat = new THREE.MeshStandardMaterial({ color: M.plate, roughness: 0.5, emissive: M.plate, emissiveIntensity: night ? 0.35 : 0.2 });
    const keyOfPart = part => [...neighbourKeys].find(n => partsOf(n).includes(part)) ?? part;
    const seg = { edge: [], nb: [], zone: [], top: [] };
    const dots = []; const dotCol = [];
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
      this.segments(f.geometry, BASE_H + 0.012, isMember ? seg.zone : isNb ? seg.nb : seg.edge);
      const d = lightsOf(key, f.geometry);
      const boost = isMember ? 1.25 : isNb ? 1 : 0.75;
      for (let k = 0; k < d.length; k += 3) {
        const [x, y] = this.proj([d[k], d[k + 1]]);
        dots.push(x, y, BASE_H + 0.015);
        dotCol.push(Math.min(1, d[k + 2] * boost), boost);
      }
    }
    const lines = (arr, color, opacity) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, blending: glow, depthWrite: false }));
      this.world.add(l);
      return l;
    };
    lines(seg.edge, M.edge, night ? 0.9 : 1);
    lines(seg.nb, M.nbEdge, 1);
    lines(seg.zone, M.zoneEdge, 1);
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.Float32BufferAttribute(dots, 3));
    dg.setAttribute('aLight', new THREE.Float32BufferAttribute(dotCol, 2)); // brightness, area weight
    const fovT = Math.tan((this.camera.fov * Math.PI) / 360);
    this.lights = new THREE.Points(dg, new THREE.ShaderMaterial({
      uniforms: {
        uSize: { value: (DOT_LAT * 0.55) / fovT }, uScale: { value: this.renderer.domElement.height / 2 },
        uHot: { value: new THREE.Color(M.cityHot) }, uDim: { value: new THREE.Color(M.cityDim) }, uNight: { value: night ? 1 : 0 },
      },
      vertexShader: `uniform float uSize; uniform float uScale; uniform float uNight; attribute vec2 aLight; varying float vB; varying float vW;
        void main() {
          vB = aLight.x; vW = aLight.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = max(1.5, uSize * (0.35 + 1.1 * vB) * mix(0.7, 1.0, uNight) * uScale / -mv.z);
        }`,
      fragmentShader: `uniform vec3 uHot; uniform vec3 uDim; uniform float uNight; varying float vB; varying float vW;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float core = smoothstep(0.5, 0.12, d);
          float halo = smoothstep(0.5, 0.0, d) * vB;
          vec3 c = mix(uDim, uHot, clamp(vB * 1.6, 0.0, 1.0));
          float a = (core * (0.35 + 0.65 * vB) + halo * 0.5 * uNight) * mix(0.55, 1.0, uNight) * min(vW, 1.0);
          if (a < 0.02) discard;
          gl_FragColor = vec4(c, a);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, blending: glow,
    }));
    this.world.add(this.lights);

    // the zone's production: a grid of blocks, one block = 1 % of the period's peak
    this.layers = this.stackLayers(R, opts);
    this.vizCtx = {
      layers: this.layers, u, zc, M, night, glow, BASE_H, stackH: this.stackH, stackMax: this.stackMax, key: this.area,
      fovT: Math.tan((this.camera.fov * Math.PI) / 360), lite: this.lite, reduceMotion: this.reduceMotion,
      scale: () => this.renderer.domElement.height / 2,
    };
    this.buildViz();
    if (!this.layers.length) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(u * 0.5, u * 0.5, 1, 24).rotateX(Math.PI / 2).translate(0, 0, 0.5), new THREE.MeshStandardMaterial({ color: M.plate, emissive: M.plate, emissiveIntensity: 0.4, transparent: true, opacity: 0.6 }));
      m.position.set(zc[0], zc[1], BASE_H); m.scale.z = 1;
      this.world.add(m);
    }
    // radar pulse around the zone
    const ringGeom = new THREE.RingGeometry(0.94, 1, 96);
    this.pulses = [0, 1, 2].map(k => {
      const r = new THREE.Mesh(ringGeom, new THREE.MeshBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: 0, blending: glow, depthWrite: false, side: THREE.DoubleSide }));
      r.position.set(zc[0], zc[1], BASE_H + 0.02);
      r.userData.k = k;
      this.world.add(r);
      return r;
    });

    // fly lines to the neighbours: a hairline trajectory with a dot of light travelling in the flow direction
    const white = new THREE.Color(0xffffff);
    const ballGeom = new THREE.SphereGeometry(1, 12, 10);
    const discGeom = new THREE.CircleGeometry(1, 40);
    const cubeGeom = new THREE.BoxGeometry(1, 1, 1);
    const postGeom = new THREE.CylinderGeometry(1, 1, 1, 8).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    this.arcs = layout.borderIds.map(id => {
      const nb = id.slice(layout.pre.length);
      const p = this.centroid(nb);
      if (!p) return null;
      const a = this.proj(p);
      const dist0 = Math.hypot(a[0] - zc[0], a[1] - zc[1]) || 1;
      const back = Math.min(dist0 * 0.3, u * 5); // land beside the bars, on the neighbour's side
      const e = [zc[0] + ((a[0] - zc[0]) / dist0) * back, zc[1] + ((a[1] - zc[1]) / dist0) * back];
      const dist = dist0 - back;
      const lift = 0.8 + dist * 0.55 + this.span0 * 0.04;
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(a[0], a[1], BASE_H + 0.1),
        new THREE.Vector3((a[0] + e[0]) / 2, (a[1] + e[1]) / 2, BASE_H + lift),
        new THREE.Vector3(e[0], e[1], BASE_H + 0.1),
      );
      const hexColor = layout.color[id] ?? OTHER_COLOR;
      const color = new THREE.Color(hexColor);
      // the trajectory: a hairline arc; a bright dot travels along it with a short fading trail on the line
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 160, u * (night ? 0.034 : 0.028), 6, false), new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: color }, uAlpha: { value: 0.8 }, uHead: { value: 0 }, uDir: { value: 1 }, uTrail: { value: 0.2 }, uNight: { value: night ? 1 : 0 },
        },
        vertexShader: `varying vec2 vUv;
          void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `uniform vec3 uColor; uniform float uAlpha; uniform float uHead; uniform float uDir; uniform float uTrail; uniform float uNight;
          varying vec2 vUv;
          void main() {
            float ends = smoothstep(0.0, 0.05, vUv.x) * smoothstep(1.0, 0.95, vUv.x);
            float d = (uHead - vUv.x) * uDir;                         // distance behind the dot
            float trail = (d >= 0.0 && d < uTrail) ? pow(1.0 - d / uTrail, 2.0) : 0.0;
            vec3 base = mix(uColor, vec3(1.0), 0.35 * uNight);
            vec3 c = base * mix(0.85, 1.0, uNight) + mix(uColor, vec3(1.0), mix(0.1, 0.55, uNight)) * trail * mix(0.4, 1.0, uNight);
            float a = (mix(0.5, 0.6, uNight) + trail * mix(0.5, 0.4, uNight)) * ends * uAlpha;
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
        const glowSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.dotTex, color: color.clone().lerp(white, 0.25), transparent: true, opacity: 0.9, blending: glow, depthWrite: false }));
        glowSprite.scale.setScalar(9);
        dot.add(glowSprite);
      }
      this.world.add(dot);
      // marker on the neighbour: a disc and a pulsing halo
      const marker = new THREE.Group();
      marker.position.set(a[0], a[1], BASE_H + 0.03);
      const bright = night ? color.clone().lerp(white, 0.35) : color;
      const post = new THREE.Mesh(postGeom, new THREE.MeshBasicMaterial({ color: bright, transparent: true, opacity: 0.55, blending: glow, depthWrite: false }));
      const disc = new THREE.Mesh(cubeGeom, new THREE.MeshBasicMaterial({ color: bright, transparent: true, opacity: 0.95, blending: glow }));
      const pad = new THREE.Mesh(discGeom, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, blending: glow, depthWrite: false }));
      const halo = new THREE.Mesh(ringGeom, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, blending: glow, depthWrite: false, side: THREE.DoubleSide }));
      post.scale.set(u * 0.07, u * 0.07, u * 1.6);
      disc.position.z = u * 1.6;
      pad.scale.setScalar(u * 0.7); halo.scale.setScalar(u * 1.4);
      marker.add(pad, post, disc, halo);
      marker.userData = { disc, halo, phase: Math.random() };
      this.world.add(marker);
      const values = R.cols[id].values;
      return { id, nb, curve, tube, dot, u: Math.random(), marker, values, color: hexColor, end: a };
    }).filter(Boolean);
    this.maxFlow = Math.max(1e-9, ...this.arcs.flatMap(A => Array.from(A.values, v => (Number.isNaN(v) ? 0 : Math.abs(v)))));

    // floating dust (night only)
    this.dust = null;
    if (M.dust) {
      const n = 420; const pos = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) {
        pos[k * 3] = this.viewCenter.x + (Math.random() - 0.5) * this.span * 2.6;
        pos[k * 3 + 1] = this.viewCenter.y + (Math.random() - 0.5) * this.span * 2;
        pos[k * 3 + 2] = Math.random() * this.stackH * 1.6;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.dust = new THREE.Points(g, new THREE.PointsMaterial({ color: M.dust, size: (u * 0.18) / fovT, map: this.dotTex, transparent: true, opacity: 0.55, blending: glow, depthWrite: false }));
      this.world.add(this.dust);
    }

    this.buildLabels(neighbourKeys);
    this.lastIndex = this.defaultIndex();
    this.setIndex(this.lastIndex, true);
  }

  // build the zone visual; called by update()
  buildViz() {
    const c = this.vizCtx;
    if (!c) return;
    this.viz?.dispose();
    if (this.vizGroup) { this.vizGroup.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); this.vizGroup.removeFromParent(); }
    this.pickables = (this.pickables ?? []).filter(o => !o.userData.viz);
    this.vizGroup = new THREE.Group();
    this.world.add(this.vizGroup);
    if (!c.layers.length) { this.viz = null; this.dial = null; return; }
    const { M, night, glow, zc } = c;
    this.viz = buildZoneViz(THREE, c);
    this.world.add(this.viz.group);
    for (const o of this.viz.pickables) { o.userData.viz = true; this.pickables.push(o); }
    const R0 = this.viz.baseR;
    const circle = (rad, n = 96) => {
      const pts = [];
      for (let k = 0; k < n; k++) { const a = (k / n) * Math.PI * 2; pts.push(Math.cos(a) * rad, Math.sin(a) * rad, 0); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); return g;
    };
      // base: a slowly turning dial with ticks
      const ticks = [];
      for (let k = 0; k < 120; k++) {
        const a = (k / 120) * Math.PI * 2; const long = k % 10 === 0;
        const r0 = R0 * 1.08; const r1 = R0 * (long ? 1.24 : 1.15);
        ticks.push(Math.cos(a) * r0, Math.sin(a) * r0, 0, Math.cos(a) * r1, Math.sin(a) * r1, 0);
      }
      const tg = new THREE.BufferGeometry(); tg.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
      this.dial = new THREE.Group();
      this.dial.add(new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.7 : 0.55, blending: glow, depthWrite: false })));
      this.dial.add(new THREE.LineLoop(circle(R0 * 1.3, 128), new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.45 : 0.4, blending: glow, depthWrite: false })));
      this.dial.add(new THREE.Mesh(new THREE.CircleGeometry(R0 * 1.05, 64), new THREE.MeshBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.1 : 0.08, blending: glow, depthWrite: false })));
      this.dial.position.set(zc[0], zc[1], BASE_H + 0.014);
      this.vizGroup.add(this.dial);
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
    const span = Math.max(size.x / Math.max(this.camera.aspect, 1), size.y, 6);
    // tallest hour of the period = about a third of the view, whatever the zone's size
    this.stackH = Math.min(Math.max(span * 0.42, 2), 9);
    const dist = span * 1.8;
    this.span = span;
    this.u = span / 40;
    this.viewCenter = center;
    this.controls.target.set(center.x, center.y - span * (this.host.querySelector('.map-hud') && this.canvasBox.clientHeight > 500 ? 0.3 : -0.06), this.stackH * 0.3);
    this.camera.position.set(center.x, center.y - dist * 0.88, dist * 0.7);
    this.scene.fog = new THREE.Fog(THEME.map.haze ?? THEME.map.bg, dist * 1.0, dist * 2.3); // far land fades into an atmospheric haze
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
    const name = k => `${flagImg(k)}${esc(k.replace('_', '-'))}`;
    this.zoneLabel = add(`<b class="zn">${flagImg(this.area)}${esc(AREA_BY_KEY[this.area]?.label ?? this.area)}</b><span class="price"></span><span class="sub"></span>`, 'zone', [zc[0], zc[1], 0]);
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

  setIndex(i, force = false) {
    if (!this.R || (!force && i === this.i)) return;
    this.i = i;
    this.dirty = true;
    const R = this.R;
    this.viz?.set(i);
    this.zoneLabel.pos.z = this.viz?.labelZ ?? BASE_H + 0.8; // fixed per look: steady while the hour changes

    // arcs
    for (const A of this.arcs) {
      const v = A.values[i];
      const a = Number.isNaN(v) ? 0 : Math.abs(v) / this.maxFlow;
      A.v = v;
      A.dir = v >= 0 ? 1 : -1; // + import: from neighbour into the zone
      A.tube.material.uniforms.uAlpha.value = Number.isNaN(v) ? 0.3 : 0.6 + 0.4 * Math.sqrt(a);
      A.tube.material.uniforms.uDir.value = A.dir;
      A.speed = 0.07 + 0.4 * a;
      A.live = !Number.isNaN(v) && a > 0.01;
      A.dotSize = this.u * (0.07 + 0.07 * Math.sqrt(a));
      A.dot.visible = A.live;
      A.marker.visible = !Number.isNaN(v);
      A.marker.userData.disc.scale.setScalar(this.u * (0.35 + 0.45 * Math.sqrt(a)));
      const unit = R.cols[A.id]?.unit ?? '';
      A.label.v.textContent = Number.isNaN(v) ? '–' : (v >= 0 ? '→ ' : '← ') + fmtNum(Math.abs(v), 0) + ' ' + unit;
      A.label.el.classList.toggle('exp', v < 0);
    }
    // zone label: name, price, production
    const priceCol = R.cols.price ?? Object.entries(R.cols).find(([id]) => id.startsWith('price:'))?.[1];
    const price = priceCol?.values[i];
    const genUnit = this.layers.length ? (R.cols[Object.keys(R.cols).find(id => /^gen:B\d\d$/.test(id))]?.unit ?? '') : '';
    const zl = this.zoneLabel.el;
    zl.querySelector('.price').textContent = priceCol && !Number.isNaN(price) ? `${fmtNum(price, 0)} ${priceCol.unit.replace('EUR', '€')}` : '';
    let sub = '';
    if (this.layers.length) {
      const top = this.layers.filter(L => L.name !== 'Net imports').sort((a, b) => b.vals[i] - a.vals[i])[0];
      const prod = this.layers.filter(L => L.name !== 'Net imports').reduce((s, L) => s + L.vals[i], 0);
      if (prod > 0) sub = `${fmtNum(prod, 0)} ${genUnit} produced${top && top.vals[i] > 0 ? ` · mostly ${top.name.toLowerCase()}` : ''}`;
    }
    zl.querySelector('.sub').textContent = sub;
    for (const L of this.labelItems) L.size = null;
    this.host.querySelector('.map-time').textContent = fmtLocal(R.t[i], R.res);
    this.onIndex?.(R.t[i]);
    const netCol = R.cols[this.opts.sched ? 'netsched:total' : 'netflow:total'];
    renderHud(this.host.querySelector('.map-hud'), {
      layers: this.layers.map(L => ({ name: L.name, color: L.color, v: L.vals[i] })),
      unit: genUnit || R.cols.load?.unit || '',
      load: R.cols.load?.values[i] ?? NaN, loadUnit: R.cols.load?.unit,
      price: priceCol ? price : NaN, priceUnit: priceCol?.unit.replace('EUR', '€') ?? '',
      net: netCol ? netCol.values[i] : NaN,
      flows: this.arcs.map(A => ({ nb: A.nb, color: A.color, v: A.v, unit: R.cols[A.id]?.unit ?? '' })),
    });
    const items = this.layers.filter(L => L.vals[i] > 0).slice().reverse();
    this.host.querySelector('.map-legend').innerHTML = items.length
      ? (this.viz ? `<span class="cap">${esc(this.viz.caption)}</span>` : '') + items.map(L => `<span><i style="background:${L.color}"></i>${esc(L.name)}</span>`).join('')
      : '';
  }

  togglePlay() { if (this.playing) this.stop(); else this.play(); }
  play() {
    if (!this.R) return;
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
    this.controls.update();
    // ambient animation at ~30 fps; full rate while the camera moves; nothing when motion is reduced
    const now = performance.now();
    const interacting = now - (this.lastMove || 0) < 600;
    if (this.reduceMotion ? !this.dirty : (!interacting && !this.dirty && now - (this.lastRender || 0) < 32)) return;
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
      A.tube.material.uniforms.uTrail.value = A.live ? 0.26 : 0;
      const m = A.marker.userData;
      const ph = (t * 0.6 + m.phase) % 1;
      m.halo.scale.setScalar(this.u * (0.8 + 1.8 * ph));
      m.halo.material.opacity = 0.7 * (1 - ph);
    }
    this.viz?.tick(t, dt);
    if (this.lights) this.lights.material.uniforms.uScale.value = this.renderer.domElement.height / 2;
    if (this.dial && !this.reduceMotion) this.dial.rotation.z += dt * 0.12;
    for (const r of this.pulses ?? []) {
      const ph = (t * 0.28 + r.userData.k / 3) % 1;
      r.scale.setScalar(this.u * (2 + 9 * ph));
      r.material.opacity = 0.75 * (1 - ph) ** 1.6;
    }
    if (this.dust && !this.reduceMotion) {
      const a = this.dust.geometry.attributes.position;
      const top = this.stackH * 1.6;
      for (let k = 0; k < a.count; k++) { const z = a.getZ(k) + dt * 0.12; a.setZ(k, z > top ? 0 : z); }
      a.needsUpdate = true;
    }
    if (THEME.map.bloom > 0 && !this.lite) {
      this.bloom.strength = THEME.map.bloom;
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.placeLabels();
  }

  // Labels follow their 3D anchor; the ones that would overlap are nudged apart (zone label first).
  placeLabels() {
    const w = this.canvasBox.clientWidth; const h = this.canvasBox.clientHeight;
    const v = new THREE.Vector3();
    const placed = [];
    // the glass panels over the map are obstacles too
    const hud = this.host.querySelector('.map-hud');
    if (hud && getComputedStyle(hud).position === 'absolute') {
      const sr = this.canvasBox.getBoundingClientRect();
      for (const c of hud.children) { const r = c.getBoundingClientRect(); placed.push({ x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height }); }
    }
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
      r.x = Math.min(Math.max(r.x, 4), w - r.w - 4); // stay inside the frame
      r.y = Math.min(Math.max(r.y, 4), h - r.h - 4);
      placed.push(r);
      L.el.style.transform = `translate(${r.x.toFixed(1)}px, ${r.y.toFixed(1)}px)`;
    }
  }

  disposeWorld() {
    this.world?.traverse(o => { o.geometry?.dispose(); if (o.material && o.material !== this._keep) o.material.dispose?.(); });
    this.world?.clear();
    this.arcs = [];
    this.pulses = [];
    this.dust = null;
    this.lights = null;
    this.dial = null;
    this.viz = null;
    this.vizGroup = null;
    this.layers = [];
  }
}
