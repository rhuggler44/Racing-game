// Turns the Saturday Night Sprints speedway (venue.glb, made in Blender) into the
// phone game's Lincoln Park scenery: fitted around the phone track (warp.mjs), far
// fewer triangles, few draw calls.
// usage: node build-venue.mjs <Racing-game dir> <lps-sim/game/venue dir> <out dir>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import { readSite, makeWarp, smooth, lerp } from './warp.mjs';
const [,, GAME, SRC, OUT] = process.argv;
await MeshoptSimplifier.ready; await MeshoptEncoder.ready;
const { buildTrack, LINCOLN_PARK, BERM_OUT } = await import(pathToFileURL(path.join(GAME, 'js/track.js')));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(`${SRC}/venue.glb`);

// ---- read the meshes (they all sit at the origin)
const src = {};
for (const n of doc.getRoot().listNodes()) {
  if (!n.getMesh()) continue;
  for (const p of n.getMesh().listPrimitives()) {
    const P = p.getAttribute('POSITION').getArray(), U = p.getAttribute('TEXCOORD_0')?.getArray(), I = p.getIndices().getArray(), mt = p.getMaterial();
    (src[n.getName()] ||= []).push({ mat: mt.getName().split('.')[0], col: mt.getBaseColorFactor().slice(0, 3), tex: !!mt.getBaseColorTexture(), pos: Float32Array.from(P), uv: U ? Float32Array.from(U) : new Float32Array(P.length / 3 * 2), idx: Uint32Array.from(I) });
  }
}
const far = src.far[0], ft = new Float32Array(far.idx.length * 3); far.idx.forEach((v, i) => { for (let k = 0; k < 3; k++) ft[i * 3 + k] = far.pos[v * 3 + k]; });
const site = readSite(`${SRC}/track.bin`, ft), track = buildTrack(LINCOLN_PARK), W = track.W, warp = makeWarp(site, track);
fs.mkdirSync(OUT, { recursive: true });

// ---- the ground: rings around the phone track, out to the horizon and in to the
// middle of the infield. The game builds its ground mesh from this and also uses
// it to keep cars on the ground when they leave the track.
const NS = 252;
const EO = [0, 0.3, 0.7, 1.3, 2, 3, 4, 5, 6.5, 8, 9.5, 11.5, 14, 17, 20, 23, 26, 29, 33, 38, 45, 54, 65, 80, 98, 120, 150, 190, 240, 310, 410, 560, 850];
const EI = [BERM_OUT, 2.6, 3.6, 5, 7, 9.5, 12.5, 16];      // then T steps on in to the middle
const TI = [0.2, 0.4, 0.6, 0.8, 1];
const G = [];  // x z of the real spot, height, per node
const p = {};
const node = (X, Z, h, x, z) => G.push(X, Z, h, x, z);
const outside = (q, e) => { const D = W / 2 + e, d = warp.outInv(q, D), c = site.at(warp.s1(q)), x = c.x + c.nx * d, z = c.z + c.nz * d; return { x, z, h: warp.real(x, z, d) + warp.lift(q, D) }; };
const inside = (X, Z) => { const b = warp.back(X, Z), t = site.toSd(b.x, b.z), k = track.project(X, Z); return { ...b, h: warp.real(b.x, b.z, t.d) + warp.lift(k.s, Math.min(-1, k.d)) }; };
for (let i = 0; i < NS; i++) {
  const q = i / NS * track.L, h0 = W * Math.tan(track.sample(q).bank);
  for (const e of EO) { const o = outside(q, e); track.pos(q, W / 2 + e, p); node(p.x, p.z, lerp(h0 - 0.02, o.h, smooth(0, 0.7, e)), o.x, o.z); }
}
const zi = track.straightHalf || LINCOLN_PARK.straight / 2;
for (let i = 0; i < NS; i++) {
  const q = i / NS * track.L; let X, Z;
  for (const e of EI) { track.pos(q, -W / 2 - e, p); X = p.x; Z = p.z; const o = inside(X, Z); node(X, Z, lerp(-0.12, o.h, smooth(BERM_OUT, 5, e)), o.x, o.z); }
  const cx = Math.max(-zi, Math.min(zi, X)), x0 = X, z0 = Z;
  for (const t of TI) { X = lerp(x0, cx, t); Z = lerp(z0, 0, t); const o = inside(X, Z); node(X, Z, o.h, o.x, o.z); }
}
fs.writeFileSync(`${OUT}/ground.bin`, Buffer.from(Float32Array.from(G).buffer));
const head = { ns: NS, out: EO, in: EI, mid: TI };

// ---- moving things: bendy things follow the track, solid things move in one piece
const place = (x, z) => { const m = warp.map(x, z); return { x: m.x, z: m.z, dy: warp.lift(m.s, m.sd >= 0 ? Math.max(W / 2, m.d) : Math.min(m.d, -W / 2 - BERM_OUT)), m }; };
const bend = (q) => { const o = q.pos.slice(); for (let i = 0; i < o.length; i += 3) { const r = place(o[i], o[i + 2]); o[i] = r.x; o[i + 1] += r.dy; o[i + 2] = r.z; } return { ...q, pos: o }; };
function clusters(prims, gap = 0.6) { // pieces that touch (or nearly) belong together
  const boxes = [];
  prims.forEach((q, qi) => {
    const n = q.pos.length / 3, par = Int32Array.from({ length: n }, (_, i) => i), find = (a) => { while (par[a] !== a) a = par[a] = par[par[a]]; return a; };
    const at = new Map(); for (let i = 0; i < n; i++) { const k = `${Math.round(q.pos[i*3]*500)},${Math.round(q.pos[i*3+1]*500)},${Math.round(q.pos[i*3+2]*500)}`; if (at.has(k)) par[find(i)] = find(at.get(k)); else at.set(k, i); }
    for (let t = 0; t < q.idx.length; t += 3) { par[find(q.idx[t])] = find(q.idx[t+1]); par[find(q.idx[t+1])] = find(q.idx[t+2]); }
    const by = new Map(); for (let i = 0; i < n; i++) { const r = find(i); let b = by.get(r); if (!b) { by.set(r, b = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9, v: [] }); boxes.push(b); } b.x0 = Math.min(b.x0, q.pos[i*3]); b.x1 = Math.max(b.x1, q.pos[i*3]); b.z0 = Math.min(b.z0, q.pos[i*3+2]); b.z1 = Math.max(b.z1, q.pos[i*3+2]); b.v.push(qi, i); }
  });
  let go = true; while (go) { go = false; for (let i = 0; i < boxes.length; i++) for (let j = boxes.length - 1; j > i; j--) { const a = boxes[i], b = boxes[j]; if (a.x0 - gap < b.x1 && b.x0 - gap < a.x1 && a.z0 - gap < b.z1 && b.z0 - gap < a.z1) { a.x0 = Math.min(a.x0, b.x0); a.x1 = Math.max(a.x1, b.x1); a.z0 = Math.min(a.z0, b.z0); a.z1 = Math.max(a.z1, b.z1); for (const v of b.v) a.v.push(v); boxes.splice(j, 1); go = true; } } }
  return boxes;
}
function rigid(prims, gap, label) {
  const out = prims.map((q) => ({ ...q, pos: q.pos.slice() })), cl = clusters(prims, gap);
  for (const b of cl) {
    // stand it on the spot where its feet are
    let lo = 1e9; for (let i = 0; i < b.v.length; i += 2) lo = Math.min(lo, prims[b.v[i]].pos[b.v[i+1]*3+1]);
    let x = 0, z = 0, n = 0; for (let i = 0; i < b.v.length; i += 2) { const P = prims[b.v[i]].pos, k = b.v[i+1]*3; if (P[k+1] < lo + 1) { x += P[k]; z += P[k+2]; n++; } }
    x /= n; z /= n; const r = place(x, z);
    if (label) console.log('  ', label, `(${x.toFixed(1)}, ${z.toFixed(1)}) d ${r.m.sd.toFixed(1)} -> (${r.x.toFixed(1)}, ${r.z.toFixed(1)}) s ${r.m.s.toFixed(0)} d ${r.m.d.toFixed(1)}`);
    for (let i = 0; i < b.v.length; i += 2) { const P = out[b.v[i]].pos, k = b.v[i+1]*3; P[k] += r.x - x; P[k+1] += r.dy; P[k+2] += r.z - z; }
  }
  return out;
}

// ---- fewer triangles
function weld(q, useUv) {
  const map = new Map(), rem = new Uint32Array(q.pos.length / 3), P = [], U = [];
  for (let i = 0; i < rem.length; i++) { let k = `${Math.round(q.pos[i*3]*2e3)},${Math.round(q.pos[i*3+1]*2e3)},${Math.round(q.pos[i*3+2]*2e3)}`; if (useUv) k += `,${Math.round(q.uv[i*2]*4096)},${Math.round(q.uv[i*2+1]*4096)}`; let j = map.get(k); if (j === undefined) { j = P.length / 3; map.set(k, j); P.push(q.pos[i*3], q.pos[i*3+1], q.pos[i*3+2]); U.push(q.uv[i*2], q.uv[i*2+1]); } rem[i] = j; }
  const I = []; for (let t = 0; t < q.idx.length; t += 3) { const a = rem[q.idx[t]], b = rem[q.idx[t+1]], c = rem[q.idx[t+2]]; if (a !== b && b !== c && a !== c) I.push(a, b, c); }
  return { ...q, pos: Float32Array.from(P), uv: Float32Array.from(U), idx: Uint32Array.from(I) };
}
const reduce = (q, ratio, err) => { const w = weld(q, q.tex); if (ratio >= 1) return w; const [idx] = MeshoptSimplifier.simplify(w.idx, w.pos, 3, Math.max(3, Math.floor(q.idx.length / 3 * ratio) * 3), err, ['ErrorAbsolute', 'Prune']); return { ...w, idx }; };
function soup(q, deg = 40) { // corners with smooth normals, split at hard edges
  const T = q.idx.length / 3, fn = [], at = new Map(), cs = Math.cos(deg * Math.PI / 180), P = q.pos, o = { pos: [], nor: [], uv: [], col: [] };
  for (let t = 0; t < T; t++) { const a = q.idx[t*3]*3, b = q.idx[t*3+1]*3, c = q.idx[t*3+2]*3, ux = P[b]-P[a], uy = P[b+1]-P[a+1], uz = P[b+2]-P[a+2], vx = P[c]-P[a], vy = P[c+1]-P[a+1], vz = P[c+2]-P[a+2]; fn.push([uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx]); for (let k = 0; k < 3; k++) { const v = q.idx[t*3+k]; let l = at.get(v); if (!l) at.set(v, l = []); l.push(t); } }
  for (let i = 0; i < q.idx.length; i++) { const f = fn[(i / 3) | 0], fl = Math.hypot(...f) || 1, n = [0, 0, 0]; for (const t of at.get(q.idx[i])) { const g = fn[t], gl = Math.hypot(...g) || 1; if ((f[0]*g[0]+f[1]*g[1]+f[2]*g[2]) / (fl*gl) > cs) for (let k = 0; k < 3; k++) n[k] += g[k]; } const nl = Math.hypot(...n) || 1, v = q.idx[i]; o.pos.push(P[v*3], P[v*3+1], P[v*3+2]); o.nor.push(n[0]/nl, n[1]/nl, n[2]/nl); o.uv.push(q.uv[v*2], q.uv[v*2+1]); o.col.push(...q.col, q.flag || 0); }
  return o;
}

// ---- which mesh does what. keep = share of triangles, err = how far (m) a surface may move
const PLAN = {
  wall: { bend: 1, keep: 0.6, err: 0.03 }, wallgrass: { bend: 1, keep: 0.5, err: 0.05, col: [0.075, 0.095, 0.03] },
  backposts: { bend: 1, keep: 0.35, err: 0.035, cut: (s) => s > 303 || s < 190 }, boardfence: { bend: 1, keep: 0.6, err: 0.03 }, billboards: { bend: 1, keep: 1 }, pitfence_posts: { bend: 1, keep: 0.5, err: 0.03 },
  railfence: { bend: 1, keep: 0.42, err: 0.05 }, stand: { bend: 1, keep: 0.9, err: 0.02 }, utility: { bend: 1, keep: 0.4, err: 0.04 },
  buildings: { gap: 2, keep: 1, with: ['signs'] }, flagstand: { gap: 5, keep: 1, with: ['flagcheck'] }, startsign: { gap: 6, keep: 0.8, err: 0.01 },
  MTyres: { gap: 0.2, keep: 0.07, err: 0.03 }, pits: { gap: 0.9, keep: 0.75, err: 0.03 }, poles: { gap: 1.5, keep: 0.33, err: 0.05 }, trucks: { gap: 0.5, keep: 0.5, err: 0.02 },
};
const groups = {}, stats = {}, push = (g, s) => { const o = (groups[g] ||= { pos: [], nor: [], uv: [], col: [] }); for (const k in o) for (const v of s[k]) o[k].push(v); };
const lampPts = [];
for (const [name, pl] of Object.entries(PLAN)) {
  let prims = [...src[name], ...(pl.with || []).flatMap((n) => src[n])];
  prims = pl.bend ? prims.map(bend) : rigid(prims, pl.gap, process.env.LOG && name);
  for (let q of prims) {
    if (pl.cut) { const I = []; for (let t = 0; t < q.idx.length; t += 3) { const v = q.idx[t]*3, k = track.project(q.pos[v], q.pos[v+2]).s; if (!pl.cut(k)) I.push(q.idx[t], q.idx[t+1], q.idx[t+2]); } q = { ...q, idx: Uint32Array.from(I) }; }
    const r = reduce(q, q.tex ? 1 : pl.keep, pl.err || 0.01);
    if (pl.col) r.col = pl.col;
    if (name === 'buildings' && q.mat === 'glassd') r.flag = 1; // windows light up at night
    const g = q.tex ? q.mat : q.mat === 'lamp' ? 'lamp' : 'props';
    if (g === 'lamp') for (const b of clusters([q], 2.5)) { let y = 0; for (let i = 0; i < b.v.length; i += 2) y += q.pos[b.v[i+1]*3+1]; lampPts.push([(b.x0+b.x1)/2, y / (b.v.length / 2), (b.z0+b.z1)/2].map((v) => +v.toFixed(2))); }
    push(g, soup(r)); stats[name] = (stats[name] || 0) + r.idx.length / 3;
  }
}
{ // the woods on the skyline, pulled in close enough to draw
  const q = src.horizon[0], o = q.pos.slice();
  for (let i = 0; i < o.length; i += 3) { const r = Math.hypot(o[i], o[i+2]), t = (840 + (r - 840) * 0.1) / r; o[i] *= t; o[i+2] *= t; o[i+1] = r < 850 ? -20 : o[i+1] * t + 3; }
  push('skyline', soup(weld({ ...q, pos: o })));
}
console.log(stats, 'lamps', lampPts.length);

// ---- write the scenery
const out = new Document(), buf = out.createBuffer(), scene = out.createScene();
out.getRoot().setExtras({ ground: head, lamps: lampPts, source: 'Saturday Night Sprints speedway, exported from Blender' });
let sum = 0;
function emit(name, s, uvs) {
  const map = new Map(), idx = [], A = { pos: [], nor: [], uv: [], col: [] };
  for (let i = 0; i < s.pos.length / 3; i++) {
    const P = [0, 1, 2].map((k) => s.pos[i*3+k]), n = [0, 1, 2].map((k) => Math.round(s.nor[i*3+k]*63)), u = [s.uv[i*2], s.uv[i*2+1]], c = [0, 1, 2].map((k) => Math.round(Math.sqrt(Math.max(0, s.col[i*4+k]))*255)); c.push(Math.round(s.col[i*4+3]*255));
    const k = [P.map((v) => Math.round(v*1e3)), n, uvs ? u.map((v) => Math.round(v*4096)) : 0, c].join(); let j = map.get(k);
    if (j === undefined) { j = map.size; map.set(k, j); A.pos.push(...P); A.nor.push(...n.map((v) => v / 63)); A.uv.push(...u); A.col.push(...c); } idx.push(j);
  }
  const acc = (arr, type, norm) => out.createAccessor().setBuffer(buf).setArray(arr).setType(type).setNormalized(!!norm);
  const pr = out.createPrimitive().setAttribute('POSITION', acc(Float32Array.from(A.pos), 'VEC3')).setAttribute('NORMAL', acc(Float32Array.from(A.nor), 'VEC3')).setIndices(acc(map.size < 65536 ? Uint16Array.from(idx) : Uint32Array.from(idx), 'SCALAR'));
  if (uvs) pr.setAttribute('TEXCOORD_0', acc(Float32Array.from(A.uv), 'VEC2')); else pr.setAttribute('COLOR_0', acc(Uint8Array.from(A.col), 'VEC4', true));
  scene.addChild(out.createNode(name).setMesh(out.createMesh(name).addPrimitive(pr))); sum += idx.length / 3; console.log(name.padEnd(10), idx.length / 3, 'tris', map.size, 'verts');
}
const TEX = new Set(['boards', 'sign', 'isign', 'feather', 'fslogo']);
for (const [g, s] of Object.entries(groups)) emit(g, s, TEX.has(g));

// ---- people in the stands: 14 poses, cut down, body part in the first texture coordinate
const cd = await io.read(`${SRC}/crowd.glb`);
for (const n of cd.getRoot().listNodes()) {
  if (!n.getMesh()) continue; const pr = n.getMesh().listPrimitives()[0], uv = Float32Array.from(pr.getAttribute('TEXCOORD_0').getArray()), pos = Float32Array.from(pr.getAttribute('POSITION').getArray()), I = pr.getIndices().getArray();
  const parts = {}; for (let t = 0; t < I.length; t += 3) (parts[Math.min(5, Math.floor(uv[I[t]*2] * 6))] ||= []).push(I[t], I[t+1], I[t+2]);
  const all = { pos: [], nor: [], uv: [], col: [] };
  for (const [k, idx] of Object.entries(parts)) { const w = reduce({ pos, uv, idx: Uint32Array.from(idx), col: [1, 1, 1], tex: false }, 0.24, 0.12); const s = soup(w, 80); for (let i = 0; i < s.pos.length / 3; i++) { s.uv[i*2] = (+k + 0.5) / 6; s.uv[i*2+1] = 0.5; } for (const m in all) all[m].push(...s[m]); }
  emit(n.getName(), all, true);
}
console.log('tris', sum);
await out.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 16 }));
fs.writeFileSync(`${OUT}/venue.glb`, await io.writeBinary(out));

// ---- who sits where, and the trees (shuffled, so slower phones can draw just the first part of the list)
let seed = 11; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const f32 = (f) => { const b = fs.readFileSync(`${SRC}/${f}`); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const cb = f32('crowd.bin'), people = []; for (let i = 0; i < cb.length; i += 6) { const r = place(cb[i], -cb[i+1]); people.push([r.x, cb[i+2] + r.dy, r.z, cb[i+3], cb[i+4], cb[i+5]]); }
fs.writeFileSync(`${OUT}/crowd.bin`, Buffer.from(Float32Array.from(shuffle(people).flat()).buffer));
const sizes = fs.readFileSync(`${SRC}/tree_sizes.txt`, 'utf8').trim().split(/\s+/).map(Number), tb = f32('trees.bin'), trees = [];
let near = 0;
for (let i = 0; i < tb.length; i += 5) {
  const r = place(tb[i], -tb[i+1]), e = r.m.d - W / 2, R = Math.hypot(r.x, r.z); if (r.m.d < 0 || e < 30) { near++; continue; }
  trees.push([r.x, tb[i+2] + r.dy - 0.1, r.z, sizes[tb[i+4]] * tb[i+3], tb[i+4], R]);
}
// the front rows of the woods hide the rest, so keep those and thin out what's behind
trees.sort((a, b) => a[5] - b[5]); const cell = new Map(), keep = [];
for (const t of trees) { const a = Math.floor((Math.atan2(t[2], t[0]) / Math.PI + 1) * 180), n = cell.get(a) || 0; if (n < 12) { cell.set(a, n + 1); keep.push(t.slice(0, 5)); } }
fs.writeFileSync(`${OUT}/trees.bin`, Buffer.from(Float32Array.from(shuffle(keep).flat()).buffer));
console.log('people', people.length, 'trees', trees.length, 'kept', keep.length, 'too close', near);
for (const f of fs.readdirSync(OUT)) console.log(f, fs.statSync(`${OUT}/${f}`).size);
