// The zone's production on the 3D map, in four interchangeable looks. Each builder takes the same context
// and returns { group, pickables, baseR, labelZ, caption, set(i) -> top z, tick(t, dt), dispose() }.
//   tower  – one holographic cylinder stacked by source (the Generation mix chart in 3D)
//   ring   – a donut on the ground: slice = share of production, height = total
//   grid   – 10 × 10 blocks: one block = 1 % of the period's peak, coloured by source
//   swarm  – a column of particles, sliced by height like the tower

export const VIZ_MODES = [
  { id: 'grid', label: 'Grid', hint: 'Block grid: one block = 1 % of the period peak' },
  { id: 'tower', label: 'Tower', hint: 'Holographic tower: one layer per source, height = production' },
  { id: 'ring', label: 'Ring', hint: 'Energy ring: slice = share of production, height = total' },
  { id: 'swarm', label: 'Swarm', hint: 'Particle column: height = production' },
];

export function buildZoneViz(THREE, mode, ctx) {
  const B = { tower, ring, grid, swarm }[mode] ?? grid;
  return B(THREE, ctx);
}

const circleGeom = (THREE, rad, n = 96) => {
  const pts = [];
  for (let k = 0; k < n; k++) { const a = (k / n) * Math.PI * 2; pts.push(Math.cos(a) * rad, Math.sin(a) * rad, 0); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); return g;
};

const totalAt = (layers, i) => layers.reduce((s, L) => s + L.vals[i], 0);

function disposeGroup(group) {
  group.traverse(o => {
    o.geometry?.dispose();
    for (const m of [].concat(o.material ?? [])) m.dispose();
  });
  group.removeFromParent();
}

// ---------------------------------------------------------------- tower
function tower(THREE, c) {
  const { layers, u, zc, M, night, glow, BASE_H, stackH } = c;
  const group = new THREE.Group();
  const white = new THREE.Color(0xffffff);
  const r = u * 2.4; const cageR = r * 1.3;
  const segGeom = new THREE.CylinderGeometry(1, 1, 1, 64, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const ringGeom = circleGeom(THREE, r * 1.01);
  // holographic slices: thin glowing rings with gaps, bright on the silhouette, a scan band running up.
  // Slice count is fixed over the full cage, so the rings line up across sources.
  const bands = 46 / stackH;
  const holo = (color, rim) => new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color }, uRim: { value: rim }, uTime: { value: 0 }, uNight: { value: night ? 1 : 0 }, uBands: { value: bands } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
        vec4 mv = viewMatrix * w; vV = normalize(-mv.xyz);
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform vec3 uColor; uniform vec3 uRim; uniform float uTime; uniform float uNight; uniform float uBands;
      varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main() {
        float b = fract(vW.z * uBands);
        if (b > 0.74) discard;
        float edge = 1.0 - smoothstep(0.0, 0.16, b) + smoothstep(0.56, 0.74, b);
        float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);
        float scan = smoothstep(0.9, 1.0, fract(vW.z * 0.35 - uTime * 0.25));
        float n = uNight;
        vec3 c = uColor * mix(1.0, 0.85, n) + uRim * (fres * mix(0.35, 0.55, n) + edge * mix(0.12, 0.3, n) + scan * mix(0.25, 0.55, n));
        float a = mix(0.92, 0.62, n) + fres * 0.3 + edge * 0.2 + scan * 0.25;
        if (!gl_FrontFacing) { c *= 0.55; a *= 0.6; }
        gl_FragColor = vec4(c, min(a, 1.0));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  const segs = layers.map(L => {
    const base = new THREE.Color(L.color);
    const seg = new THREE.Mesh(segGeom, holo(base, base.clone().lerp(white, night ? 0.3 : 0.45)));
    seg.position.set(zc[0], zc[1], BASE_H);
    seg.scale.set(r, r, 0.0001);
    seg.renderOrder = 3;
    seg.userData.key = c.key;
    const cap = new THREE.LineLoop(ringGeom, new THREE.LineBasicMaterial({ color: base.clone().lerp(white, night ? 0.55 : 0.1), transparent: true, opacity: 0.95, blending: glow, depthWrite: false }));
    cap.position.set(zc[0], zc[1], BASE_H);
    seg.userData.cap = cap;
    group.add(seg, cap);
    return seg;
  });
  const lid = new THREE.Mesh(new THREE.CircleGeometry(r, 64), new THREE.MeshBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.22 : 0.15, blending: glow, depthWrite: false }));
  lid.position.set(zc[0], zc[1], BASE_H);
  const core = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 16, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5),
    new THREE.MeshBasicMaterial({ color: night ? 0xcfe9ff : M.zoneEdge, transparent: true, opacity: night ? 0.55 : 0.35, blending: glow, depthWrite: false }));
  core.position.set(zc[0], zc[1], BASE_H);
  core.scale.set(r * 0.09, r * 0.09, 0.0001);
  group.add(lid, core);
  // cage: vertical grid lines + rings at 25/50/75/100 % of the period's peak
  const cage = [];
  for (let k = 0; k < 24; k++) { const a = (k / 24) * Math.PI * 2; const x = Math.cos(a) * cageR; const y = Math.sin(a) * cageR; cage.push(x, y, 0, x, y, stackH); }
  const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(cage, 3));
  const cageLines = new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.14 : 0.2, blending: glow, depthWrite: false }));
  cageLines.position.set(zc[0], zc[1], BASE_H);
  group.add(cageLines);
  for (const f of [0.25, 0.5, 0.75, 1]) {
    const lv = new THREE.LineLoop(circleGeom(THREE, cageR), new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: f === 1 ? (night ? 0.75 : 0.6) : 0.28, blending: glow, depthWrite: false }));
    lv.position.set(zc[0], zc[1], BASE_H + stackH * f);
    group.add(lv);
  }
  return {
    group, pickables: segs, baseR: cageR, labelZ: BASE_H + stackH + 0.35,
    caption: 'Height = production · top ring = period peak',
    set(i) {
      let z = BASE_H;
      layers.forEach((L, k) => {
        const h = (L.vals[i] / c.stackMax) * stackH;
        const m = segs[k];
        m.visible = h > 0.001;
        m.scale.z = Math.max(h, 0.0001);
        m.position.z = z;
        z += h;
        m.userData.cap.visible = m.visible;
        m.userData.cap.position.z = z;
      });
      lid.position.z = z + 0.003; lid.visible = z > BASE_H + 0.01;
      core.scale.z = Math.max(z - BASE_H + stackH * 0.04, 0.0001);
      return z;
    },
    tick(t) { for (const m of segs) m.material.uniforms.uTime.value = t; },
    dispose() { disposeGroup(group); },
  };
}

// ---------------------------------------------------------------- ring
function ring(THREE, c) {
  const { layers, u, zc, M, night, glow, BASE_H, stackH } = c;
  const group = new THREE.Group();
  const white = new THREE.Color(0xffffff);
  const Ri = u * 2.2; const Ro = u * 3.9; const Hmax = stackH * 0.38; const gap = 0.035;
  group.position.set(zc[0], zc[1], BASE_H);
  const wedges = layers.map(L => {
    const color = new THREE.Color(L.color);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({
      color, emissive: color, emissiveIntensity: night ? 0.5 : 0.18, roughness: 0.45, metalness: 0.15,
      transparent: true, opacity: night ? 0.9 : 0.96,
    }));
    mesh.userData.key = c.key;
    const edges = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: color.clone().lerp(white, night ? 0.6 : 0.15), transparent: true, opacity: 0.9, blending: glow, depthWrite: false }));
    mesh.add(edges);
    group.add(mesh);
    return { mesh, edges, key: '' };
  });
  // the period's peak as a faint ghost ring + inner and outer guides on the ground
  for (const [rad, z, op] of [[Ri, Hmax, 0.35], [Ro, Hmax, 0.35], [Ri * 0.96, 0.01, 0.6], [Ro * 1.04, 0.01, 0.6]]) {
    const l = new THREE.LineLoop(circleGeom(THREE, rad, 128), new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? op : op * 0.8, blending: glow, depthWrite: false }));
    l.position.z = z;
    group.add(l);
  }
  const wedgeGeom = (a0, a1) => {
    const sh = new THREE.Shape();
    sh.absarc(0, 0, Ro, a0, a1, false);
    sh.absarc(0, 0, Ri, a1, a0, true);
    sh.closePath();
    return new THREE.ExtrudeGeometry(sh, { depth: 1, bevelEnabled: false, curveSegments: Math.max(3, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 120)) });
  };
  let lastH = 0;
  return {
    group, pickables: wedges.map(w => w.mesh), baseR: Ro * 1.02, labelZ: BASE_H + Hmax + stackH * 0.35,
    caption: 'Slice = share of production · height = total',
    set(i) {
      const tot = totalAt(layers, i);
      const h = Math.max((tot / c.stackMax) * Hmax, 0.02);
      lastH = h;
      let acc = 0;
      layers.forEach((L, k) => {
        const w = wedges[k];
        const share = tot > 0 ? L.vals[i] / tot : 0;
        const s0 = acc; acc += share;
        w.mesh.visible = share > 0.004;
        if (!w.mesh.visible) return;
        // clockwise from north, like a pie chart; a small gap between slices
        const a1 = Math.PI / 2 - s0 * Math.PI * 2 - (share > 0.03 ? gap / 2 : 0);
        const a0 = Math.PI / 2 - acc * Math.PI * 2 + (share > 0.03 ? gap / 2 : 0);
        const key = `${a0.toFixed(3)}:${a1.toFixed(3)}`;
        if (key !== w.key) {
          w.key = key;
          w.mesh.geometry.dispose(); w.edges.geometry.dispose();
          w.mesh.geometry = wedgeGeom(a0, a1);
          w.edges.geometry = new THREE.EdgesGeometry(w.mesh.geometry, 25);
        }
        w.mesh.scale.z = h;
      });
      return BASE_H + h;
    },
    tick() {},
    dispose() { disposeGroup(group); },
    get height() { return lastH; },
  };
}

// ---------------------------------------------------------------- grid
function grid(THREE, c) {
  const { layers, u, zc, M, night, glow, BASE_H } = c;
  const group = new THREE.Group();
  const n = 10; const N = n * n; const s = u * 0.8; const g = s * 0.8;
  const hOn = u * 1.6; const hOff = u * 0.08; const capH = u * 0.03;
  const white = new THREE.Color(0xffffff);
  const geom = new THREE.BoxGeometry(g, g, 1).translate(0, 0, 0.5);
  // blocks drawn by a shader: LED segments up the sides, glowing edges, darker at the foot, a light running up
  const blockMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uHalf: { value: g / 2 }, uSeg: { value: hOn / 7 }, uNight: { value: night ? 1 : 0 } },
    vertexShader: `varying vec3 vC; varying vec3 vL; varying vec3 vN; varying float vH;
      void main() {
        vL = position; vN = normal;
        vH = instanceMatrix[2][2];
        #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
        #else
          vC = vec3(0.5);
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `uniform float uTime; uniform float uHalf; uniform float uSeg; uniform float uNight;
      varying vec3 vC; varying vec3 vL; varying vec3 vN; varying float vH;
      void main() {
        float n = uNight;
        float h = vL.z * vH;                                   // height in world units
        bool top = vN.z > 0.5; bool side = abs(vN.z) < 0.5;
        float across = abs(vN.x) > 0.5 ? abs(vL.y) : abs(vL.x);
        float edge = top ? smoothstep(0.72, 1.0, max(abs(vL.x), abs(vL.y)) / uHalf)
                         : smoothstep(0.78, 1.0, across / uHalf);
        float shade = top ? 1.0 : (abs(vN.x) > 0.5 ? 0.62 : 0.8);
        vec3 c = vC * shade * mix(1.0, 0.7, n);
        if (side) {
          float seg = fract(h / uSeg);
          float gap = smoothstep(0.8, 0.86, seg) * (1.0 - smoothstep(0.96, 1.0, seg));
          c *= mix(0.45, 1.0, clamp(vL.z * 1.2, 0.0, 1.0));    // darker at the foot
          c *= 1.0 - gap * 0.6;                                // LED segments
          float run = smoothstep(0.86, 1.0, fract(h * 0.6 - uTime * 0.35));
          c += vC * run * mix(0.25, 0.3, n);                  // light running up
          float lip = smoothstep(0.9, 1.0, vL.z);              // bright rim under the top
          c += mix(vC, vec3(1.0), 0.3) * lip * mix(0.25, 0.3, n);
        }
        c += mix(vC, vec3(1.0), mix(0.45, 0.25, n)) * edge * mix(0.35, 0.45, n); // glowing edges
        if (top) c = mix(c, mix(vC, vec3(1.0), 0.2) * mix(1.0, 0.75, n), 0.25);
        gl_FragColor = vec4(c, mix(1.0, 0.94, n));
        #include <colorspace_fragment>
      }`,
    transparent: true,
  });
  const mesh = new THREE.InstancedMesh(geom, blockMat, N);
  mesh.userData.key = c.key;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // a glowing plate on top of each lit block (LED look)
  const caps = new THREE.InstancedMesh(new THREE.BoxGeometry(g * 0.7, g * 0.7, 1).translate(0, 0, 0.5),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: night ? 0.55 : 0.9, blending: glow, depthWrite: false }), N);
  caps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  caps.renderOrder = 4;
  group.add(mesh, caps);
  const off = new THREE.Color(night ? 0x1d3290 : 0xc9d3f0);
  const colors = layers.map(L => new THREE.Color(L.color).lerp(white, night ? 0.1 : 0));
  const capColors = layers.map(L => new THREE.Color(L.color).lerp(white, night ? 0.3 : 0.35));
  const m4 = new THREE.Matrix4(); const q = new THREE.Quaternion(); const p = new THREE.Vector3(); const sc = new THREE.Vector3();
  const cellPos = k => [zc[0] + ((k % n) - (n - 1) / 2) * s, zc[1] + ((n - 1) / 2 - Math.floor(k / n)) * s]; // fill from the back row
  const half = (n / 2) * s;
  // floor: a plate with the cell grid, corner brackets, and a light bar sweeping across it
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(half * 2 + s * 0.4, half * 2 + s * 0.4),
    new THREE.MeshBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.07 : 0.08, blending: glow, depthWrite: false }));
  floor.position.set(zc[0], zc[1], BASE_H + 0.006);
  const gl = [];
  for (let k = 0; k <= n; k++) {
    const o = -half + k * s;
    gl.push(zc[0] + o, zc[1] - half, 0, zc[0] + o, zc[1] + half, 0, zc[0] - half, zc[1] + o, 0, zc[0] + half, zc[1] + o, 0);
  }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(gl, 3));
  const lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.3 : 0.35, blending: glow, depthWrite: false }));
  lines.position.z = BASE_H + 0.01;
  const hb = half + s * 0.35; const arm = s * 1.4; const br = [];
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const x = zc[0] + sx * hb; const y = zc[1] + sy * hb;
    br.push(x, y, 0, x - sx * arm, y, 0, x, y, 0, x, y - sy * arm, 0);
  }
  const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(br, 3));
  const brackets = new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.95 : 0.75, blending: glow, depthWrite: false }));
  brackets.position.z = BASE_H + 0.02;
  const sweep = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, s * 0.5),
    new THREE.MeshBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: 0, blending: glow, depthWrite: false }));
  sweep.position.set(zc[0], zc[1], BASE_H + 0.012);
  group.add(floor, lines, brackets, sweep);

  // heights ease toward their target, so playing through the period looks fluid
  const cur = new Float32Array(N).fill(hOff); const target = new Float32Array(N).fill(hOff);
  const litFlag = new Uint8Array(N);
  const place = () => {
    for (let k = 0; k < N; k++) {
      const [x, y] = cellPos(k);
      m4.compose(p.set(x, y, BASE_H), q, sc.set(1, 1, cur[k]));
      mesh.setMatrixAt(k, m4);
      const on = litFlag[k] && cur[k] > hOff * 2;
      m4.compose(p.set(x, y, BASE_H + cur[k]), q, sc.set(on ? 1 : 0, on ? 1 : 0, capH));
      caps.setMatrixAt(k, m4);
    }
    mesh.instanceMatrix.needsUpdate = true; caps.instanceMatrix.needsUpdate = true;
  };
  let first = true;
  return {
    group, pickables: [mesh], baseR: hb * 1.25, labelZ: BASE_H + hOn + c.stackH * 0.55,
    caption: "1 block = 1 % of the period's peak",
    set(i) {
      const tot = totalAt(layers, i);
      const lit = Math.min(N, Math.round((tot / c.stackMax) * N));
      // split the lit blocks between sources (largest remainder), in the chart's order
      const raw = layers.map(L => (tot > 0 ? (L.vals[i] / tot) * lit : 0));
      const cnt = raw.map(Math.floor);
      let rest = lit - cnt.reduce((a, b) => a + b, 0);
      raw.map((x, k) => [x - Math.floor(x), k]).sort((a, b) => b[0] - a[0]).forEach(([, k]) => { if (rest > 0) { cnt[k]++; rest--; } });
      let k = 0;
      layers.forEach((L, li) => {
        for (let j = 0; j < cnt[li]; j++, k++) {
          target[k] = hOn; litFlag[k] = 1;
          mesh.setColorAt(k, colors[li]); caps.setColorAt(k, capColors[li]);
        }
      });
      for (; k < N; k++) { target[k] = hOff; litFlag[k] = 0; mesh.setColorAt(k, off); caps.setColorAt(k, off); }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      if (caps.instanceColor) caps.instanceColor.needsUpdate = true;
      if (first || c.reduceMotion) { cur.set(target); first = false; }
      place();
      mesh.computeBoundingSphere(); caps.computeBoundingSphere();
      return BASE_H + (lit ? hOn : hOff);
    },
    tick(t, dt) {
      let moving = false;
      const kf = Math.min(1, (dt || 0.03) * 9);
      for (let k = 0; k < N; k++) {
        const d = target[k] - cur[k];
        if (Math.abs(d) > 1e-4) { cur[k] += d * kf; moving = true; } else cur[k] = target[k];
      }
      if (moving) place();
      blockMat.uniforms.uTime.value = t;
      // light bar sweeping from the back row to the front
      const ph = (t * 0.22) % 1;
      sweep.position.y = zc[1] + half - ph * half * 2;
      sweep.material.opacity = (night ? 0.28 : 0.2) * Math.sin(ph * Math.PI);
      return moving;
    },
    dispose() { disposeGroup(group); },
  };
}

// ---------------------------------------------------------------- swarm
function swarm(THREE, c) {
  const { layers, u, zc, M, night, glow, BASE_H, stackH, fovT } = c;
  const group = new THREE.Group();
  const N = c.lite ? 1400 : 2400; const R = u * 2.4;
  const seed = new Float32Array(N * 3); const zf = new Float32Array(N); const pos = new Float32Array(N * 3);
  const col = new Float32Array(N * 3); const on = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    seed[k * 3] = Math.random() * Math.PI * 2;
    seed[k * 3 + 1] = 0.55 + 0.45 * Math.sqrt(Math.random()); // mostly on a shell: reads as a column
    seed[k * 3 + 2] = (0.18 + 0.4 * Math.random()) * (1.2 - seed[k * 3 + 1] * 0.6);
    zf[k] = (k + Math.random()) / N; // evenly spread in height: same density everywhere
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
  geo.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aOn', new THREE.BufferAttribute(on, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uR: { value: R }, uC: { value: new THREE.Vector2(zc[0], zc[1]) }, uSize: { value: (u * 0.26) / fovT }, uScale: { value: c.scale() }, uNight: { value: night ? 1 : 0 } },
    vertexShader: `uniform float uTime; uniform float uR; uniform vec2 uC; uniform float uSize; uniform float uScale;
      attribute vec3 aSeed; attribute vec3 aCol; attribute float aOn; varying vec3 vC; varying float vOn;
      void main() {
        float ang = aSeed.x + uTime * aSeed.z;
        float rr = uR * aSeed.y;
        vec3 p = vec3(uC.x + cos(ang) * rr, uC.y + sin(ang) * rr, position.z + sin(uTime * 1.1 + aSeed.x * 7.0) * 0.015);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = aOn * uSize * (0.7 + 0.6 * fract(aSeed.x * 3.7)) * uScale / -mv.z;
        vC = aCol; vOn = aOn;
      }`,
    fragmentShader: `uniform float uNight; varying vec3 vC; varying float vOn;
      void main() {
        if (vOn < 0.5) discard;
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.05, d);
        vec3 c = vC + vec3(1.0) * smoothstep(0.18, 0.0, d) * mix(0.15, 0.25, uNight);
        gl_FragColor = vec4(c, a * mix(0.95, 0.6, uNight));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: glow,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  group.add(pts);
  // band tops: a coloured ring where each source ends, a ghost ring at the period's peak, a faint core beam
  const white = new THREE.Color(0xffffff);
  const ringG = circleGeom(THREE, R * 1.04);
  const caps = layers.map(L => {
    const l = new THREE.LineLoop(ringG, new THREE.LineBasicMaterial({ color: new THREE.Color(L.color).lerp(white, night ? 0.15 : 0), transparent: true, opacity: 0.65, blending: glow, depthWrite: false }));
    l.position.set(zc[0], zc[1], BASE_H);
    group.add(l);
    return l;
  });
  const peak = new THREE.LineLoop(circleGeom(THREE, R * 1.04), new THREE.LineBasicMaterial({ color: M.zoneEdge, transparent: true, opacity: night ? 0.5 : 0.45, blending: glow, depthWrite: false }));
  peak.position.set(zc[0], zc[1], BASE_H + stackH);
  const core = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5),
    new THREE.MeshBasicMaterial({ color: night ? 0xcfe9ff : M.zoneEdge, transparent: true, opacity: night ? 0.35 : 0.25, blending: glow, depthWrite: false }));
  core.position.set(zc[0], zc[1], BASE_H);
  core.scale.set(u * 0.08, u * 0.08, 0.0001);
  // a hit target for clicks (invisible)
  const hit = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 16).rotateX(Math.PI / 2).translate(0, 0, 0.5), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.set(zc[0], zc[1], BASE_H); hit.scale.set(R, R, 0.0001); hit.userData.key = c.key;
  group.add(peak, core, hit);
  const cols = layers.map(L => new THREE.Color(L.color).lerp(white, night ? 0.15 : 0));
  return {
    group, pickables: [hit], baseR: R * 1.3, labelZ: BASE_H + stackH + 0.35,
    caption: 'Height = production · top ring = period peak',
    set(i) {
      const tops = []; let acc = 0;
      for (const L of layers) { acc += L.vals[i] / c.stackMax; tops.push(acc); }
      const top = acc;
      for (let k = 0; k < N; k++) {
        const f = zf[k];
        const live = f < top;
        on[k] = live ? 1 : 0;
        pos[k * 3 + 2] = BASE_H + f * stackH;
        if (!live) continue;
        let li = 0; while (li < tops.length - 1 && f >= tops[li]) li++;
        const cc = cols[li]; col[k * 3] = cc.r; col[k * 3 + 1] = cc.g; col[k * 3 + 2] = cc.b;
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.aCol.needsUpdate = true; geo.attributes.aOn.needsUpdate = true;
      layers.forEach((L, k) => {
        const prev = k ? tops[k - 1] : 0;
        caps[k].visible = tops[k] - prev > 0.002;
        caps[k].position.z = BASE_H + tops[k] * stackH;
      });
      core.scale.z = Math.max(top * stackH, 0.0001);
      hit.scale.z = Math.max(top * stackH, 0.05);
      return BASE_H + top * stackH;
    },
    tick(t) { mat.uniforms.uTime.value = t; mat.uniforms.uScale.value = c.scale(); },
    dispose() { disposeGroup(group); },
  };
}
