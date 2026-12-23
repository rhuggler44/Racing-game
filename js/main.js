import * as THREE from 'three';
import { buildTrack, Surface, PREPS, TRACKS, LINCOLN_PARK } from './track.js';
import { Session } from './session.js';
import { RaceNight } from './night.js';
import { DRIVERS, PLAYER, HUGGLER44 } from './drivers.js';
import { Input } from './input.js';
import { Sound } from './audio.js';
import { makeTrackScene } from './render/snsTrack.js';
import { buildSprintCar, poseCar } from './render/carModel.js';
import { lodCar } from './render/snsCar.js';
import { Dust } from './render/effects.js';
import { Recorder, Reel, tvCameras } from './replay.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

// ---------------- settings ----------------
const DEFAULTS = {
  controls: 'tilt', tiltRange: 25, invert: false, assists: true, handling: 'easy', pedals: 'slider', camera: 'chase', quality: 'high', volume: 0.9, soundMode: 'game', driver: '44',
  laps: 25, field: 22, difficulty: 'pro', track: 'lincoln-park', startPos: 'random', prep: 'dialed', hotPrep: 'dialed', time: 'night',
};
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};
const settings = { ...DEFAULTS, ...store.get('lps.settings', {}) };
const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
if (!isTouch && !store.get('lps.settings', null)) settings.controls = 'touch';
const saveSettings = () => store.set('lps.settings', settings);

// ---------------- renderer ----------------
const canvasEl = $('game');
const renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#070a14');
scene.fog = new THREE.Fog('#0b0f1c', 140, 650);
const camera = new THREE.PerspectiveCamera(62, 1, 0.05, 2000);
const hemi = new THREE.HemisphereLight('#c9d6ff', '#3b2a1c', 0.9);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff3dc', 1.7);
sun.position.set(40, 120, 30);
scene.add(sun);
scene.add(sun.target);
// shadows only around the player's car, so they stay cheap
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 300 });
sun.shadow.bias = -0.0008;
sun.shadow.normalBias = 0.02;
const sunOffset = new THREE.Vector3(40, 120, 30);
const ambient = new THREE.AmbientLight('#ffffff', 0.25);
scene.add(ambient);
// what shiny parts of the cars reflect: a simple sky over dirt, with the light towers at night
const envs = {};
function environment(day) {
  if (envs[day]) return envs[day];
  const s = new THREE.Scene(), g = new THREE.SphereGeometry(50, 32, 20), p = g.attributes.position, col = [], c = new THREE.Color();
  const top = new THREE.Color(day ? '#5f8fcf' : '#05070f'), low = new THREE.Color(day ? '#dfe8ee' : '#232a40'), dirt = new THREE.Color(day ? '#6b4a33' : '#2e1f16');
  for (let i = 0; i < p.count; i++) { const y = p.getY(i) / 50; if (y < -0.02) c.copy(dirt); else c.copy(low).lerp(top, Math.pow(Math.max(0, y), 0.6)); col.push(c.r, c.g, c.b); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  s.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const lamp = (x, y, z, r, k) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k * 0.95, k * 0.85) })); m.position.set(x, y, z); s.add(m); };
  if (day) lamp(-20, 28, 32, 4, 18); else for (let i = 0; i < 6; i++) { const a = i * 1.047 + 0.3; lamp(Math.cos(a) * 40, 20, Math.sin(a) * 40, 2.6, 30); }
  const gen = new THREE.PMREMGenerator(renderer);
  envs[day] = gen.fromScene(s, 0.02).texture;
  gen.dispose();
  return envs[day];
}
function applyTime() {
  if (!trackScene) return;
  const day = settings.time === 'day';
  trackScene.setTime(settings.time);
  scene.environment = environment(day);
  scene.environmentIntensity = day ? 0.7 : 0.6;
  const k = trackScene.look && trackScene.look(day);
  if (k) { // Lincoln Park: the Saturday Night Sprints light
    scene.background.set(k.bg); scene.fog.color.set(k.fog); scene.fog.near = k.near; scene.fog.far = k.far;
    hemi.color.set(k.hemi[0]); hemi.groundColor.set(k.hemi[1]); hemi.intensity = k.hemi[2];
    sun.color.set(k.sun[0]); sun.intensity = k.sun[1]; sunOffset.set(...k.sunAt); ambient.intensity = k.ambient;
    renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = k.exposure;
    return;
  }
  scene.background.set(day ? '#9cc4ea' : '#070a14');
  scene.fog.color.set(day ? '#b9d3ea' : '#0b0f1c');
  scene.fog.near = day ? 220 : 140; scene.fog.far = day ? 1100 : 650;
  hemi.color.set(day ? '#dcebff' : '#c9d6ff'); hemi.intensity = day ? 1.1 : 0.9;
  sun.intensity = day ? 2.6 : 1.7; sunOffset.set(day ? 120 : 40, day ? 160 : 120, day ? -60 : 30);
  ambient.intensity = day ? 0.35 : 0.25;
}

let sharp = 1; // drops a little if the phone can't keep up (see keepUp)
function applyQuality() {
  const dpr = window.devicePixelRatio || 1;
  sun.castShadow = settings.quality !== 'low';
  renderer.setPixelRatio((settings.quality === 'low' ? Math.min(dpr, 1.25) : Math.min(dpr, 2)) * sharp);
}
// a slow phone draws fewer pixels instead of dropping frames
const pace = { t: 0, n: 0, was: 0, done: false };
function keepUp(ms) {
  if (pace.done || ms > 250) return; // just came back from another app, or loading
  pace.t += ms; pace.n++;
  if (pace.t < 2500) return;
  const avg = pace.t / pace.n; pace.t = pace.n = 0;
  if (pace.was && avg > pace.was * 0.94) { // that didn't help (low power mode caps the frame rate): put it back
    sharp /= 0.85; pace.done = true; resize();
  } else if (avg > 21 && sharp > 0.6) { pace.was = avg; sharp *= 0.85; resize(); } else pace.was = 0;
}
function resize() {
  applyQuality();
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  dust.setViewport(h * renderer.getPixelRatio());
  checkOrientation();
}

// ---------------- world ----------------
const TRACK_DEF = TRACKS[settings.track] || LINCOLN_PARK;
const track = buildTrack(TRACK_DEF);
// best laps are saved per track (Lincoln Park keeps its original keys)
const bestKey = (prep) => (TRACK_DEF.id === 'lincoln-park' ? `lps.best.${prep}` : `${TRACK_DEF.id}.best.${prep}`);
const recordText = TRACK_DEF.recordLap ? `Track record ${TRACK_DEF.recordLap.toFixed(3)}s` : '';
{
  // menu / loading text for the chosen track
  const [first, ...rest] = TRACK_DEF.name.split(' ');
  document.querySelector('#menu h1').innerHTML = `${first}${rest.length ? ' ' + rest.slice(0, -1).join(' ') : ''}<br>${rest.slice(-1)[0] || ''}`;
  document.querySelector('#menu .sub').textContent = `${TRACK_DEF.location} · ${TRACK_DEF.lengthLabel} clay oval`;
  $('loading-title').textContent = `Loading ${TRACK_DEF.name}…`;
}
const surface = new Surface(track, settings.prep);
let trackScene = null; // the scenery loads while the menu is already up
const trackReady = makeTrackScene(track, surface, settings.quality).then((t) => { trackScene = t; scene.add(t.group); applyTime(); });
const dust = new Dust(settings.quality === 'low' ? 500 : 900);
scene.add(dust.points);

const input = new Input(settings);
input.bindPedals($('pedal-gas'), $('pedal-brake'), $('steer-zone'));
const sound = new Sound();
sound.mode = settings.soundMode;
sound.setVolume(settings.volume);
// iPhone can pause web audio (calls, Siri, notifications); the next tap restarts it
['touchend', 'click'].forEach((ev) => document.addEventListener(ev, () => sound.wake(), { passive: true }));

let playerMesh = null;
const aiMeshes = new Map(); // driver -> mesh
let session = null;
let paused = true;
let state = 'menu';
let camMode = settings.camera;
let lastSessionOpts = null;
let recorder = null, reel = null, lastReel = [];
const tvCams = tvCameras(track);

// ---------------- who you're driving ----------------
// settings.driver = a car number. #44 is you in the RACO car; pick anyone else
// and you drive their car while the #44 races as an AI car.
function chosen() {
  const drv = settings.driver !== '44' && DRIVERS.find((d) => d.number === settings.driver);
  if (!drv) return { me: PLAYER, field: DRIVERS };
  if (!chosen.cache || chosen.cache.drv !== drv) {
    chosen.cache = { drv, me: { ...drv, isPlayer: true }, field: [HUGGLER44, ...DRIVERS.filter((d) => d !== drv)] };
  }
  return chosen.cache;
}

// ---------------- car meshes ----------------
let playerMeshFor = null;
async function ensureCars(drivers) {
  const { me } = chosen();
  if (playerMesh && playerMeshFor !== me) { scene.remove(playerMesh); playerMesh = null; }
  if (!playerMesh) { playerMesh = await buildSprintCar(me); playerMeshFor = me; scene.add(playerMesh); }
  const need = drivers.filter((d) => !aiMeshes.has(d));
  const built = await Promise.all(need.map((d) => buildSprintCar(d)));
  need.forEach((d, i) => { aiMeshes.set(d, built[i]); scene.add(built[i]); });
  for (const [d, m] of aiMeshes) m.visible = drivers.includes(d);
}

const _up = new THREE.Vector3(), _f = new THREE.Vector3(), _l = new THREE.Vector3(), _m = new THREE.Matrix4();
const _sm = {};
function placeCar(mesh, x, z, heading, s, d, roll = 0) {
  const W = track.W;
  const onTrack = d > -W / 2 && d < W / 2 + 0.5;
  const sm = track.sample(s, _sm);
  const out = d - W / 2, slope = out > 0 && trackScene.groundY; // off the outside: lean with the ground
  const b = slope ? lerp(sm.bank, Math.atan2(trackScene.groundY(s, d + 0.9) - groundAt(s, d - 0.9), 1.8), Math.min(1, out)) : onTrack ? sm.bank : 0;
  _up.set(-sm.nx * Math.sin(b), Math.cos(b), -sm.nz * Math.sin(b)).normalize();
  _f.set(Math.cos(heading), 0, Math.sin(heading));
  _l.crossVectors(_up, _f).normalize();
  _f.crossVectors(_l, _up).normalize();
  if (roll) { _up.applyAxisAngle(_f, roll); _l.crossVectors(_up, _f).normalize(); }
  _m.makeBasis(_l, _up, _f);
  mesh.quaternion.setFromRotationMatrix(_m);
  mesh.position.set(x, groundAt(s, d), z);
}
// where a car sits: on the racing surface, or on the drawn ground once it's off the outside edge
function groundAt(s, d) {
  const W2 = track.W / 2;
  return d > W2 && trackScene.groundY ? trackScene.groundY(s, d) : track.height(s, Math.min(d, W2), surface);
}

// ---------------- session control ----------------
// ev (race night): { kind: 'qual' | 'race', laps, grid, surfaceLaps }
async function startSession(mode, ev = null) {
  state = 'loading';
  show('loading');
  if (ev) mode = ev.kind;
  const isRace = mode === 'race';
  const prep = ev ? settings.prep : isRace ? settings.prep : settings.hotPrep;
  if (!ev || ev.kind === 'qual') surface.setPrep(prep); // a night keeps one surface all night
  const { me, field } = chosen();
  const drivers = ev && ev.grid ? ev.grid.filter((e) => !e.isPlayer).map((e) => e.driver) : isRace ? field.slice(0, settings.field - 1) : [];
  await Promise.all([ensureCars(drivers), trackReady]);
  session = new Session({
    track, surface, mode, laps: ev ? ev.laps : settings.laps, fieldSize: settings.field, difficulty: settings.difficulty,
    startPos: settings.startPos, drivers: field, player: me, assists: settings.assists, handling: settings.handling,
    grid: ev && ev.grid, surfaceLaps: ev ? ev.surfaceLaps : 0, qualLaps: ev ? ev.laps : 2,
  });
  if (mode === 'hotlaps') session.bestLap = store.get(bestKey(prep), Infinity) || Infinity;
  session.hotPrep = prep;
  session.nightEvent = ev;
  session.onLap = (lt, pb) => {
    sound.beep(pb ? 1320 : 990, 0.12);
    if (pb && mode === 'hotlaps') store.set(bestKey(prep), lt);
  };
  session.onGreen = () => { sound.beep(1200, 0.4); input.recenter(); };
  session.onHandover = () => { sound.beep(1200, 0.3); input.recenter(); };
  session.onDone = () => setTimeout(() => {
    const next = ev ? nightEventDone : showResults;
    if (session && session.mode === 'race') highlights(next); else next();
  }, ev ? 2500 : 1500);
  session.onContact = (s) => sound.hit(s * 0.6);
  lastSessionOpts = ev ? { mode, ev } : mode;
  stopReel();
  lastReel = [];
  recorder = isRace ? new Recorder([playerMesh, ...session.field.cars.map((c) => aiMeshes.get(c.driver))], ['player', ...session.field.cars.map((c) => c.driver)]) : null;
  applyTime();
  trackScene.updateSurface(true);
  playerMesh.userData.flipT = 0;
  hideAll();
  $('hud').classList.remove('hidden');
  document.body.classList.toggle('touch-steer', settings.controls === 'touch');
  document.body.classList.toggle('pedals-button', settings.pedals === 'button');
  $('tower').classList.toggle('hidden', !isRace);
  setCam(settings.camera);
  camInit = true;
  paused = false;
  state = 'playing';
  setTimeout(() => input.recenter(), 400);
  checkOrientation();
}

function setCam(m) {
  camMode = m;
  if (playerMesh) {
    playerMesh.userData.helmet.visible = m !== 'cockpit';
    playerMesh.userData.shoulders.visible = m !== 'cockpit';
  }
  camera.fov = m === 'cockpit' ? 64 : 62;
  camera.updateProjectionMatrix();
}

// ---------------- UI wiring ----------------
const screens = ['menu', 'race-setup', 'settings', 'pause', 'results', 'tilt-prompt', 'rotate', 'loading', 'night', 'driver-select'];
function hideAll() { screens.forEach((s) => $(s).classList.add('hidden')); }
function show(id) { hideAll(); $(id).classList.remove('hidden'); if (id === 'menu') refreshMenu(); }

// ---------------- driver select ----------------
function showDriverSelect() {
  const all = [PLAYER, ...DRIVERS.filter((d) => d.livery)];
  $('driver-grid').innerHTML = all.map((d) => {
    const on = (d === PLAYER ? '44' : d.number) === settings.driver;
    return `<button class="drv ${on ? 'on' : ''}" data-pick="${d.number}"><span class="num" style="background:${d.colors[0]};color:${d.colors[2]};border:1px solid ${d.colors[1]}">${d.number}</span><span>${d.name}</span></button>`;
  }).join('');
  show('driver-select');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick]');
  if (!b) return;
  settings.driver = b.dataset.pick;
  saveSettings();
  show('menu');
});

function refreshMenu() {
  const { me } = chosen();
  $('menu-driver').innerHTML = `Driver: <span class="num" style="background:${me.colors[0]};color:${me.colors[2]};border:1px solid ${me.colors[1]}">${me.number}</span> ${me.name.split(' ').slice(-1)[0]} <b>›</b>`;
  const b = store.get(bestKey(settings.hotPrep), null);
  const rec = TRACK_DEF.recordLap ? `Track record: ${TRACK_DEF.recordLap.toFixed(3)}s (${TRACK_DEF.recordBy})` : '';
  $('menu-best').textContent = b ? `Your best hot lap (${PREPS[settings.hotPrep].label}): ${b.toFixed(3)}s${recordText ? ' · ' + recordText : ''}` : rec;
}

const segRefreshers = [];
function initSegs() {
  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.key;
    const vals = seg.dataset.vals.split(',');
    const labels = seg.dataset.labels.split(',');
    const parse = (v) => (v === 'true' ? true : v === 'false' ? false : isNaN(+v) ? v : +v);
    seg.innerHTML = '';
    vals.forEach((v, i) => {
      const b = document.createElement('button');
      b.textContent = labels[i] || v;
      const pv = parse(v);
      const refresh = () => seg.querySelectorAll('button').forEach((x, j) => x.classList.toggle('on', parse(vals[j]) === settings[key]));
      b.addEventListener('click', () => {
        settings[key] = pv; saveSettings(); segRefreshers.forEach((f) => f());
        if (key === 'volume') { sound.setVolume(pv); if (pv > 0 && state !== 'menu') sound.start(); }
        if (key === 'soundMode') sound.setMode(pv);
        if (key === 'quality') { sharp = 1; Object.assign(pace, { t: 0, n: 0, was: 0, done: false }); resize(); }
        if (key === 'prep') $('prep-desc').textContent = PREPS[pv].desc;
        if (key === 'hotPrep') refreshMenu();
        if (key === 'track') { $('loading-title').textContent = 'Loading track…'; show('loading'); setTimeout(() => location.reload(), 50); }
        if (key === 'time') applyTime();
      });
      seg.appendChild(b);
      refresh();
      segRefreshers.push(refresh);
    });
  });
  $('prep-desc').textContent = PREPS[settings.prep].desc;
}

let tiltExplained = false;
function begin(mode, ev = null) {
  // runs inside the tap handler: unlock audio + motion sensors (iPhone)
  sound.start();
  if (settings.controls === 'tilt' && isTouch && !tiltExplained) {
    pendingMode = mode; pendingEv = ev;
    show('tilt-prompt');
    return;
  }
  if (settings.controls === 'tilt') input.enableTilt();
  startSession(mode, ev);
}
let pendingEv = null;
let pendingMode = null;

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  const act = e.target.closest('[data-act]');
  if (go) {
    const t = go.dataset.go;
    if (t === 'hotlaps') begin('hotlaps');
    else if (t === 'race') begin('race');
    else if (t === 'night-setup') showSetup('night');
    else if (t === 'race-setup') showSetup('race');
    else if (t === 'night') beginNight();
    else if (t === 'driver-select') showDriverSelect();
    else show(t);
  }
  if (act) {
    const a = act.dataset.act;
    if (a === 'tilt-go') {
      tiltExplained = true;
      input.enableTilt();
      sound.start();
      startSession(pendingMode || 'hotlaps', pendingEv);
    } else if (a === 'resume') resume();
    else if (a === 'recenter') { input.recenter(); resume(); }
    else if (a === 'reset-car') { session && session.resetPlayer(); resume(); }
    else if (a === 'restart') {
      sound.start();
      if (night && night.stage === 'done') beginNight(); // "New Night" from the feature results
      else if (lastSessionOpts && lastSessionOpts.ev) startSession(null, lastSessionOpts.ev);
      else startSession(lastSessionOpts || 'hotlaps');
    } else if (a === 'quit') { night = null; quit(); }
    else if (a === 'replay-next') reel && reel.skip();
    else if (a === 'replay-skip') endReel();
    else if (a === 'replay-watch') playReel(lastReel, () => { state = 'results'; show('results'); });
    else if (a === 'night-go') { sound.start(); const ev = night && night.next(); if (ev) begin(null, ev); }
  }
});
$('btn-pause').addEventListener('click', () => pause());
$('btn-cam').addEventListener('click', () => { setCam(camMode === 'chase' ? 'cockpit' : 'chase'); camInit = true; });
$('btn-reset').addEventListener('click', () => session && session.resetPlayer());
['touchstart', 'mousedown'].forEach((ev) => {
  $('pedal-gas').addEventListener(ev, () => $('pedal-gas').classList.add('active'));
  $('pedal-brake').addEventListener(ev, () => $('pedal-brake').classList.add('active'));
});
['touchend', 'touchcancel', 'mouseup'].forEach((ev) => window.addEventListener(ev, () => {
  if (!input.gasTouch) $('pedal-gas').classList.remove('active');
  if (!input.brakeTouch) $('pedal-brake').classList.remove('active');
}));
window.addEventListener('keydown', (e) => {
  if (e.key === 'c') { setCam(camMode === 'chase' ? 'cockpit' : 'chase'); camInit = true; }
  if (e.key === 'Escape' || e.key === 'p') (paused ? resume() : pause());
  if (e.key === 'r' && session) session.resetPlayer();
});

function pause() {
  if (state !== 'playing') return;
  paused = true; state = 'paused';
  show('pause');
}
function resume() {
  if (!session) return;
  hideAll();
  paused = false; state = 'playing';
  sound.resume();
  checkOrientation();
}
function quit() {
  stopReel();
  session = null; paused = true; state = 'menu';
  $('hud').classList.add('hidden');
  sound.update({ paused: true });
  show('menu');
}

// ---------------- race night ----------------
let night = null;
function showSetup(kind) {
  $('setup-title').textContent = kind === 'night' ? 'Race Night' : 'Feature Race';
  $('setup-night-info').classList.toggle('hidden', kind !== 'night');
  $('setup-start-opt').classList.toggle('hidden', kind === 'night');
  $('setup-laps-label').textContent = kind === 'night' ? 'Feature' : 'Laps';
  const b = $('setup-go');
  b.dataset.go = kind === 'night' ? 'night' : 'race';
  b.textContent = kind === 'night' ? 'Start the Night' : 'Start Race';
  show('race-setup');
}

function beginNight() {
  const { me, field } = chosen();
  night = new RaceNight({ track, surface, drivers: field, player: me, difficulty: settings.difficulty, featureLaps: settings.laps, fieldSize: settings.field });
  surface.setPrep(settings.prep);
  showNight();
}

const numChip = (d) => `<span class="num" style="background:${d.colors[0]};color:${d.colors[2]};border:1px solid ${d.colors[1]}">${d.number}</span>`;
const nightRow = (i, e, right = '') => `<div class="r ${e.isPlayer ? 'me' : ''}"><span>${i}</span>${numChip(e.driver)}<span>${e.driver.name}</span><span class="mono">${right}</span></div>`;

// the screen between events: what just happened + what's next
function showNight() {
  state = 'night'; paused = true;
  const n = night, ev = n.next();
  let title = '', html = '';
  const steps = ['Qualifying', 'Heat races', 'A-Main'];
  const at = n.stage === 'qualifying' ? 0 : n.stage === 'heat' ? 1 : 2;
  const sched = `<div class="night-steps">${steps.map((t, i) => `<span class="${i < at ? 'done' : i === at ? 'now' : ''}">${t}</span>`).join('<b>›</b>')}</div>`;
  if (n.stage === 'qualifying') {
    title = `Race Night at ${TRACK_DEF.name}`;
    html = `<p>Run 2 timed laps to qualify. Qualifying sets up the heat races (${n.entries.length} cars), and the heats set the lineup for the ${n.featureLaps}-lap A-Main.</p><p class="small muted">The track is tacky for qualifying and slicks off as the night goes on.</p>`;
  } else if (n.stage === 'heat') {
    const me = n.qualRank(n.entries[0]) + 1;
    title = `Qualifying: you were P${me}`;
    html = `<h3>Qualifying</h3><div class="nl">${n.qual.map((q, i) => nightRow(i + 1, q.entry, isFinite(q.time) ? q.time.toFixed(3) : '-')).join('')}</div>`
      + `<h3>Your heat: Heat ${n.playerHeat + 1} (${ev.laps} laps)</h3><div class="nl">${ev.grid.map((e, i) => nightRow(i + 1, e, `Q${n.qualRank(e) + 1}`)).join('')}</div>`;
  } else if (n.stage === 'feature') {
    const myHeat = n.heats[n.playerHeat].result.findIndex((e) => e.isPlayer) + 1;
    title = `Heat ${n.playerHeat + 1}: you finished P${myHeat}`;
    html = n.heats.map((h, i) => `<h3>Heat ${i + 1}${i === n.playerHeat ? ' (yours)' : ''}</h3><div class="nl">${h.result.map((e, j) => nightRow(j + 1, e)).join('')}</div>`).join('')
      + `<h3>A-Main lineup (${ev.laps} laps)</h3><div class="nl">${ev.grid.map((e, i) => nightRow(i + 1, e)).join('')}</div>`;
    title += ` · you start the A-Main P${ev.grid.findIndex((e) => e.isPlayer) + 1}`;
  }
  $('night-title').textContent = title;
  $('night-body').innerHTML = sched + html;
  $('night-go').textContent = ev ? `Go: ${ev.title}` : 'Done';
  show('night');
}

// a night event just ended: record it and move the night along
function nightEventDone() {
  if (!night || !session) return;
  const ev = session.nightEvent;
  if (ev.kind === 'qual') {
    night.recordQualifying(session.bestLap);
  } else {
    const byDriver = new Map(night.entries.map((e) => [e.driver, e]));
    const order = session.standings().map((r) => (r.isPlayer ? night.entries[0] : byDriver.get(r.ref.driver)));
    if (night.stage === 'heat') night.recordPlayerHeat(order);
    else { night.recordFeature(order); showResults(); return; }
  }
  $('hud').classList.add('hidden');
  showNight();
}

function showResults() {
  if (!session || session.mode !== 'race') return;
  state = 'results';
  const st = session.standings();
  const pos = st.findIndex((r) => r.isPlayer) + 1;
  const me = st[pos - 1];
  $('results-title').textContent = (night ? 'A-Main: ' : '') + (me.dnf ? 'DNF: flipped' : pos === 1 ? 'Victory Lane! You won!' : `You finished P${pos}`);
  $('results-again').textContent = night ? 'New Night' : 'Race Again';
  $('results-replay').classList.toggle('hidden', !lastReel.length);
  const L = track.L, leaderDist = st[0].dist;
  $('results-list').innerHTML = st.map((r, i) => {
    const down = st[0].laps - r.laps;
    const status = r.dnf ? 'DNF' : isFinite(r.best) ? r.best.toFixed(3) : '-';
    const lapsDown = !r.dnf && down >= 1 ? ` (${down} lap${down > 1 ? 's' : ''} down)` : '';
    return `<div class="r ${r.isPlayer ? 'me' : ''}"><span>${i + 1}</span><span class="num" style="background:${r.colors[0]};color:${r.colors[2]};border:1px solid ${r.colors[1]}">${r.number}</span><span>${r.name}${lapsDown}</span><span class="mono">${status}</span></div>`;
  }).join('');
  show('results');
  paused = true;
}

// ---------------- orientation ----------------
function checkOrientation() {
  const portrait = window.innerHeight > window.innerWidth * 1.05 && isTouch;
  $('rotate').classList.toggle('hidden', !(portrait && (state === 'playing' || state === 'paused')));
  if (portrait && state === 'playing') { paused = true; state = 'paused'; $('pause').classList.add('hidden'); }
  else if (!portrait && state === 'paused' && $('pause').classList.contains('hidden') && $('rotate').classList.contains('hidden')) { resume(); }
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));
document.addEventListener('visibilitychange', () => { if (document.hidden) { pause(); sound.suspend(); } });

// ---------------- HUD ----------------
const mini = $('minimap').getContext('2d');
const miniPath = (() => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < track.N; i++) { minX = Math.min(minX, track.x[i]); maxX = Math.max(maxX, track.x[i]); minZ = Math.min(minZ, track.z[i]); maxZ = Math.max(maxZ, track.z[i]); }
  const sc = Math.min(130 / (maxX - minX), 80 / (maxZ - minZ));
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  // seen from above: front stretch along the bottom, cars run counterclockwise (left turns)
  return { map: (x, z) => [75 + (x - cx) * sc, 50 + (z - cz) * sc] };
})();
function drawMinimap() {
  mini.clearRect(0, 0, 150, 100);
  mini.lineWidth = 9; mini.strokeStyle = 'rgba(80,55,38,0.75)';
  mini.beginPath();
  for (let i = 0; i <= track.N; i += 10) {
    const [x, y] = miniPath.map(track.x[i % track.N], track.z[i % track.N]);
    i ? mini.lineTo(x, y) : mini.moveTo(x, y);
  }
  mini.closePath(); mini.stroke();
  // start/finish
  const [sx, sy] = miniPath.map(track.x[0], track.z[0]);
  mini.fillStyle = '#fff'; mini.fillRect(sx - 1, sy - 6, 2, 12);
  if (session && session.field) {
    const p = {};
    for (const c of session.field.cars) {
      track.pos(c.S, c.d, p);
      const [x, y] = miniPath.map(p.x, p.z);
      mini.fillStyle = c.driver.colors[0];
      mini.beginPath(); mini.arc(x, y, 2.6, 0, 7); mini.fill();
    }
  }
  if (session) {
    const [x, y] = miniPath.map(session.car.x, session.car.z);
    mini.fillStyle = '#f2cf7e'; mini.strokeStyle = '#000'; mini.lineWidth = 1.5;
    mini.beginPath(); mini.arc(x, y, 4, 0, 7); mini.fill(); mini.stroke();
  }
}

let hudTimer = 0, msgKey = '';
const fmt = (t) => (isFinite(t) && t > 0 ? t.toFixed(3) : '--.---');
function updateHud(dt) {
  hudTimer -= dt;
  if (hudTimer > 0) return;
  hudTimer = 0.1;
  const s = session, car = s.car;
  const mph = Math.round(car.speed * 2.237);
  $('hud-speed').innerHTML = `${mph}<small> MPH</small>`;
  const wear = surface.wear;
  const cond = wear < 0.2 ? 'Tacky' : wear < 0.5 ? 'Drying' : 'Slick';
  const where = car.surfaceKind === 'cushion' ? ' · ON THE CUSHION' : car.surfaceKind === 'marbles' ? ' · IN THE MARBLES' : car.surfaceKind === 'grass' ? ' · INFIELD' : car.surfaceKind === 'offtrack' ? ' · OFF THE TRACK' : '';
  $('hud-track').textContent = `${PREPS[surface.prepId].label} · ${cond}${where}`;
  if (s.mode === 'race') {
    const pos = s.playerPosition();
    $('hud-pos').innerHTML = `P${pos}<small>/${s.field.cars.length + 1}</small>`;
    const lap = s.phase === 'pace' ? 'PACE LAP' : `LAP ${clamp(Math.floor((car.S - track.L) / track.L) + 1, 1, s.laps)}/${s.laps}`;
    $('hud-lap').textContent = s.playerStatus === 'finished' ? 'FINISHED' : s.playerStatus === 'dnf' ? 'DNF' : lap;
    $('hud-time').textContent = s.phase === 'pace' ? '' : s.raceTime.toFixed(1);
    $('hud-best').textContent = `Last ${fmt(s.lastLap)} · Best ${fmt(s.bestLap)}`;
    $('hud-flag').className = `flag ${s.flag}`;
    trackScene.setFlag(s.phase === 'pace' ? 'none' : s.flag);
    // running order
    const st = s.standings();
    const me = st.findIndex((r) => r.isPlayer);
    const rows = [];
    for (let i = 0; i < Math.min(5, st.length); i++) rows.push(i);
    if (me >= 5) rows.push(me);
    $('tower').innerHTML = rows.map((i) => {
      const r = st[i];
      return `<div class="row ${r.isPlayer ? 'me' : ''}"><span>${i + 1}</span><span class="num" style="background:${r.colors[0]};color:${r.colors[2]}">${r.number}</span><span>${r.name.split(' ').slice(-1)[0]}</span></div>`;
    }).join('');
  } else {
    const q = s.mode === 'qual';
    $('hud-pos').innerHTML = q ? 'QUALIFYING' : 'HOT LAPS';
    $('hud-lap').textContent = q ? (s.playerStatus === 'finished' ? `Qualified ${s.bestLap.toFixed(3)}` : `Lap ${Math.min(s.playerLaps.length + 1, s.qualLaps)} of ${s.qualLaps}`) : `Laps ${s.playerLaps.length}`;
    $('hud-time').textContent = s.lapStartTime != null ? (s.time - s.lapStartTime).toFixed(2) : 'out lap';
    $('hud-best').textContent = `Last ${fmt(s.lastLap)} · Best ${fmt(s.bestLap)}${TRACK_DEF.recordLap ? ' · Record ' + TRACK_DEF.recordLap.toFixed(3) : ''}`;
    $('hud-flag').className = 'flag green';
    trackScene.setFlag('green');
  }
  const m = s.messages[s.messages.length - 1];
  const key = m ? m.text : '';
  if (key !== msgKey) {
    msgKey = key;
    $('hud-msg').innerHTML = m ? `<div class="${m.big ? 'big' : ''}">${m.text}</div>` : '';
  }
  drawMinimap();
}

// ---------------- camera ----------------
let camInit = true;
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), camDir = new THREE.Vector3(1, 0, 0);
const _v = new THREE.Vector3(), _tgt = new THREE.Vector3();
function updateCamera(dt) {
  const car = session.car, mesh = playerMesh;
  if (camMode === 'cockpit') {
    mesh.updateMatrixWorld();
    if (mesh.userData.sns) _v.set(0, 1.235, -0.66); else _v.set(0, 1.22, -0.3); // the driver's eyes
    mesh.localToWorld(_v);
    const shake = Math.min(1, car.speed / 40) * 0.012;
    _v.y += (Math.random() - 0.5) * shake;
    camera.position.copy(_v);
    _tgt.set(0, mesh.userData.sns ? 0.8 : 1.0, 12); mesh.localToWorld(_tgt);
    camera.lookAt(_tgt);
    return;
  }
  // chase: follow mostly the direction of travel so the slide angle shows
  const sp = car.speed;
  const hx = Math.cos(car.th), hz = Math.sin(car.th);
  let vx = car.u * hx - car.v * hz, vz = car.u * hz + car.v * hx;
  const vl = Math.hypot(vx, vz);
  let dx = hx, dz = hz;
  if (vl > 4 && car.u > 0) { const k = 0.65; dx = hx * (1 - k) + (vx / vl) * k; dz = hz * (1 - k) + (vz / vl) * k; }
  const dl = Math.hypot(dx, dz); dx /= dl; dz /= dl;
  const a = camInit ? 1 : 1 - Math.exp(-dt * 4.5);
  camDir.x += (dx - camDir.x) * a; camDir.z += (dz - camDir.z) * a;
  const cl = Math.hypot(camDir.x, camDir.z); camDir.x /= cl; camDir.z /= cl;
  const back = 6.4 + Math.min(sp, 45) * 0.03, up = 2.5;
  _tgt.set(mesh.position.x - camDir.x * back, mesh.position.y + up, mesh.position.z - camDir.z * back);
  if (camInit) camPos.copy(_tgt); else camPos.lerp(_tgt, 1 - Math.exp(-dt * 10));
  camera.position.copy(camPos);
  camLook.set(mesh.position.x + camDir.x * 5, mesh.position.y + 0.9, mesh.position.z + camDir.z * 5);
  camera.lookAt(camLook);
  camInit = false;
}

// ---------------- main loop ----------------
let last = performance.now(), stuckT = 0, offT = 0, attractT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000; last = now;
  if ((session && !paused) || reel) keepUp(dt * 1000);
  dt = Math.min(dt, 1 / 20);
  if (reel) {
    reel.update(dt);
    if (reel && !reel.done) followReel();
  } else if (session) {
    const inp = input.update(dt);
    if (!paused) {
      session.update(dt, inp);
      for (const e of session.car.events) { if (e.type === 'wall') sound.hit(e.strength); }
    }
    renderSession(dt);
    updateHud(dt);
    if (recorder && !paused) { recorder.capture(session.time); recorder.update(session.time, session.highlights); }
  } else {
    attract(dt);
  }
  dust.update(paused && !reel ? 0 : dt);
  if (playerMesh) lodCar(playerMesh, camera);
  for (const m of aiMeshes.values()) if (m.visible) lodCar(m, camera);
  if (!window.__norender) renderer.render(scene, camera); // debug: run the sim without drawing
}

const gasFill = document.querySelector('#pedal-gas .fill'), brakeFill = document.querySelector('#pedal-brake .fill');
const gasPct = document.querySelector('#pedal-gas .pct'), brakePct = document.querySelector('#pedal-brake .pct');
const pedalShown = { g: -1, b: -1 };
function renderSession(dt) {
  const s = session, car = s.car;
  // pedal sliders show how much gas / brake you're giving it
  const gp = input.gasTouch ? input.gasTouch.v : 0, bp = input.brakeTouch ? input.brakeTouch.v : 0;
  if (gp !== pedalShown.g) { pedalShown.g = gp; gasFill.style.height = `${gp * 100}%`; gasPct.textContent = input.gasTouch ? `${Math.round(gp * 100)}%` : ''; }
  if (bp !== pedalShown.b) { pedalShown.b = bp; brakeFill.style.height = `${bp * 100}%`; brakePct.textContent = input.brakeTouch ? `${Math.round(bp * 100)}%` : ''; }
  trackScene.updateSurface(false);
  // player
  let roll = 0;
  const ud = playerMesh.userData;
  if (car.flipped) {
    ud.flipT = (ud.flipT || 0) + (paused ? 0 : dt);
    const t = Math.min(ud.flipT / 1.4, 1);
    roll = t * Math.PI * 3;
  } else ud.flipT = 0;
  if (car.flipped && car.flipCause === 'bank') {
    // tumbling down the hill past turns 1-2
    const k = Math.min(ud.flipT / 2.2, 1);
    const sm2 = track.sample(car.s, {});
    const dd = car.d + k * 9;
    const px = car.x + sm2.nx * k * 9, pz = car.z + sm2.nz * k * 9;
    placeCar(playerMesh, px, pz, car.th + k * 1.5, car.s, dd, k * Math.PI * 4);
    playerMesh.position.y = (trackScene.groundY && dd > track.W / 2 ? trackScene.groundY(car.s, dd) : track.height(car.s, dd)) + 1.0 + Math.abs(Math.sin(k * Math.PI * 4)) * 0.8;
  } else {
    placeCar(playerMesh, car.x, car.z, car.th, car.s, car.d, roll);
    if (car.flipped) playerMesh.position.y += Math.sin(Math.min(ud.flipT / 1.4, 1) * Math.PI) * 2.6 + (ud.flipT > 1.4 ? 1.1 : 0);
  }
  ud.rearRot = (ud.rearRot || 0) + (car.rearWheelSpeed / 0.45) * dt * (paused ? 0 : 1);
  ud.frontRot = (ud.frontRot || 0) + (car.frontWheelSpeed / 0.33) * dt * (paused ? 0 : 1);
  poseCar(playerMesh, car.delta, ud.rearRot, ud.frontRot);
  ud.pd = car.delta; ud.pr = ud.rearRot; ud.pf = ud.frontRot;
  const fx = Math.cos(car.th), fz = Math.sin(car.th);
  if (!paused && !car.flipped) {
    const mul = car.surfaceKind === 'marbles' || car.surfaceKind === 'cushion' ? 1.6 : car.surfaceKind === 'grass' ? 0.3 : 1;
    dust.roost(car.x, playerMesh.position.y, car.z, fx, fz, -fz, fx, car.speed, Math.abs(car.beta), Math.min(1, car.spin), mul);
  }

  // AI
  let nearest = 1e9, nearRpm = 6000;
  if (s.field) {
    const p = {};
    for (const c of s.field.cars) {
      const mesh = aiMeshes.get(c.driver);
      if (!mesh) continue;
      track.pos(c.S, c.d, p);
      placeCar(mesh, p.x, p.z, c.heading, c.S, c.d);
      const w = c.wheelRot;
      poseCar(mesh, c.slide * 0.7, w, w * 1.35); // countersteer
      mesh.userData.pd = c.slide * 0.7; mesh.userData.pr = w; mesh.userData.pf = w * 1.35;
      const dd = Math.hypot(p.x - car.x, p.z - car.z);
      if (dd < nearest) { nearest = dd; nearRpm = c.rpm; }
      if (!paused && dd < 90) {
        const hx = Math.cos(c.heading), hz = Math.sin(c.heading);
        dust.roost(p.x, mesh.position.y, p.z, hx, hz, -hz, hx, c.v, c.slide, c.slide * 1.5, 0.5);
      }
    }
  }
  updateCamera(dt);
  sun.target.position.copy(playerMesh.position);
  sun.position.copy(playerMesh.position).add(sunOffset);
  if (window.__spec) { // debug: spectator view at track position [s, d, height]
    const [ss, dd, hh] = window.__spec; const p0 = track.pos(ss, dd, {});
    camera.position.set(p0.x, track.height(ss, dd) + hh, p0.z);
    const tgt = track.pos(ss + 25, 0, {}); camera.lookAt(tgt.x, 1, tgt.z);
  }
  if (window.__freecam) { // debug: orbit view of the player's car
    const fm = window.__freecamMesh || playerMesh;
    _v.set(...window.__freecam); fm.localToWorld(_v);
    camera.position.copy(_v); _tgt.set(0, 0.65, 0); fm.localToWorld(_tgt); camera.lookAt(_tgt);
  }

  // stuck / wrong way
  const sm = track.sample(car.s, _sm);
  const dirDot = Math.cos(car.th) * sm.tx + Math.sin(car.th) * sm.tz;
  if (!paused && s.playerStatus === 'running' && s.phase !== 'pace' && (car.speed < 1.5 || dirDot < -0.2)) stuckT += dt; else stuckT = 0;
  // off in the grass or the runoff for a while: offer a quick way back
  const offTrack = car.surfaceKind === 'grass' || car.surfaceKind === 'offtrack';
  if (!paused && s.playerStatus === 'running' && s.phase !== 'pace' && offTrack) offT += dt; else offT = 0;
  $('btn-reset').classList.toggle('hidden', stuckT < 2 && offT < 3);

  sound.update({
    rpm: car.flipped ? 2500 : car.rpm, throttle: input.throttle, slip: Math.abs(car.beta) + car.spin * 0.3, speed: car.speed,
    packRpm: nearRpm, packDist: nearest, surface: car.surfaceKind, paused: paused || s.playerStatus === 'dnf',
  });
}

// ---------------- highlights ----------------
// the race is over: show the best moments from the TV cameras, then carry on
function highlights(next) {
  if (!recorder) return next();
  recorder.finish(session.time, session.highlights);
  lastReel = recorder.reel(5);
  recorder = null;
  if (!lastReel.length) return next();
  playReel(lastReel, next);
}
let reelNext = null;
function playReel(clips, next) {
  if (!clips.length) return next();
  state = 'replay'; paused = true;
  reelNext = next;
  hideAll();
  $('hud').classList.add('hidden');
  $('replay').classList.remove('hidden');
  if (playerMesh) { playerMesh.userData.helmet.visible = true; playerMesh.userData.shoulders.visible = true; }
  const meshes = clips.meshes || (clips.meshes = [playerMesh, ...session.field.cars.map((c) => aiMeshes.get(c.driver))]);
  reel = new Reel({
    clips, meshes, cams: tvCams, camera, poseCar,
    onClip: (c, i, n) => {
      $('replay-cap').textContent = c.text;
      $('replay-count').textContent = `${i + 1} / ${n}`;
      const fade = $('replay-fade'); fade.classList.remove('go'); void fade.offsetWidth; fade.classList.add('go');
    },
    onCar: (m, vx, vz, slow) => {
      const sp = Math.hypot(vx, vz);
      if (sp < 3 || m.position.distanceTo(camera.position) > 140) return;
      _f.set(0, 0, 1).applyQuaternion(m.quaternion);
      const fl = Math.hypot(_f.x, _f.z) || 1, fx = _f.x / fl, fz = _f.z / fl;
      const slide = Math.abs(Math.asin(clamp((fx * vz - fz * vx) / sp, -1, 1)));
      if (Math.random() < slow) dust.roost(m.position.x, m.position.y, m.position.z, fx, fz, -fz, fx, sp, slide, slide * 1.5, m === playerMesh ? 1 : 0.5);
    },
    onDone: () => endReel(),
  });
}
// keep the shadows and the engine on the car the camera is following
function followReel() {
  const m = reel.meshes[reel.c.focus];
  sun.target.position.copy(m.position);
  sun.position.copy(m.position).add(sunOffset);
  const sp = reel.speed || 0;
  sound.update({ rpm: clamp(3200 + sp * 120, 2500, 8600), throttle: 0.85, slip: 0.25, speed: sp, packRpm: 6000, packDist: 1e9, surface: 'track', paused: false });
}
function stopReel() {
  if (reel) reel.stop();
  reel = null;
  $('replay').classList.add('hidden');
}
function endReel() {
  if (!reel) return;
  stopReel();
  sound.update({ paused: true });
  setCam(camMode);
  const next = reelNext; reelNext = null;
  next && next();
}

// slow orbit behind the menus
function attract(dt) {
  attractT += dt * 0.05;
  const r = 120;
  camera.position.set(Math.cos(attractT) * r * 1.2, 34, Math.sin(attractT) * r);
  camera.lookAt(0, 0, 0);
}

// ---------------- boot ----------------
initSegs();
resize();
show('menu');
refreshMenu();
requestAnimationFrame(frame);
// build the player's car early so the first start is quick
Promise.all([ensureCars([]), trackReady]).then(() => {
  // park it on the front stretch for the menu backdrop
  placeCar(playerMesh, track.x[0], track.z[0], 0, 0, -3);
});
window.__lps = { renderer, scene, camera, THREE, get trackScene() { return trackScene; }, sound, aiMeshes, track, surface, get session() { return session; }, settings, startSession, setCam, get night() { return night; }, get reel() { return reel; } };
