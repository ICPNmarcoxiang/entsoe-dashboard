// The zone's production on the 3D map: a 10 × 10 grid of blocks. One block = 1 % of the period's peak,
// coloured by source in the Generation mix order. Returns
// { group, pickables, baseR, labelZ, labelDY (zone label offset to the north), caption, set(i, given?) -> top z, tick(t, dt), dispose() }.

export function buildZoneViz(THREE, ctx) {
  return grid(THREE, ctx);
}

function disposeGroup(group) {
  group.traverse(o => {
    o.geometry?.dispose();
    for (const m of [].concat(o.material ?? [])) m.dispose();
  });
  group.removeFromParent();
}

function grid(THREE, c) {
  const { layers, u, zc, M, night, glow, BASE_H } = c;
  const group = new THREE.Group();
  const n = 10; const N = n * n; const s = u * 0.9; const g = s * 0.82;
  // seen from above (2D map): blocks are flat tiles, lit ones a touch higher so their edges and plates read
  const hOn = u * 0.22; const hOff = u * 0.06; const capH = u * 0.02;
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
          c += vC * run * mix(0.12, 0.3, n);                  // light running up
          float lip = smoothstep(0.9, 1.0, vL.z);              // bright rim under the top
          c += mix(vC, vec3(1.0), 0.3) * lip * 0.3 * n;
        }
        if (n > 0.5) c += mix(vC, vec3(1.0), 0.25) * edge * 0.45;  // glowing edges at night
        else c *= 1.0 - edge * 0.28;                                // crisp darker outline by day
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
  caps.visible = night; // the glowing plates only make sense on the dark map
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
  sweep.visible = night;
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
    group, pickables: [mesh], baseR: hb * 1.25, labelZ: BASE_H + hOn, labelDY: hb + s * 0.4,
    caption: "1 block = 1 % of the period's peak",
    // set(i): the hour i. set(i, { vals, full }): given values per source (the period's totals or means);
    // full = every block lit, split by share (a total has no peak to compare with)
    set(i, given = null) {
      const vals = given ? given.vals : layers.map(L => L.vals[i]);
      const tot = vals.reduce((a, b) => a + b, 0);
      const lit = given?.full ? (tot > 0 ? N : 0) : Math.min(N, Math.round((tot / c.stackMax) * N));
      // split the lit blocks between sources (largest remainder), in the chart's order
      const raw = vals.map(v => (tot > 0 ? (v / tot) * lit : 0));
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
