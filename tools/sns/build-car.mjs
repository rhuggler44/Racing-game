// Turns the Saturday Night Sprints car (car.glb, made in Blender) into the phone
// game's version: same shapes, far fewer triangles, three levels of detail.
// usage: node build-car.mjs <car.glb> <tyre.png> <pose.bin> <out dir>
import fs from 'node:fs';
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
await MeshoptSimplifier.ready; await MeshoptEncoder.ready;
const [,, SRC, , POSE, OUT] = process.argv;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(SRC);

// ---- read every part as loose triangles in the phone game's axes (+Z forward, +X left)
const SKIP = new Set(['uarmL', 'uarmR', 'farmL', 'farmR']);            // the PC game hides the arms too
const MSKIP = new Set(['g_glove', 'g_sleeve']);
const ID = { g_frame: 0.25, g_rimc: 0.5, g_wheelp: 0.5, g_shell: 0.75 };                     // parts the game can recolor per driver
const parts = {};
for (const n of doc.getRoot().listNodes()) {
  const mesh = n.getMesh(); if (!mesh || SKIP.has(n.getName())) continue;
  const M = n.getName().match(/^(LF|RF|LR|RR|steer|helmet)$/) ? [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1] : n.getWorldMatrix();
  const list = parts[n.getName()] = [];
  for (const p of mesh.listPrimitives()) {
    const mat = p.getMaterial(), name = mat.getName(); if (MSKIP.has(name)) continue;
    const P = p.getAttribute('POSITION'), U = p.getAttribute('TEXCOORD_0'), I = p.getIndices().getArray();
    const pos = new Float32Array(P.getCount() * 3), uv = new Float32Array(P.getCount() * 2), e = [], u = [];
    for (let i = 0; i < P.getCount(); i++) {
      P.getElement(i, e);
      const x = M[0]*e[0]+M[4]*e[1]+M[8]*e[2]+M[12], y = M[1]*e[0]+M[5]*e[1]+M[9]*e[2]+M[13], z = M[2]*e[0]+M[6]*e[1]+M[10]*e[2]+M[14];
      pos[i*3] = -z; pos[i*3+1] = y; pos[i*3+2] = x;
      if (U) { U.getElement(i, u); uv[i*2] = u[0]; uv[i*2+1] = u[1]; }
    }
    list.push({ name: name.replace('g_', ''), pos, uv, idx: Uint32Array.from(I), col: name === 'g_letter' ? [0.034, 0.029, 0.026] : mat.getBaseColorFactor().slice(0, 3), rm: [mat.getRoughnessFactor(), mat.getMetallicFactor(), ID[name] || 0] });
  }
}

// ---- simplify one material's triangles: weld by place (and paint position), then collapse
function weld(q, useUv) {
  const map = new Map(), rem = new Uint32Array(q.pos.length / 3), P = [], U = [];
  for (let i = 0; i < rem.length; i++) {
    let k = `${Math.round(q.pos[i*3]*2e4)},${Math.round(q.pos[i*3+1]*2e4)},${Math.round(q.pos[i*3+2]*2e4)}`;
    if (useUv) k += `,${Math.round(q.uv[i*2]*4096)},${Math.round(q.uv[i*2+1]*4096)}`;
    let j = map.get(k);
    if (j === undefined) { j = P.length / 3; map.set(k, j); P.push(q.pos[i*3], q.pos[i*3+1], q.pos[i*3+2]); U.push(q.uv[i*2], q.uv[i*2+1]); }
    rem[i] = j;
  }
  const I = [];
  for (let t = 0; t < q.idx.length; t += 3) { const a = rem[q.idx[t]], b = rem[q.idx[t+1]], c = rem[q.idx[t+2]]; if (a !== b && b !== c && a !== c) I.push(a, b, c); }
  return { ...q, pos: Float32Array.from(P), uv: Float32Array.from(U), idx: Uint32Array.from(I) };
}
function reduce(q, ratio, err, useUv) {
  const w = weld(q, useUv), target = Math.max(3, Math.floor(q.idx.length / 3 * ratio) * 3);
  if (ratio >= 1) return w;
  const flags = ['ErrorAbsolute', 'Prune'];
  const [idx] = useUv
    ? MeshoptSimplifier.simplifyWithAttributes(w.idx, w.pos, 3, w.uv, 2, [0.6, 0.6], null, target, err, flags)
    : MeshoptSimplifier.simplify(w.idx, w.pos, 3, target, err, flags);
  return { ...w, idx };
}
// smooth normals, split where two faces meet at more than `deg`
function soup(q, deg = 38) {
  const T = q.idx.length / 3, fn = new Float32Array(T * 3), at = new Map(), cs = Math.cos(deg * Math.PI / 180), key = new Array(q.idx.length);
  for (let t = 0; t < T; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => q.idx[t*3+k] * 3), p = q.pos;
    const ux = p[b]-p[a], uy = p[b+1]-p[a+1], uz = p[b+2]-p[a+2], vx = p[c]-p[a], vy = p[c+1]-p[a+1], vz = p[c+2]-p[a+2];
    fn[t*3] = uy*vz-uz*vy; fn[t*3+1] = uz*vx-ux*vz; fn[t*3+2] = ux*vy-uy*vx;
    for (let k = 0; k < 3; k++) { const o = q.idx[t*3+k]*3, h = key[t*3+k] = `${Math.round(p[o]*2e4)},${Math.round(p[o+1]*2e4)},${Math.round(p[o+2]*2e4)}`; let l = at.get(h); if (!l) at.set(h, l = []); l.push(t); }
  }
  const out = { pos: [], nor: [], uv: [], col: [], rm: [] };
  for (let i = 0; i < q.idx.length; i++) {
    const t = Math.floor(i / 3), f = [fn[t*3], fn[t*3+1], fn[t*3+2]], fl = Math.hypot(...f) || 1; let n = [0, 0, 0];
    for (const o of at.get(key[i])) { const g = [fn[o*3], fn[o*3+1], fn[o*3+2]], gl = Math.hypot(...g) || 1; if ((f[0]*g[0]+f[1]*g[1]+f[2]*g[2]) / (fl*gl) > cs) { n[0] += g[0]; n[1] += g[1]; n[2] += g[2]; } }
    const nl = Math.hypot(...n) || 1, o = q.idx[i];
    out.pos.push(q.pos[o*3], q.pos[o*3+1], q.pos[o*3+2]); out.nor.push(n[0]/nl, n[1]/nl, n[2]/nl); out.uv.push(q.uv[o*2], q.uv[o*2+1]); out.col.push(...q.col); out.rm.push(...q.rm);
  }
  return out;
}
const cat = (l) => { const o = { pos: [], nor: [], uv: [], col: [], rm: [] }; for (const s of l) for (const k in o) for (const v of s[k]) o[k].push(v); return o; };
const move = (s, f) => { const o = { ...s, pos: s.pos.slice(), nor: s.nor.slice() }; for (let i = 0; i < o.pos.length; i += 3) { const p = f(o.pos[i], o.pos[i+1], o.pos[i+2]); o.pos[i] = p[0]; o.pos[i+1] = p[1]; o.pos[i+2] = p[2]; } return o; };

// ---- write one glb: a mesh per part, indexed, vertex colour, roughness/metal in _RM
const out = new Document(), buf = out.createBuffer(), scene = out.createScene();
let total = {};
function emit(name, s, painted) {
  const map = new Map(), idx = [], A = { pos: [], nor: [], uv: [], col: [], rm: [] };
  for (let i = 0; i < s.pos.length / 3; i++) {
    const p = s.pos.slice(i*3, i*3+3), n = s.nor.slice(i*3, i*3+3).map((v) => Math.round(v*127)), u = s.uv.slice(i*2, i*2+2), c = s.col.slice(i*3, i*3+3).map((v) => Math.round(Math.sqrt(v)*255)), r = s.rm.slice(i*3, i*3+3).map((v) => Math.round(v*255));
    const k = [p.map((v) => Math.round(v*1e4)), n, u.map((v) => Math.round(v*8192)), c, r].join();
    let j = map.get(k); if (j === undefined) { j = map.size; map.set(k, j); A.pos.push(...p); A.nor.push(...n, 0); A.uv.push(...u.map((v) => Math.round(Math.min(1, Math.max(0, v))*65535))); A.col.push(...c, 255); A.rm.push(...r, 0); }
    idx.push(j);
  }
  const acc = (arr, type, norm) => out.createAccessor().setBuffer(buf).setArray(arr).setType(type).setNormalized(!!norm);
  const pr = out.createPrimitive().setAttribute('POSITION', acc(Float32Array.from(A.pos), 'VEC3')).setAttribute('NORMAL', acc(Float32Array.from(A.nor.filter((_, i) => i % 4 < 3).map((v) => v / 127)), 'VEC3'))
    .setAttribute('TEXCOORD_0', acc(Uint16Array.from(A.uv), 'VEC2', true)).setIndices(acc(map.size < 65536 ? Uint16Array.from(idx) : Uint32Array.from(idx), 'SCALAR'));
  if (!painted) pr.setAttribute('COLOR_0', acc(Uint8Array.from(A.col), 'VEC4', true)).setAttribute('_RM', acc(Uint8Array.from(A.rm), 'VEC4', true));
  scene.addChild(out.createNode(name).setMesh(out.createMesh(name).addPrimitive(pr)));
  const l = name.split('_')[0]; total[l] = (total[l] || 0) + idx.length / 3; console.log(name.padEnd(14), idx.length / 3, 'tris', map.size, 'verts');
}

// tyre lettering lives in the texture; everything else points at a see-through spot of it
const CLEAR = [0.0005, 0.5];
const plain = (q) => (q.name === 'letter' ? q : { ...q, uv: new Float32Array(q.uv.length).map((_, i) => CLEAR[i % 2]) });

const WHEELS = { LF: [0.735, 0.343, 43.5 * 0.0254], RF: [-0.745, 0.343, 43.5 * 0.0254], LR: [0.660, 0.375, -43.5 * 0.0254], RR: [-0.8535, 0.424, -43.5 * 0.0254] };
const T = { // share of triangles kept and how far (m) a surface may move
  hi: { paint: [0.17, 0.0025], frame: [0.8, 0.002], other: [0.5, 0.002], tread: [0.30, 0.006], tyre: [0.16, 0.003], letter: [0.25, 0.002], rim: [0.35, 0.002], helmet: [0.22, 0.0015] },
  mid: { paint: [0.05, 0.010], frame: [0.42, 0.012], other: [0.14, 0.012], tread: [0, 0], tyre: [0.05, 0.012], letter: [0.045, 0.02], rim: [0.09, 0.012], helmet: [0.05, 0.01] },
  lo: { paint: [0.010, 0.05], frame: [0.2, 0.05], other: [0.02, 0.06], tread: [0, 0], tyre: [0.014, 0.05], letter: [0, 0], rim: [0.02, 0.04], helmet: [0.012, 0.03] },
};
const kind = (part, m) => part === 'helmet' ? 'helmet' : m === 'paint' ? 'paint' : m === 'frame' ? 'frame' : m === 'tread' ? 'tread' : m === 'letter' ? 'letter' : /rubber|shoulder/.test(m) ? 'tyre' : /^(LF|RF|LR|RR)$/.test(part) ? 'rim' : 'other';
const build = (part, lod, filt) => cat(parts[part].filter(filt || (() => true)).map((q) => { const [r, e] = T[lod][kind(part, q.name)]; if (!r) return null; const p = q.name === 'paint'; return soup(reduce(p ? (lod === 'hi' ? q : outside(q)) : plain(q), r, e, p || q.name === 'letter')); }).filter(Boolean));
// the panels have an inside face too; only the car you drive needs it
const outside = (q) => { const I = []; for (let t = 0; t < q.idx.length; t += 3) { const o = q.idx[t]; if (Math.hypot(q.uv[o*2] - 0.95, q.uv[o*2+1] - 0.89) > 0.02) I.push(q.idx[t], q.idx[t+1], q.idx[t+2]); } return { ...q, idx: Uint32Array.from(I) }; };
const notPaint = (q) => q.name !== 'paint';

// the steering wheel's frame at rest, from the pose table
const pb = fs.readFileSync(POSE), pn = pb.readInt32LE(0), pk = pb.readInt32LE(4), mid = (pn - 1) / 2, o0 = 16 + mid * pk * 48;
const S0 = Array.from({ length: 12 }, (_, i) => pb.readFloatLE(o0 + i * 4));
out.getRoot().setExtras({ wheels: WHEELS, steer: { pos: [S0[7], S0[11], S0[3]], tilt: Math.atan2(S0[2], S0[0]) }, helmet: { pos: [0, 1.262, -0.745], tilt: 4 * Math.PI / 180 }, source: 'Saturday Night Sprints car, exported from Blender' });

const statics = ['body', 'faxle', 'raxle', 'firewall', 'guard'];
for (const lod of ['hi', 'mid']) {
  emit(`${lod}_paint`, build('body', lod, (q) => q.name === 'paint'), true);
  emit(`${lod}_parts`, cat(statics.map((p) => build(p, lod, notPaint))));
  for (const w in WHEELS) emit(`${lod}_${w}`, build(w, lod));
  emit(`${lod}_helmet`, build('helmet', lod));
  emit(`${lod}_steer`, build('steer', lod));
}
{ // far away: paint, and everything else in one piece
  emit('lo_paint', build('body', 'lo', (q) => q.name === 'paint'), true);
  const all = ['body', 'faxle', 'raxle'].map((p) => build(p, 'lo', notPaint));
  for (const w in WHEELS) { const [x, y, z] = WHEELS[w]; all.push(move(build(w, 'lo'), (a, b, c) => [a + x, b + y, c + z])); }
  all.push(move(build('helmet', 'lo'), (a, b, c) => [a, b + 1.262, c - 0.745]));
  emit('lo_parts', cat(all));
}
console.log(total);
await out.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
io.registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/car.glb`, await io.writeBinary(out));
console.log('car.glb', fs.statSync(`${OUT}/car.glb`).size);
