// Fits the Saturday Night Sprints speedway around the phone game's Lincoln Park.
// The phone track is a bigger, rounder oval, and its shape is what the physics runs
// on, so the scenery moves to fit it and never the other way round.
import fs from 'node:fs';
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const lerp = (a, b, t) => a + (b - a) * t;

// ---- the real place: centreline + ground heights, from the PC game's track.bin
export function readSite(file, farMesh) {
  const b = fs.readFileSync(file); let o = 4;
  const f64 = () => { const v = b.readDoubleLE(o); o += 8; return v; }, i32 = () => { const v = b.readInt32LE(o); o += 4; return v; };
  const f32 = (n) => { const a = new Float32Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + n * 4)); o += n * 4; return a; };
  const L = f64(), x0 = f64(), y0 = f64(), step = f64(), nx = i32(), ny = i32(), nc = i32();
  const fine = f32(nx * ny), cl = f32(nc * 6);
  if (b.toString('latin1', o, o + 4) !== 'WIDE') throw new Error('track.bin'); o += 4;
  const wx0 = f64(), wy0 = f64(), ws = f64(), wn = i32(), wm = i32(), wide = f32(wn * wm);
  const bil = (g, X0, Y0, st, n, m, x, y) => { const u = clamp((x - X0) / st, 0, n - 1.001), v = clamp((y - Y0) / st, 0, m - 1.001), i = u | 0, j = v | 0, a = u - i, c = v - j; return lerp(lerp(g[i * m + j], g[i * m + j + 1], c), lerp(g[(i + 1) * m + j], g[(i + 1) * m + j + 1], c), a); };
  // far ground: a coarse grid filled from the far mesh's triangles
  const FS = 6, FN = 288, far = new Float32Array(FN * FN).fill(NaN);
  for (let t = 0; t < farMesh.length; t += 9) {
    const A = [farMesh[t], farMesh[t + 1], farMesh[t + 2]], B = [farMesh[t + 3], farMesh[t + 4], farMesh[t + 5]], C = [farMesh[t + 6], farMesh[t + 7], farMesh[t + 8]];
    const det = (B[2] - C[2]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[2] - C[2]); if (Math.abs(det) < 1e-9) continue;
    const g = (v) => (v + 860) / FS;
    for (let i = Math.max(0, Math.ceil(g(Math.min(A[0], B[0], C[0])))); i <= Math.min(FN - 1, g(Math.max(A[0], B[0], C[0]))); i++) for (let j = Math.max(0, Math.ceil(g(Math.min(A[2], B[2], C[2])))); j <= Math.min(FN - 1, g(Math.max(A[2], B[2], C[2]))); j++) {
      const x = i * FS - 860, z = j * FS - 860, a = ((B[2] - C[2]) * (x - C[0]) + (C[0] - B[0]) * (z - C[2])) / det, c = ((C[2] - A[2]) * (x - C[0]) + (A[0] - C[0]) * (z - C[2])) / det;
      if (a >= -1e-6 && c >= -1e-6 && a + c <= 1 + 1e-6) far[i * FN + j] = a * A[1] + c * B[1] + (1 - a - c) * C[1];
    }
  }
  const inWide = (x, z) => Math.abs(x) < 176 && Math.abs(z) < 176;
  for (let i = 0; i < FN; i++) for (let j = 0; j < FN; j++) if (!(far[i * FN + j] === far[i * FN + j])) { const x = i * FS - 860, z = j * FS - 860; far[i * FN + j] = inWide(x, z) ? bil(wide, wx0, wy0, ws, wn, wm, x, -z) : -1; }
  // z here is glTF z (= -y in the simulator)
  const ground = (x, z) => {
    const w = smooth(162, 176, Math.max(Math.abs(x), Math.abs(z)));
    const n = w < 1 ? bil(wide, wx0, wy0, ws, wn, wm, x, -z) : 0, f = w > 0 ? bil(far, -860, -860, FS, FN, FN, x, z) : 0;
    return n * (1 - w) + f * w;
  };
  const surface = (x, z) => bil(fine, x0, y0, step, nx, ny, x, -z);
  // centreline: travel along +x on the front stretch, turning toward -z
  const th = new Float64Array(nc + 1); let turn = 0, last = cl[2];
  for (let i = 0; i <= nc; i++) { const h = cl[(i % nc) * 6 + 2]; let d = h - last; if (d < -3) d += 2 * Math.PI; if (d > 3) d -= 2 * Math.PI; turn += d; last = h; th[i] = turn; }
  const at = (s) => { s = ((s % L) + L) % L; const f = s / L * nc, i = f | 0, t = f - i, a = i * 6, c = ((i + 1) % nc) * 6; const h = cl[2] + lerp(th[i], th[i + 1], t); return { x: lerp(cl[a], cl[c], t), z: -lerp(cl[a + 1], cl[c + 1], t), th: lerp(th[i], th[i + 1], t), nx: Math.sin(h), nz: Math.cos(h) }; };
  const toSd = (x, z) => {
    let best = 0, bd = 1e18; for (let i = 0; i < nc; i += 8) { const d = (x - cl[i * 6]) ** 2 + (z + cl[i * 6 + 1]) ** 2; if (d < bd) { bd = d; best = i; } }
    const b0 = best; for (let i = b0 - 8; i <= b0 + 8; i++) { const k = (i + nc) % nc, d = (x - cl[k * 6]) ** 2 + (z + cl[k * 6 + 1]) ** 2; if (d < bd) { bd = d; best = k; } }
    let s = best / nc * L; const p = at(s); s += (x - p.x) * p.nz + (z - p.z) * -p.nx; const q = at(s);
    return { s: ((s % L) + L) % L, d: (x - q.x) * q.nx + (z - q.z) * q.nz };
  };
  return { L, at, toSd, ground, surface, total: turn };
}

// ---- the mapping: real place -> phone track
export function makeWarp(site, track) {
  const ALPHA = 0.2, L1 = site.L, L2 = track.L, N = 2000, W = track.W;
  // walk both laps by "how far have we turned", with a little plain distance mixed in for the straights
  const th2 = new Float64Array(N + 1); { let last = 0; for (let i = 1; i <= N; i++) { const p = track.sample((i % N) / N * L2); let h = -Math.atan2(p.tz, p.tx); while (h < last - 1) h += 2 * Math.PI; while (h > last + 3) h -= 2 * Math.PI; th2[i] = Math.max(last, h); last = th2[i]; } }
  const phi1 = new Float64Array(N + 1), phi2 = new Float64Array(N + 1);
  for (let i = 0; i <= N; i++) { phi1[i] = (i === N ? site.total : site.at(i / N * L1).th) / site.total * (1 - ALPHA) + ALPHA * i / N; phi2[i] = th2[i] / (2 * Math.PI) * (1 - ALPHA) + ALPHA * i / N; }
  phi1[N] = phi2[N] = 1;
  const inv = (P, v) => { let a = 0, b = N; while (b - a > 1) { const m = (a + b) >> 1; if (P[m] <= v) a = m; else b = m; } const w = P[b] - P[a]; return (a + (w > 1e-12 ? (v - P[a]) / w : 0)) / N; };
  const val = (P, t) => { t = ((t % 1) + 1) % 1; const f = t * N, i = Math.min(N - 1, f | 0); return lerp(P[i], P[i + 1], f - i); };
  const s2 = (s) => inv(phi2, val(phi1, s / L1)) * L2, s1 = (q) => inv(phi1, val(phi2, q / L2)) * L1;
  // sideways: line the real walls, posts and boards up with where the phone game stops a car
  const band = (q, a, b, c, d) => smooth(a, b, q) * (1 - smooth(c, d, q));
  const zone = (q) => { q = ((q % L2) + L2) % L2; return { front: 1 - smooth(56, 72, q) + smooth(430, 446, q), back: band(q, 193, 207, 285, 301), flat: band(q, 283, 300, 430, 446) }; };
  const out = (q, d) => { const z = zone(q); return d <= 9 ? d * (W / 2) / 9 : d + W / 2 - 9 - z.front * 0.5 * smooth(9, 9.8, d) + z.back * 2.4 * smooth(9, 15, d) + z.flat * 13 * smooth(10, 21, d); };
  const outInv = (q, D) => { if (D <= W / 2) return D * 9 / (W / 2); let a = 9, b = D + 3; for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (out(q, m) < D) a = m; else b = m; } return (a + b) / 2; };
  const IN = -1.2; // things on the infield edge clear the phone track's clay berm
  const inn = (d) => (d >= -9 ? d * (W / 2) / 9 : d + 9 - W / 2 + IN * smooth(9, 10, -d));
  const p = {};
  const map = (x, z) => {
    const { s, d } = site.toSd(x, z), q = s2(s), D = d >= 0 ? out(q, d) : inn(d); track.pos(q, D, p);
    const w = smooth(13, 29, -d); return { x: lerp(p.x, x * 1.25, w), z: lerp(p.z, z * 1.4, w), s: q, d: D, sd: d };
  };
  // the other way (used for the ground mesh): walk back to the spot that lands on (X, Z)
  const back = (X, Z) => { let x = X / 1.25, z = Z / 1.4; for (let i = 0; i < 60; i++) { const m = map(x, z); x -= (m.x - X) * 0.6; z -= (m.z - Z) * 0.6; } return { x, z }; };

  // ---- heights
  const M = 503, edge = (sg, dd, y) => { const a = []; for (let i = 0; i < M; i++) { const q = i / M * L2, c = site.at(s1(q)), d = dd(q), x = c.x + c.nx * d, z = c.z + c.nz * d; a.push(y(q) - site.surface(x, z)); } const o = a.map((_, i) => { let t = 0, w = 0; for (let k = -8; k <= 8; k++) { const g = Math.exp(-k * k / 24); t += g * a[(i + k + M) % M]; w += g; } return t / w; }); return (q) => { const f = (((q % L2) + L2) % L2) / L2 * M, i = f | 0; return lerp(o[i % M], o[(i + 1) % M], f - i); }; };
  const offOut = edge(1, () => 9, (q) => W * Math.tan(track.sample(q).bank)), offIn = edge(-1, () => -10.5, () => -0.12);
  let C = 0; for (let i = 0; i < 200; i++) C += offIn(i / 200 * L2) / 200;
  // how much to raise the real ground at a phone spot (s, d)
  const lift = (q, D) => (D >= 0 ? lerp(offOut(q), C, smooth(2, 45, D - W / 2)) : lerp(offIn(q), C, smooth(3, 24, -D - W / 2)));
  const real = (x, z, sd) => (Math.abs(sd) < 13 ? lerp(site.surface(x, z), site.ground(x, z), smooth(11, 13, Math.abs(sd))) : site.ground(x, z));
  return { map, back, s1, s2, out, outInv, zone, lift, real, C };
}
