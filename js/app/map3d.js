// 3D map above the Explorer charts (three.js). It shows the selected period's totals, or (hour view) the same hour as the charts:
// the zone is a column stacked by fuel (colours of the Generation mix panel), and arcs to the
// neighbours carry the cross-border flows (colours of the Cross-border panel).
import { PSR, GROUPS, OTHER_COLOR } from '../core/psr.js';
import { AREA_BY_KEY } from '../core/areas.js';
import { fmtLocal, fmtRange } from '../core/time.js';
import { borderLayout } from './charts.js';
import { fmtNum, esc } from './format.js';
import { THEME } from './theme.js';
import { renderHud, readable } from './maphud.js';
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
let FX = null; // post-processing (bloom)
async function loadThree() {
  if (THREE) return;
  THREE = await import('three');
  const [ec, rp, ub, op] = await Promise.all([
    import('three/addons/postprocessing/EffectComposer.js'),
    import('three/addons/postprocessing/RenderPass.js'),
    import('three/addons/postprocessing/UnrealBloomPass.js'),
    import('three/addons/postprocessing/OutputPass.js'),
  ]);
  FX = { ...ec, ...rp, ...ub, ...op };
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
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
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
    const mb = this.host.querySelector('.map-mode');
    if (mb) mb.onclick = e => { const b = e.target.closest('button[data-mode]'); if (b) this.setMode(b.dataset.mode); };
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

  resize() {
    if (!this.renderer) return;
    const w = this.canvasBox.clientWidth; const h = this.canvasBox.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(Math.min(this.renderer.getPixelRatio(), 1.25)); // bloom is costly at full retina
    this.dirty = true;
    this.composer.setSize(w, h);
    this.aspect = w / h;
    if (this.view) this.frameView();
  }

  // fit the orthographic frustum to the zone and its neighbours, leaving room for the glass panels at the bottom
  frameView() {
    const { center, size } = this.view;
    const h = this.canvasBox.clientHeight || 1;
    const hud = this.host.querySelector('.map-hud');
    const hudH = hud && getComputedStyle(hud).position === 'absolute' ? hud.getBoundingClientRect().height + 16 : 0;
    const free = Math.max(0.35, 1 - hudH / h); // share of the height not covered by the panels
    const halfH = Math.max((size.y / 2) / free, (size.x / 2) / this.aspect, 3) * 1.12;
    const halfW = halfH * this.aspect;
    const cy = center.y - halfH * (1 - free); // the zone sits in the middle of the free area
    Object.assign(this.camera, { left: -halfW, right: halfW, top: halfH, bottom: -halfH });
    this.camera.position.set(center.x, cy, 100);
    this.camera.lookAt(center.x, cy, 0);
    this.camera.updateProjectionMatrix();
    this.dirty = true;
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
    if (!geoBox) {
      geoBox = [Infinity, Infinity, -Infinity, -Infinity];
      for (const f of this.features.values()) for (const poly of polygonsOf(f.geometry)) for (const [x, y] of poly[0]) {
        geoBox[0] = Math.min(geoBox[0], x); geoBox[1] = Math.min(geoBox[1], y); geoBox[2] = Math.max(geoBox[2], x); geoBox[3] = Math.max(geoBox[3], y);
      }
    }
    const b0 = this.proj([geoBox[0], geoBox[1]]); const b1 = this.proj([geoBox[2], geoBox[3]]);
    edgeFade.uBox.value = new THREE.Vector4(b0[0], b0[1], b1[0], b1[1]);
    const landMat = fadeAtEdges(new THREE.MeshStandardMaterial({ color: M.land, roughness: 0.85, metalness: 0.1 }));
    const nbMat = fadeAtEdges(new THREE.MeshStandardMaterial({ color: M.neighbour, roughness: 0.8, metalness: 0.1 }));
    const plateMat = new THREE.MeshStandardMaterial({ color: M.plate, roughness: 0.5, emissive: M.plate, emissiveIntensity: night ? 0.35 : 0.2 });
    const keyOfPart = part => [...neighbourKeys].find(n => partsOf(n).includes(part)) ?? part;
    const seg = { edge: [], nb: [], zone: [], top: [] };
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
      // 2D: the arc bends sideways in the map plane (always to the same side of its direction)
      const bend = dist * 0.22;
      const nx = -(e[1] - a[1]) / (dist || 1); const ny = (e[0] - a[0]) / (dist || 1);
      const zz = BASE_H + 0.3; // above the land and the block grid
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(a[0], a[1], zz),
        new THREE.Vector3((a[0] + e[0]) / 2 + nx * bend, (a[1] + e[1]) / 2 + ny * bend, zz),
        new THREE.Vector3(e[0], e[1], zz),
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
      post.scale.set(u * 0.07, u * 0.07, u * 0.1); post.visible = false; // seen from above a post is just a dot
      disc.position.z = u * 0.1;
      pad.scale.setScalar(u * 0.7); halo.scale.setScalar(u * 1.4);
      marker.add(pad, post, disc, halo);
      marker.userData = { disc, halo, phase: Math.random() };
      this.world.add(marker);
      const values = R.cols[id].values;
      return { id, nb, curve, tube, dot, u: Math.random(), marker, values, color: hexColor, end: a };
    }).filter(Boolean);
    this.maxFlow = Math.max(1e-9, ...this.arcs.flatMap(A => Array.from(A.values, v => (Number.isNaN(v) ? 0 : Math.abs(v)))));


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
    const span = Math.max(size.x / Math.max(this.aspect, 1), size.y, 6);
    // tallest hour of the period = about a third of the view, whatever the zone's size
    this.stackH = Math.min(Math.max(span * 0.42, 2), 9);
    this.span = span;
    this.u = span / 40;
    this.viewCenter = center;
    this.view = { center, size };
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
    if (this.vizCtx) this.zoneLabel.pos.set(this.vizCtx.zc[0], this.vizCtx.zc[1] + (this.viz?.labelDY ?? this.u * 2), BASE_H);

    // arcs
    const flowVals = this.arcs.map(A => at(A.values, R.cols[A.id]?.unit));
    const maxNow = P ? Math.max(1e-9, ...flowVals.map(v => (Number.isNaN(v) ? 0 : Math.abs(v)))) : this.maxFlow;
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
      A.marker.userData.disc.scale.setScalar(this.u * (0.35 + 0.45 * Math.sqrt(a)));
      const unit = R.cols[A.id]?.unit ?? '';
      A.label.v.innerHTML = Number.isNaN(v) ? '–' : (v >= 0 ? '→ <em>net import </em>' : '← <em>net export </em>') + esc(txt(Math.abs(v), unit));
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
      flows: this.arcs.map(A => ({ nb: A.nb, color: A.color, v: A.v, unit: R.cols[A.id]?.unit ?? '' })),
    });
    const items = this.layers.filter((L, k) => lv[k] > 0).slice().reverse();
    const caption = !this.viz ? '' : !P ? this.viz.caption
      : isEnergy(genUnit) ? 'Period mix · 1 block = 1 % of production' : "Period average · 1 block = 1 % of the peak";
    this.host.querySelector('.map-legend').innerHTML = items.length
      ? (caption ? `<span class="cap">${esc(caption)}</span>` : '') + items.map(L => `<span><i style="background:${L.color}"></i>${esc(L.name)}</span>`).join('')
      : '';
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
    if (this.reduceMotion ? !this.dirty : (!this.dirty && now - (this.lastRender || 0) < 32)) return;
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
    if (this.dial && !this.reduceMotion) this.dial.rotation.z += dt * 0.12;
    for (const r of this.pulses ?? []) {
      const ph = (t * 0.28 + r.userData.k / 3) % 1;
      r.scale.setScalar(this.u * (2 + 9 * ph));
      r.material.opacity = 0.75 * (1 - ph) ** 1.6;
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
    this.dial = null;
    this.viz = null;
    this.vizGroup = null;
    this.layers = [];
  }
}
