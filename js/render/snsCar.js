// The Saturday Night Sprints car (modeled in Blender for the PC game), cut down
// for phones. Looks only: nothing in here touches how a car drives.
//
// assets/sns/car.glb holds three versions of the car: hi (yours, up close), mid
// (the other cars) and lo (far away). Local axes match carModel.js: +Z forward,
// +Y up, +X = LEFT side. Rebuild it with tools/sns/build-car.mjs.
import * as THREE from 'three';
import { GLTFLoader } from '../../vendor/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from '../../vendor/addons/libs/meshopt_decoder.module.js';

export function gltf(url) {
  const l = new GLTFLoader();
  l.setMeshoptDecoder(MeshoptDecoder);
  return l.loadAsync(url);
}

let _kit = null;
// geometry + tire lettering, shared by every car
export function carKit() {
  return _kit || (_kit = (async () => {
    const [g, tyre] = await Promise.all([gltf('assets/sns/car.glb'), new THREE.TextureLoader().loadAsync('assets/sns/tyre.png')]);
    tyre.colorSpace = THREE.SRGBColorSpace; tyre.flipY = false; tyre.anisotropy = 4;
    tyre.wrapS = THREE.RepeatWrapping;
    const src = {};
    g.scene.updateMatrixWorld(true);
    g.scene.traverse((o) => { if (o.isMesh) src[o.name] = o; });
    const root = g.parser.json.extras || (g.asset && g.asset.extras) || {};
    return { src, tyre, extras: root };
  })());
}

// ---------------- materials ----------------
// Everything but the paint is one material: the color, roughness and metal of each
// part come from the model, and the tire lettering is laid over the top.
// tint: { frame, rim, helmet } recolors those parts for this driver.
const _v = new THREE.Color();
function partsMaterial(tyre, tint, hero) {
  // your own car gets real reflections; the rest of the field gets a plainer shine that's cheaper to draw
  const m = hero ? new THREE.MeshStandardMaterial({ map: tyre, side: THREE.DoubleSide }) : new THREE.MeshPhongMaterial({ map: tyre, side: THREE.DoubleSide, shininess: 40 });
  const u = {};
  for (const k of ['frame', 'rim', 'helmet']) {
    const c = tint && tint[k];
    if (c) _v.set(c);
    u[k] = { value: c ? new THREE.Vector4(_v.r, _v.g, _v.b, 1) : new THREE.Vector4(0, 0, 0, 0) };
  }
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFrame = u.frame; sh.uniforms.uRim = u.rim; sh.uniforms.uHelmet = u.helmet;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 color;\nattribute vec4 _rm;\nuniform vec4 uFrame, uRim, uHelmet;\nvarying vec3 vPC;\nvarying vec2 vPR;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vPC = color.rgb * color.rgb; vPR = _rm.xy;
        int id = int(_rm.z * 4.0 + 0.5);
        vec4 tn = id == 1 ? uFrame : id == 2 ? uRim : id == 3 ? uHelmet : vec4(0.0);
        vPC = mix(vPC, tn.rgb, tn.a);
        if (id == 2 && tn.a > 0.5) vPR = vec2(0.35, 0.3);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPC;\nvarying vec2 vPR;')
      .replace('#include <map_fragment>', 'vec4 lt = texture2D(map, vMapUv);\ndiffuseColor.rgb = mix(vPC, lt.rgb, lt.a);')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(vPR.x, 0.85, lt.a);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vPR.y * (1.0 - lt.a);')
      .replace('#include <specularmap_fragment>', 'float specularStrength = (1.0 - vPR.x) * (0.6 + 1.6 * vPR.y) * (1.0 - lt.a);');
  };
  m.customProgramCacheKey = () => 'sns-parts' + (hero ? 1 : 0);
  return m;
}

// ---------------- paint ----------------
// where each panel sits on the car's paint sheet: u0, v0, u1, v1 (v up)
const REG = { TL: [0, 0.70, 0.5, 1], TR: [0.5, 0.70, 1, 1], AL: [0, 0.45, 0.5, 0.7], AR: [0.5, 0.45, 1, 0.7], HD: [0, 0.15, 0.5, 0.45], SL: [0.75, 0.15, 0.875, 0.45], SR: [0.875, 0.15, 1, 0.45], RS: [0.6, 0.005, 0.9, 0.07], LL: [0, 0, 0.3, 0.15], LR: [0.3, 0, 0.6, 0.15], VS: [0.6, 0.075, 0.9, 0.15] };
const cv = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const lerp = (a, b, t) => a + (b - a) * t;
const interp = (x, xs, ys) => { for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return lerp(ys[i - 1], ys[i], Math.max(0, (x - xs[i - 1]) / (xs[i] - xs[i - 1]))); return ys[ys.length - 1]; };

// Every driver's paint was drawn for the phone game's first car. This lays each
// painted panel onto the matching panel of the new body.
// liv: what carModel.js liveries return; R: PAINT_REGIONS; number: a canvas with the car number
export function mapPaint(liv, R, atlas, number, S = 1024) {
  const src = liv.canvas, k = src.width / atlas;
  const out = cv(S, S), x = out.getContext('2d');
  const at = (r) => [r[0] * k, r[1] * k, (r[2] - r[0]) * k, (r[3] - r[1]) * k];
  // cut a panel out of the old sheet, turned the way you see it standing beside the car
  const cut = (r, turn = 0) => {
    const [sx, sy, w, h] = at(r), q = turn % 2, c = cv(q ? h : w, q ? w : h), g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2); g.rotate(turn * Math.PI / 2);
    g.drawImage(src, sx, sy, w, h, -w / 2, -h / 2, w, h);
    return c;
  };
  const box = (n) => { const [a, b, c, d] = REG[n]; return [a * S, (1 - d) * S, (c - a) * S, (d - b) * S]; };
  const into = (n, fn) => { const [bx, by, w, h] = box(n); x.save(); x.beginPath(); x.rect(bx, by, w, h); x.clip(); x.translate(bx, by); fn(w, h); x.restore(); };
  // draw im across columns u0..u1, squeezed between the panel's own bottom and top edge
  const wedge = (im, w, h, u0, u1, bot, top, sy = 0, sh = 1) => {
    const n = 48;
    for (let i = 0; i < n; i++) {
      const u = lerp(u0, u1, (i + 0.5) / n), b = bot(u), t = top(u);
      x.drawImage(im, (i / n) * im.width, sy * im.height, im.width / n, sh * im.height, lerp(u0, u1, i / n) * w, (1 - t) * h, ((u1 - u0) / n) * w + 0.8, (t - b) * h);
    }
  };
  // the average color of a strip along the bottom of a panel, for the parts below it
  const mean = (im) => { const c = cv(1, 1), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, im.height * 0.8, im.width, im.height * 0.15, 0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return `rgb(${d[0]},${d[1]},${d[2]})`; };

  const hoodL = cut(R.hoodSideL), hoodR = cut(R.hoodSideR), cockL = cut(R.cockpitL, 1), cockR = cut(R.cockpitR, 1);
  const base = mean(hoodL);
  x.fillStyle = base; x.fillRect(0, 0, S, S);
  // sides: hood side up front, the painted arm-guard panel beside the driver
  const TOP = [[0, 0.03, 0.16, 0.28, 0.41, 0.53, 0.66, 1], [0.22, 0.27, 0.42, 0.60, 0.78, 0.87, 0.91, 0.94]];
  const BOT = [[0, 0.28, 0.66, 0.8, 1], [0.08, 0.17, 0.2, 0.16, 0.14]];
  for (const [n, hood, cock, m] of [['AL', hoodL, cockL, (u) => u], ['AR', hoodR, cockR, (u) => 1 - u]]) {
    into(n, (w, h) => {
      const top = (u) => interp(m(u), ...TOP), bot = (u) => interp(m(u), ...BOT);
      x.fillStyle = mean(hood); x.fillRect(0, 0, w, h);
      const a = [m(0.01), m(0.665)].sort((p, q) => p - q), b = [m(0.665), m(1)].sort((p, q) => p - q);
      wedge(hood, w, h, a[0], a[1], bot, top);
      wedge(cock, w, h, b[0], b[1], bot, top, 0.3, 0.7);
    });
  }
  into('SL', (w, h) => x.drawImage(cockL, cockL.width * 0.5, 0, cockL.width * 0.5, cockL.height * 0.62, 0, 0, w, h));
  into('SR', (w, h) => x.drawImage(cockR, 0, 0, cockR.width * 0.5, cockR.height * 0.62, 0, 0, w, h));
  into('LL', (w, h) => { x.fillStyle = mean(cockL); x.fillRect(0, 0, w, h); });
  into('LR', (w, h) => { x.fillStyle = mean(cockR); x.fillRect(0, 0, w, h); });
  into('RS', (w, h) => { x.fillStyle = liv.roof || base; x.fillRect(0, 0, w, h); });
  // tail tank
  const tailL = cut(R.tailSideL), tailR = cut(R.tailSideR, 2);
  into('TL', (w, h) => { x.fillStyle = mean(tailL); x.fillRect(0, 0, w, h); x.drawImage(tailL, tailL.width * 0.1, tailL.height * 0.04, tailL.width * 0.84, tailL.height * 0.92, 0, 0, w * 0.86, h * 0.86); });
  into('TR', (w, h) => { x.fillStyle = mean(tailR); x.fillRect(0, 0, w, h); x.drawImage(tailR, w * 0.14, 0, w * 0.86, h * 0.86); });
  // hood: the old sheet runs front to back, this one back to front
  const top = cut(R.hoodTop);
  into('HD', (w, h) => { x.save(); x.translate(w, 0); x.scale(-1, 1); x.drawImage(top, 0, 0, w, h); x.restore(); });
  const plate = cut(R.namePlate, 1);
  into('VS', (w, h) => { x.fillStyle = '#0b0c0e'; x.fillRect(0, 0, w, h); x.drawImage(plate, 0, 0, w, h); });
  if (number) {
    if (!liv.paintedTailNumbers) {
      into('TL', (w, h) => x.drawImage(number, w * 0.30, h * 0.20, w * 0.40, h * 0.52));
      into('TR', (w, h) => x.drawImage(number, w * 0.30, h * 0.20, w * 0.40, h * 0.52));
    }
    into('HD', (w, h) => { x.translate(w * 0.80, h * 0.5); x.rotate(-Math.PI / 2); x.drawImage(number, -h * 0.40, -w * 0.09, h * 0.80, w * 0.18); });
  }
  // the inside faces of the panels all share one dark patch
  x.fillStyle = '#1e1f21'; x.fillRect(0.91 * S, 0.85 * S, 0.09 * S, 0.075 * S);
  return out;
}

// ---------------- assemble ----------------
// o: { paint: texture, tint, hero } (hero = the car you drive, gets the full model)
export function assemble(kit, o) {
  const car = new THREE.Group(), body = new THREE.Group();
  car.add(body);
  const paint = o.hero ? new THREE.MeshStandardMaterial({ map: o.paint, roughness: 0.32, metalness: 0, side: THREE.DoubleSide }) : new THREE.MeshPhongMaterial({ map: o.paint, shininess: 60, specular: '#3a3a3a', side: THREE.DoubleSide });
  const parts = partsMaterial(kit.tyre, o.tint, o.hero);
  const lod = { hi: [], mid: [], lo: [] };
  const levels = o.hero ? ['hi', 'mid', 'lo'] : ['mid', 'lo'];
  const add = (group, lv, part) => {
    const s = kit.src[`${lv}_${part}`];
    const m = new THREE.Mesh(s.geometry, part === 'paint' ? paint : parts);
    s.matrixWorld.decompose(m.position, m.quaternion, m.scale); // undo the packed coordinates
    m.castShadow = true;
    group.add(m); lod[lv].push(m);
  };
  const { wheels: W, steer: ST, helmet: H } = kit.extras;
  const wheels = {}, steer = {};
  for (const [k, n] of [['fl', 'LF'], ['fr', 'RF'], ['rl', 'LR'], ['rr', 'RR']]) {
    const hold = new THREE.Group(), w = new THREE.Group();
    hold.position.set(...W[n]); hold.add(w); car.add(hold);
    wheels[k] = w; steer[k] = hold;
  }
  const helmet = new THREE.Group();
  helmet.position.set(...H.pos); helmet.rotation.x = H.tilt; body.add(helmet);
  const column = new THREE.Group(), steerWheel = new THREE.Group();
  column.position.set(...ST.pos); column.rotation.x = ST.tilt; column.add(steerWheel); body.add(column);
  for (const lv of levels) {
    add(body, lv, 'paint'); add(body, lv, 'parts');
    if (lv === 'lo') continue;
    for (const [k, n] of [['fl', 'LF'], ['fr', 'RF'], ['rl', 'LR'], ['rr', 'RR']]) add(wheels[k], lv, n);
    add(helmet, lv, 'helmet'); add(steerWheel, lv, 'steer');
  }
  // shoulders: the driver's suit is part of the seat in this model, nothing to hide in the cockpit view
  car.userData = { wheels, steerL: steer.fl, steerR: steer.fr, steerWheel, helmet, shoulders: new THREE.Object3D(), body, lod, sns: true };
  setLod(car, levels[0]);
  return car;
}

function setLod(car, lv) {
  const u = car.userData;
  if (u.lv === lv) return;
  u.lv = lv;
  for (const k in u.lod) for (const m of u.lod[k]) m.visible = k === lv;
}
// pick how much of the car to draw from how far away the camera is
const _p = new THREE.Vector3();
export function lodCar(car, camera) {
  const l = car.userData.lod;
  if (!l) return;
  const zoom = camera.fov / 62; // the TV cameras zoom in
  const d = _p.copy(camera.position).distanceTo(car.position) * zoom;
  setLod(car, l.hi.length && d < 16 ? 'hi' : d < 28 ? 'mid' : 'lo');
}
