// Lincoln Park Speedway as it looks in Saturday Night Sprints (the PC game), fitted
// around this game's track. Looks only: the racing surface keeps the exact shape in
// track.js, so nothing here changes how the cars drive.
//
// assets/sns/venue.glb   walls, fences, stands, buildings, poles, pits, signs, people
// assets/sns/ground.bin  the ground in rings around the track: x, z, height + the spot
//                        on the real property it came from (for grass / dirt / gravel)
// Rebuild them with tools/sns/build-venue.mjs.
import * as THREE from 'three';
import { TrackScene } from './scene.js';
import { gltf } from './snsCar.js';

const DIR = 'assets/sns/';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

async function loadAll() {
  const bin = async (f) => { const r = await fetch(DIR + f); if (!r.ok) throw new Error(f); return new Float32Array(await r.arrayBuffer()); };
  const tl = new THREE.TextureLoader();
  const img = async (f, color = true) => { const t = await tl.loadAsync(DIR + f); t.flipY = false; if (color) { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = f === 'trees.png' ? 1 : 8; } return t; };
  const [g, ground, crowd, trees, near, far, treeTex, ...signs] = await Promise.all([
    gltf(DIR + 'venue.glb'), bin('ground.bin'), bin('crowd.bin'), bin('trees.bin'),
    img('cls_near.png', false), img('cls_far.png', false), img('trees.png'),
    ...['boards', 'sign', 'isign', 'feather', 'fslogo'].map((n) => img(n + '.jpg')),
  ]);
  const mesh = {};
  g.scene.updateMatrixWorld(true);
  g.scene.traverse((o) => { if (o.isMesh) mesh[o.name] = o; });
  return { mesh, info: g.parser.json.extras || g.asset.extras, ground, crowd, trees, near, far, treeTex, signs };
}

// Lincoln Park gets the new speedway (or the old one if the files can't load);
// every other track is drawn the way it always was.
export async function makeTrackScene(track, surface, quality) {
  if (track.def.id === 'lincoln-park') {
    try { return new SnsTrackScene(track, surface, quality, await loadAll()); } catch (e) { console.warn('speedway model did not load, using the simple one', e); }
  }
  return new TrackScene(track, surface, quality);
}

// ---------------- shared shader bits ----------------
// a tiling noise picture: r = soft cloudy noise. Read at three sizes it breaks up the
// grass and clay the way the PC game's noise does, for a lot less work per pixel.
function noiseTex() {
  const N = 256, P = 16, r = rng(77), out = new Uint8Array(N * N * 4), acc = new Float32Array(N * N);
  for (const [f, w] of [[1, 0.5], [2, 0.3], [5, 0.2]]) {
    const n = P * f, g = Float32Array.from({ length: n * n }, () => r());
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = (x / N) * n, v = (y / N) * n, i = u | 0, j = v | 0; let a = u - i, b = v - j; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b);
      const q = (p, s) => g[(s % n) * n + (p % n)];
      acc[y * N + x] += w * ((q(i, j) * (1 - a) + q(i + 1, j) * a) * (1 - b) + (q(i, j + 1) * (1 - a) + q(i + 1, j + 1) * a) * b);
    }
  }
  for (let i = 0; i < N * N; i++) { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = acc[i] * 255; out[i * 4 + 3] = 255; }
  const t = new THREE.DataTexture(out, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}
const FB = 'uniform sampler2D noiseMap;\nfloat fb(vec2 p) { return texture2D(noiseMap, p / 16.0).r; }\n';
// under the lights the track is bright and the woods fall away into the dark
const NIGHT_V = 'varying vec3 vWorld;\n';
const NIGHT_F = 'varying vec3 vWorld;\nuniform float uNight;\nfloat floodlit() { return mix(1.0, mix(0.05, 1.0, 1.0 - smoothstep(50.0, 125.0, length(vWorld.xz / vec2(1.75, 1.0)))), uNight); }\n';
const LIT = '#include <opaque_fragment>';
const DIRT = 'mix(vec3(.105, .052, .027), vec3(.29, .175, .10), a) * (.75 + .5 * f)';

export class SnsTrackScene extends TrackScene {
  constructor(track, surface, quality, kit) { super(track, surface, quality, kit); }

  _build(kit) {
    this.kit = kit;
    this.u = { noiseMap: { value: noiseTex() }, uNight: { value: 0 } };
    this._buildSky();
    this._buildSurface();
    this._buildGround();
    this._buildVenue();
    this._buildLamps();
    this._buildCrowd();
    this._buildTrees();
    this._buildFlagman();
    // nearest things first, sky last: a phone skips drawing whatever is already covered
    for (const o of this.group.children) if (!o.isSprite && !o.isPoints) o.renderOrder = o === this.trees ? 3 : o.geometry === this.skyGeo ? 5 : o.material === this.skylineMat ? 4 : o === this.surfMesh ? 1 : 2;
  }

  // Lambert material whose base color comes from `color` (GLSL that sets diffuseColor.rgb)
  _mat(opts, o) {
    const m = new THREE.MeshLambertMaterial(opts);
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.u, o.uniforms || {});
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\n${NIGHT_V}${o.vdecl || ''}`)
        .replace('#include <project_vertex>', `#include <project_vertex>\n{ vec4 wp4 = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nwp4 = instanceMatrix * wp4;\n#endif\nvWorld = (modelMatrix * wp4).xyz; }\n${o.vert || ''}`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${FB}${NIGHT_F}${o.fdecl || ''}`)
        .replace('#include <color_fragment>', o.color || '#include <color_fragment>')
        .replace('#include <emissivemap_fragment>', o.glow || '')
        .replace(LIT, `outgoingLight = outgoingLight * floodlit() + totalEmissiveRadiance * uNight;\n${LIT}`);
      if (o.normal) sh.vertexShader = sh.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${o.normal}`);
    };
    m.customProgramCacheKey = () => 'sns-' + o.key;
    return m;
  }

  // ---------------- racing surface: same shape as ever, the PC game's clay ----------------
  _surfaceMaterial() {
    // across the track: r = how damp the clay is, g = loose dirt
    this.clayData = new Uint8Array(64 * 4);
    this.clayTex = new THREE.DataTexture(this.clayData, 64, 1);
    this.clayTex.magFilter = this.clayTex.minFilter = THREE.LinearFilter;
    return this._mat({}, {
      key: 'clay', uniforms: { clayMap: { value: this.clayTex }, lap: { value: new THREE.Vector2(this.track.L, this.track.W) } },
      vdecl: 'varying vec2 vLane;\n', vert: 'vLane = uv;',
      fdecl: 'varying vec2 vLane;\nuniform sampler2D clayMap;\nuniform vec2 lap;\n',
      color: `
        float dn = vLane.y, s = vLane.x * lap.x, d = dn * lap.y, dist = length(vViewPosition), near = clamp(1.0 - dist / 60.0, 0.0, 1.0);
        vec2 c = texture2D(clayMap, vec2(dn, 0.5)).rg;
        float a = fb(vWorld.xz * 0.9), f = fb(vWorld.xz * 9.0), streak = fb(vec2(s * 0.0955, d * 2.6));
        float m = clamp(c.r + (a - 0.5) * 0.35 + (streak - 0.5) * 0.55, 0.0, 1.0);
        vec3 dry = vec3(.300, .185, .108), wet = vec3(.070, .034, .018), col = mix(dry, wet, smoothstep(0.12, 0.85, m));
        float crumbs = smoothstep(0.45, 0.75, f) * clamp(c.g * 2.5, 0.0, 1.0);
        col *= mix(1.0, 0.72 + 0.56 * f, 0.35 + 0.65 * near);
        col = mix(col, mix(dry, wet, 0.45) * (0.7 + 0.7 * f), crumbs * 0.7);
        // the edges run out into the dirt around the track
        float lip = min(d, lap.y - d) + (a - 0.5) * 1.2;
        col = mix(${DIRT}, col, smoothstep(0.05, 0.9, lip));
        // start / finish line: two passes of chalk, scuffed by the cars
        float ln = abs(min(s, lap.x - s)); col = mix(col, vec3(.55, .50, .43), (1.0 - smoothstep(0.20, 0.27, ln)) * smoothstep(0.30, 0.55, f + 0.12) * 0.85);
        diffuseColor.rgb = col;`,
    });
  }
  _paintDirt() {
    const S = this.surface, d = this.clayData;
    for (let i = 0; i < 64; i++) {
      const dn = (i + 0.5) / 64, cr = Math.exp(-(((dn - S.cPos) / 0.03) ** 2)) * S.cush;
      const loose = dn > S.cPos + 0.02 ? Math.min(1, (dn - S.cPos - 0.02) / 0.03) * (0.4 + 0.6 * S.cush) : 0;
      let damp = 0.74 - 0.62 * S.dryness(dn);
      damp += (0.8 - damp) * cr * 0.8; damp += (0.42 - damp) * loose;
      d[i * 4] = clamp(damp, 0, 1) * 255; d[i * 4 + 1] = clamp(cr * 0.25 + loose * 0.4, 0, 1) * 255; d[i * 4 + 3] = 255;
    }
    this.clayTex.needsUpdate = true;
  }

  // ---------------- the ground ----------------
  _buildGround() {
    const t = this.track, W = t.W, { ns, out, in: inn, mid } = this.kit.info.ground, G = this.kit.ground;
    const nc = out.length, ni = inn.length + mid.length;
    const pos = [], sns = [], clay = [], idx = [], p = {};
    const put = (o, c) => { pos.push(G[o], G[o + 2], G[o + 1]); sns.push(G[o + 3], G[o + 4]); clay.push(c); };
    for (let i = 0; i < ns; i++) for (let j = 0; j < nc; j++) {
      put((i * nc + j) * 5, clamp(1.4 - out[j] / 2.5, 0, 1));
      // tuck the first ring in under the racing surface so no gap shows
      if (!j) { const s = (i / ns) * t.L; t.pos(s, W / 2 - 0.35, p); pos.splice(-3, 3, p.x, t.height(s, W / 2 - 0.35) - 0.07, p.z); }
    }
    const strip = (base, n, flip) => { for (let i = 0; i < ns; i++) for (let j = 0; j < n - 1; j++) { const a = base + i * n + j, b = base + ((i + 1) % ns) * n + j; if (flip) idx.push(a, b, a + 1, a + 1, b, b + 1); else idx.push(a, a + 1, b, a + 1, b + 1, b); } };
    strip(0, nc, false);
    // the low clay berm around the infield, then the infield itself
    const bermX = [-0.35, 0.02, 0.15, 0.3, 0.6, 0.95, 1.3, 1.65], nb = bermX.length + ni, b0 = pos.length / 3, o0 = ns * nc;
    for (let i = 0; i < ns; i++) {
      const s = (i / ns) * t.L;
      for (const x of bermX) { t.pos(s, -W / 2 - x, p); pos.push(p.x, t.height(s, -W / 2 - x) - (x < 0 ? 0.07 : 0), p.z); const o = (o0 + i * ni) * 5; sns.push(G[o + 3], G[o + 4]); clay.push(1); }
      for (let j = 0; j < ni; j++) put((o0 + i * ni + j) * 5, j === 0 ? 0.8 : j === 1 ? 0.35 : 0);
    }
    strip(b0, nb, true);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('sns', new THREE.Float32BufferAttribute(sns, 2));
    g.setAttribute('clay', new THREE.Float32BufferAttribute(clay, 1));
    g.setIndex(idx); g.computeVertexNormals();
    this.groundTable = { ns, nc, out, G };
    const m = this._mat({}, {
      key: 'ground', uniforms: { clsNear: { value: this.kit.near }, clsFar: { value: this.kit.far } },
      vdecl: 'attribute vec2 sns;\nattribute float clay;\nvarying vec2 vSns;\nvarying float vClay;\n', vert: 'vSns = sns; vClay = clay;',
      fdecl: 'varying vec2 vSns;\nvarying float vClay;\nuniform sampler2D clsNear, clsFar;\n',
      // what's on the ground comes from the aerial photo: r = woods, g = grass, b = gravel
      color: `
        vec2 q = vec2(vSns.x, -vSns.y);
        vec3 mk = texture2D(clsNear, vec2(q.y * 0.00277778 + 0.475139, 0.425486 + q.x * 0.00277778)).rgb;
        vec3 mf = texture2D(clsFar, vec2(q.y * 0.000555556 + 0.495028, 0.485111 + q.x * 0.000555556)).rgb;
        mk = mix(mk, mf, smoothstep(165.0, 177.0, max(abs(q.x), abs(q.y))));
        float a = fb(vWorld.xz * 0.9), f = fb(vWorld.xz * 7.0), b = fb(vWorld.xz * 0.06);
        mk = smoothstep(0.36, 0.64, mk + (a - 0.5) * 0.7);
        vec3 grass = mix(vec3(.050, .082, .020), vec3(.125, .125, .042), smoothstep(0.35, 0.75, b)) * (.62 + .76 * f), dirt = ${DIRT}, gravel = vec3(.34, .31, .27) * (.6 + .8 * f);
        vec3 col = mix(dirt, grass, mk.g); col = mix(col, gravel, mk.b); col = mix(col, vec3(.030, .036, .014) * (.6 + .8 * f), mk.r * .85);
        diffuseColor.rgb = mix(col, dirt, smoothstep(0.35, 0.65, vClay + (a - 0.5) * 0.8));`,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  // height of the drawn ground at (s, d) past the outside edge: looks only, so a car
  // that slides off sits on the grass instead of floating
  groundY(s, d) {
    const { ns, nc, out, G } = this.groundTable, e = clamp(d - this.track.W / 2, 0, out[nc - 1] - 0.01);
    let j = 0; while (out[j + 1] <= e) j++;
    const f = (this.track.wrap(s) / this.track.L) * ns, i = Math.floor(f) % ns, i2 = (i + 1) % ns, t = f - Math.floor(f), u = (e - out[j]) / (out[j + 1] - out[j]);
    const h = (a, b) => G[(a * nc + b) * 5 + 2];
    return (h(i, j) * (1 - u) + h(i, j + 1) * u) * (1 - t) + (h(i2, j) * (1 - u) + h(i2, j + 1) * u) * t;
  }

  // ---------------- everything built on it ----------------
  _add(name, mat) {
    const src = this.kit.mesh[name], m = new THREE.Mesh(src.geometry, mat);
    src.matrixWorld.decompose(m.position, m.quaternion, m.scale); // undo the packed coordinates
    m.matrixAutoUpdate = false; m.updateMatrix();
    this.group.add(m);
    return m;
  }
  _buildVenue() {
    this._add('props', this._mat({ side: THREE.DoubleSide }, {
      key: 'props', vdecl: 'attribute vec4 color;\nvarying vec4 vPaint;\n', vert: 'vPaint = color;', fdecl: 'varying vec4 vPaint;\n',
      color: 'diffuseColor.rgb = vPaint.rgb * vPaint.rgb;',
      glow: 'totalEmissiveRadiance = vPaint.a > 0.5 ? vec3(1.0, .72, .36) * (.35 + .65 * step(.45, fract(sin(floor(vWorld.x * .31) * 12.9) * 437.5))) : vec3(0.0);', // some windows lit
    })).receiveShadow = true;
    ['boards', 'sign', 'isign', 'feather', 'fslogo'].forEach((n, i) => {
      this._add(n, this._mat({ map: this.kit.signs[i], side: THREE.DoubleSide }, { key: 'sign' }));
    });
    this.skylineMat = new THREE.MeshBasicMaterial({ color: '#46543a', fog: false, side: THREE.DoubleSide });
    this._add('skyline', this.skylineMat);
  }
  _buildLamps() {
    this.headMat = new THREE.MeshBasicMaterial({ color: '#fff6dc', side: THREE.DoubleSide });
    this._add('lamp', this.headMat);
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 1, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,248,226,1)'); g.addColorStop(0.18, 'rgba(255,243,212,0.45)'); g.addColorStop(0.5, 'rgba(255,238,200,0.10)'); g.addColorStop(1, 'rgba(255,238,200,0)');
    x.fillStyle = g; x.fillRect(0, 0, 64, 64);
    const mat = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
    for (const [lx, ly, lz] of this.kit.info.lamps) {
      const s = new THREE.Sprite(mat); s.position.set(lx, ly, lz); s.scale.set(15, 15, 1);
      this.group.add(s); this.nightOnly.push(s);
    }
  }

  // ---------------- people ----------------
  _buildCrowd() {
    const D = this.kit.crowd, n = Math.floor(D.length / 6 * (this.quality === 'low' ? 0.45 : 1)), by = {}, r = rng(9);
    for (let i = 0; i < n; i++) (by[D[i * 6 + 5]] ||= []).push(i * 6);
    const list = (a) => `vec3[${a.length}](${a.map((c) => `vec3(${c.map((v) => (v ** 2.2).toFixed(4)).join()})`).join()})`;
    const SKIN = [[.61, .44, .36], [.50, .36, .29], [.66, .50, .42], [.36, .24, .18], [.70, .54, .46], [.23, .15, .12], [.57, .42, .33]];
    const SHIRT = [[.55, .10, .10], [.10, .14, .26], [.82, .81, .78], [.08, .08, .09], [.18, .34, .24], [.72, .38, .12], [.42, .44, .47], [.10, .24, .48], [.75, .66, .25], [.90, .90, .90]];
    const PANT = [[.12, .17, .28], [.20, .26, .36], [.40, .35, .27], [.07, .07, .08], [.30, .30, .31]];
    const HAIR = [[.10, .07, .05], [.27, .18, .10], [.48, .40, .30], [.05, .04, .04]];
    const CAP = [[.08, .08, .09], [.55, .08, .08], [.85, .84, .80], [.10, .17, .38], [.20, .30, .18]];
    const mat = this._mat({ side: THREE.DoubleSide }, {
      key: 'crowd', fdecl: 'varying vec3 vCloth;\n',
      vdecl: `attribute vec3 seed;\nvarying vec3 vCloth;\nconst vec3 SKIN[7] = ${list(SKIN)};\nconst vec3 SHIRT[10] = ${list(SHIRT)};\nconst vec3 PANT[5] = ${list(PANT)};\nconst vec3 HAIR[4] = ${list(HAIR)};\nconst vec3 CAP[5] = ${list(CAP)};\n`,
      vert: `int part = int(uv.x * 6.0);
        vCloth = part == 0 ? SKIN[int(seed.r * 6.99)] : part == 1 ? SHIRT[int(seed.g * 9.99)] : part == 2 ? PANT[int(seed.b * 4.99)] : part == 3 ? HAIR[int(fract(seed.r * 9.7) * 3.99)] : part == 4 ? vec3(.01) : CAP[int(fract(seed.g * 7.3) * 4.99)];`,
      color: 'diffuseColor.rgb = vCloth;',
    });
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), P = new THREE.Vector3(), sc = new THREE.Vector3(), unpack = new THREE.Matrix4();
    for (const k in by) {
      const src = this.kit.mesh['pose' + k], ids = by[k], im = new THREE.InstancedMesh(src.geometry.clone(), mat, ids.length), seed = new Float32Array(ids.length * 3);
      unpack.copy(src.matrixWorld);
      ids.forEach((o, i) => {
        m4.compose(P.set(D[o], D[o + 1], D[o + 2]), q.setFromAxisAngle(up, D[o + 3]), sc.setScalar(D[o + 4]));
        im.setMatrixAt(i, m4.multiply(unpack));
        for (let j = 0; j < 3; j++) seed[i * 3 + j] = r();
      });
      im.geometry.setAttribute('seed', new THREE.InstancedBufferAttribute(seed, 3));
      this.group.add(im);
    }
  }

  // ---------------- woods ----------------
  _buildTrees() {
    const D = this.kit.trees, n = Math.floor(D.length / 5 * (this.quality === 'low' ? 0.5 : 1)), r = rng(5);
    const pos = [], uv = [], nor = [], idx = [];
    for (const [cx, cz] of [[0.5, 0], [0, 0.5]]) {
      const o = pos.length / 3;
      pos.push(-cx, 0, -cz, cx, 0, cz, cx, 1, cz, -cx, 1, -cz); uv.push(0, 1, 1, 1, 1, 0, 0, 0); for (let i = 0; i < 4; i++) nor.push(0, 1, 0);
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
    const look = new Float32Array(n * 3);
    const mat = this._mat({ side: THREE.DoubleSide }, {
      key: 'trees', uniforms: { treeMap: { value: this.kit.treeTex } }, vdecl: 'attribute vec3 look;\nvarying vec2 vTree;\nvarying vec2 vTint;\n', vert: 'vTree = vec2((clamp(uv.x, 0.01, 0.99) + look.x) * 0.25, uv.y); vTint = look.yz;',
      fdecl: 'varying vec2 vTree;\nvarying vec2 vTint;\nuniform sampler2D treeMap;\n',
      color: 'vec4 tr = texture2D(treeMap, vTree); if (tr.a < 0.35) discard; diffuseColor.rgb = tr.rgb * mix(0.55, 1.0, vTint.x) * vec3(1.0 + vTint.y * 0.25, 1.0, 1.0) * mix(0.55, 1.0, 1.0 - vTree.y) * (1.0 - 0.6 * uNight);',
    });
    // light the pictures from above on both sides
    const keep = mat.onBeforeCompile; mat.onBeforeCompile = (sh, re) => { keep(sh, re); sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;'); };
    const im = new THREE.InstancedMesh(g, mat, n), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), P = new THREE.Vector3(), sc = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const o = i * 5;
      im.setMatrixAt(i, m4.compose(P.set(D[o], D[o + 1], D[o + 2]), q.setFromAxisAngle(up, r() * 7), sc.setScalar(D[o + 3])));
      look[i * 3] = D[o + 4]; look[i * 3 + 1] = r(); look[i * 3 + 2] = r();
    }
    g.setAttribute('look', new THREE.InstancedBufferAttribute(look, 3));
    this.trees = im;
    this.group.add(im);
  }

  // the starter up in the flag stand
  _buildFlagman() {
    const g = new THREE.Group(), y = this.groundY(2, this.track.W / 2 + 1.6);
    const src = this.kit.mesh.fslogo; src.geometry.computeBoundingBox();
    const bb = src.geometry.boundingBox.clone().applyMatrix4(src.matrixWorld), cx = (bb.min.x + bb.max.x) / 2, floor = bb.min.y;
    const part = (w, h, d, x, py, z, col) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color: col })); m.position.set(x, py, z); g.add(m); };
    part(0.36, 0.85, 0.24, 0, 0.42, 0, '#1d2430'); part(0.44, 0.65, 0.28, 0, 1.15, 0, '#e9e9e4'); part(0.22, 0.26, 0.22, 0, 1.62, 0, '#b98a6d'); part(0.26, 0.10, 0.30, 0, 1.78, -0.03, '#15161a');
    part(0.12, 0.12, 0.6, -0.26, 1.4, -0.32, '#e9e9e4');
    this.flag = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.65), new THREE.MeshBasicMaterial({ color: '#00c853', side: THREE.DoubleSide }));
    this.flag.position.set(-0.6, 1.75, -0.65); g.add(this.flag);
    g.position.set(cx, Math.max(floor, y + 3.2), (bb.min.z + bb.max.z) / 2 + 1.0);
    this.group.add(g);
    this._flagTex = {};
  }

  // ---------------- day and night ----------------
  _skyColors(day) { return day ? ['#2566bd', '#b3cbe4'] : ['#02030a', '#121425']; }
  // light settings main.js uses at this track (taken from the PC game's evening and night)
  look(day) {
    return day
      ? { bg: '#b3cbe4', fog: '#b3c8de', near: 150, far: 3200, hemi: ['#b9cbe4', '#5a5140', 1.9], sun: ['#ffedcf', 5.4], sunAt: [-66, 92, 105], ambient: 0.12, exposure: 1.2 }
      : { bg: '#141528', fog: '#0c0d18', near: 90, far: 900, hemi: ['#a3b4e0', '#3a2d22', 1.25], sun: ['#fff0d4', 3.7], sunAt: [50, 90, 50], ambient: 0.15, exposure: 1.1 };
  }
  setTime(mode) {
    super.setTime(mode);
    if (this.clouds) this.clouds.forEach((c) => (c.visible = false)); // the PC game's sky is clear
    if (this.u) this.u.uNight.value = mode === 'day' ? 0 : 1;
    if (this.skylineMat) this.skylineMat.color.set(mode === 'day' ? '#5d6b5c' : '#05060a');
    if (this.headMat) this.headMat.color.set(mode === 'day' ? '#b9bcbd' : '#ffffff').multiplyScalar(mode === 'day' ? 1 : 4);
  }
}
