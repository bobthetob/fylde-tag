import * as THREE from 'three';
import { World, roundRect } from './world.js';
import { HandLocomotion } from './locomotion.js';
import { Net, randomCode } from './net.js';
import { TagGame, IT_COLOR } from './game.js';
import { Marks, PRI } from './marks.js';

const MAP_URL = 'maps/bispham.json';
const COLORS = ['#4fb3ff', '#7be05a', '#ffd23f', '#c77dff', '#ff8fc7', '#3fe0d0', '#ff9f43', '#ffffff'];

// ---------------- lobby UI ----------------
const $ = (id) => document.getElementById(id);
const ui = {
  lobby: $('lobby'), name: $('name'), swatches: $('swatches'), modeSeg: $('modeSeg'),
  create: $('createBtn'), join: $('joinBtn'), code: $('code'), solo: $('soloBtn'),
  roomBox: $('roomBox'), roomCode: $('roomCode'), status: $('status'), playBox: $('playBox'),
  vr: $('vrBtn'), desk: $('deskBtn'), hud: $('desktopHud'), cross: $('crosshair'),
};

const prefs = (() => { try { return JSON.parse(localStorage.getItem('fyldetag') || '{}'); } catch { return {}; } })();
let myColor = COLORS.includes(prefs.color) ? prefs.color : COLORS[Math.floor(Math.random() * COLORS.length)];
let mode = 'infection';
ui.name.value = prefs.name || '';
COLORS.forEach((c) => {
  const b = document.createElement('button');
  b.className = 'swatch'; b.style.background = c; b.setAttribute('aria-label', 'Colour ' + c);
  b.setAttribute('aria-pressed', String(c === myColor));
  b.onclick = () => { myColor = c; [...ui.swatches.children].forEach((x) => x.setAttribute('aria-pressed', String(x === b))); };
  ui.swatches.appendChild(b);
});
ui.modeSeg.querySelectorAll('button').forEach((b) => (b.onclick = () => {
  mode = b.dataset.mode;
  ui.modeSeg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
}));

function setStatus(text, kind = '') { ui.status.textContent = text; ui.status.className = kind; }
function myName() {
  const n = ui.name.value.trim().slice(0, 14) || 'Player' + Math.floor(Math.random() * 90 + 10);
  try { localStorage.setItem('fyldetag', JSON.stringify({ name: n, color: myColor })); } catch { /* private mode */ }
  return n;
}
function lockLobby(locked) { [ui.create, ui.join, ui.solo].forEach((b) => (b.disabled = locked)); }

// ---------------- three.js setup ----------------
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(1);

// sky: gradient dome with a sun glow, and a soft haze that matches the horizon colour
const HAZE = new THREE.Color('#c9dbe6');
const SUN_DIR = new THREE.Vector3(-0.45, 0.62, 0.65).normalize();
const scene = new THREE.Scene();
scene.background = HAZE;
scene.fog = new THREE.Fog(HAZE, 70, 540);
const sky = new THREE.Mesh(new THREE.SphereGeometry(560, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { sunDir: { value: SUN_DIR }, top: { value: new THREE.Color('#4f8fd0') }, horizon: { value: HAZE } },
  vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform vec3 sunDir; uniform vec3 top; uniform vec3 horizon; varying vec3 vDir;
    void main(){
      float h = max(vDir.y, 0.0);
      vec3 c = mix(horizon, top, pow(h, 0.55));
      float s = max(dot(normalize(vDir), sunDir), 0.0);
      c += vec3(1.0, 0.92, 0.75) * (pow(s, 600.0) * 2.0 + pow(s, 12.0) * 0.18);
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
    }`,
}));
sky.renderOrder = -1000;
sky.frustumCulled = false;
scene.add(sky);
scene.add(new THREE.HemisphereLight('#d6e8ff', '#6a6450', 1.35));
const sun = new THREE.DirectionalLight('#fff1d6', 2.0);
sun.position.copy(SUN_DIR);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 600);
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// controllers
const grips = [0, 1].map((i) => {
  const g = renderer.xr.getControllerGrip(i);
  g.userData.handedness = null;
  g.addEventListener('connected', (e) => { g.userData.handedness = e.data.handedness; g.userData.source = e.data; });
  g.addEventListener('disconnected', () => { g.userData.handedness = null; g.userData.source = null; });
  rig.add(g);
  return g;
});
const gripFor = (hand) => grips.find((g) => g.userData.handedness === hand);
// pointing rays (for drawing map marks with a laser)
const rays = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  c.userData.handedness = null;
  c.addEventListener('connected', (e) => { c.userData.handedness = e.data.handedness; });
  c.addEventListener('disconnected', () => { c.userData.handedness = null; });
  rig.add(c);
  return c;
});
const rayFor = (hand) => rays.find((c) => c.userData.handedness === hand);
const laser = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 1, 6).translate(0, 0.5, 0).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: '#ffffff', fog: false, transparent: true, opacity: 0.8 }));
laser.visible = false; scene.add(laser);

// my hands (shown where they really are - they stop at surfaces)
const handGeo = new THREE.SphereGeometry(0.075, 18, 12);
const myHandMat = new THREE.MeshLambertMaterial({ color: myColor });
const myHands = [new THREE.Mesh(handGeo, myHandMat), new THREE.Mesh(handGeo, myHandMat)];
myHands.forEach((h) => { h.visible = false; scene.add(h); });

// ---------------- HUD (watch on left wrist + pop-up message) ----------------
function makePanel(w, h, pxPerM) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w / pxPerM, h / pxPerM),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, fog: false }));
  mesh.renderOrder = 999;
  return { c, g: c.getContext('2d'), tex, mesh, last: '' };
}
const watch = makePanel(512, 300, 3000);
watch.mesh.position.set(0, 0.03, 0.13);
watch.mesh.rotation.set(-Math.PI / 2.4, 0, 0);
const toast = makePanel(1024, 220, 1100);
toast.mesh.position.set(0, -0.12, -1.1);
toast.mesh.visible = false;
camera.add(toast.mesh);
let toastUntil = 0;

function drawWatch(lines, it) {
  const key = lines.join('|') + it;
  if (key === watch.last) return;
  watch.last = key;
  const { g, c } = watch;
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = it ? 'rgba(120,20,5,0.9)' : 'rgba(15,26,20,0.88)';
  roundRect(g, 0, 0, c.width, c.height, 36); g.fill();
  g.fillStyle = '#fff'; g.textBaseline = 'top';
  g.font = 'bold 54px system-ui, sans-serif'; g.fillText(lines[0], 28, 22);
  g.font = '36px system-ui, sans-serif';
  lines.slice(1).forEach((l, i) => g.fillText(l, 28, 100 + i * 50, c.width - 56));
  watch.tex.needsUpdate = true;
}

function showToast(text, color = '#ffffff', secs = 2.5) {
  const { g, c } = toast;
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = 'rgba(0,0,0,0.6)'; roundRect(g, 0, 0, c.width, c.height, 40); g.fill();
  g.fillStyle = color; g.font = 'bold 96px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, c.height / 2 + 4, c.width - 60);
  toast.tex.needsUpdate = true;
  toast.mesh.visible = true;
  toastUntil = performance.now() + secs * 1000;
  if (ui.hud.style.display === 'block') { deskToast = text; deskToastUntil = toastUntil; }
}
let deskToast = '', deskToastUntil = 0;

// ---------------- sound + haptics ----------------
let audio = null;
function ensureAudio() {
  if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; } }
  if (audio && audio.state === 'suspended') audio.resume();
}
function tapSound(strength = 1) {
  if (!audio) return;
  const t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
  o.type = 'triangle'; o.frequency.setValueAtTime(220 + Math.random() * 60, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.08);
  g.gain.setValueAtTime(0.25 * strength, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.12);
}
function tagSound(up) {
  if (!audio) return;
  const t = audio.currentTime;
  [0, 0.09, 0.18].forEach((d, i) => {
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = 'square'; o.frequency.value = up ? 440 * (1 + i * 0.26) : 520 / (1 + i * 0.3);
    g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.12, t + d + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.12);
    o.connect(g).connect(audio.destination); o.start(t + d); o.stop(t + d + 0.14);
  });
}
function buzz(hand, intensity, ms) {
  const g = gripFor(hand);
  const act = g?.userData.source?.gamepad?.hapticActuators?.[0];
  if (act?.pulse) act.pulse(intensity, ms).catch?.(() => {});
}

// ---------------- world + game state ----------------
let world = null, loco = null, game = null, net = null, marks = null;
let spawnPoint = new THREE.Vector3();
let started = false;

setStatus('Loading map...');
lockLobby(true);
fetch(MAP_URL).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then((map) => {
  world = new World(map);
  scene.add(world.group);
  spawnPoint.set(map.spawn[0], 0, map.spawn[1]);
  loco = new HandLocomotion(world, rig);
  marks = new Marks(scene, world);
  respawn();
  setStatus(`Map loaded: ${map.name} (${map.buildings.length} buildings). Pick an option above.`, 'ok');
  lockLobby(false);
  if (!net || !net.available) { /* ok */ }
}).catch((e) => setStatus('Could not load the map: ' + e.message, 'err'));

function respawn() {
  const p = world.findOpenSpot(spawnPoint.x, spawnPoint.z, 3);
  rig.position.set(p.x, p.y + 0.3, p.z);
  if (loco) loco.reset();
  desk.vel.set(0, 0, 0);
}

ui.solo.onclick = () => {
  ensureAudio();
  game = new TagGame({ net: null, scene, me: { name: myName(), color: myColor }, mode });
  afterRoomReady('Solo mode. Explore the map!');
};

ui.create.onclick = async () => {
  ensureAudio();
  const name = myName();
  if (typeof Peer === 'undefined') return setStatus('Multiplayer library failed to load. Check your internet.', 'err');
  lockLobby(true);
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = randomCode();
    setStatus('Creating room...');
    net = new Net();
    try {
      await net.host(code);
      game = new TagGame({ net, scene, me: { name, color: myColor }, mode });
      ui.roomCode.textContent = code;
      ui.roomBox.style.display = 'block';
      roomCode = code;
      afterRoomReady('Room ready! Friends join with the code above. You can go into VR now.');
      return;
    } catch (e) {
      net.peer?.destroy();
      if (!/taken/.test(e.message)) { setStatus(e.message || String(e), 'err'); break; }
    }
  }
  lockLobby(false);
};

ui.join.onclick = async () => {
  ensureAudio();
  const code = ui.code.value.trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) return setStatus('Room codes are 4 letters.', 'err');
  if (typeof Peer === 'undefined') return setStatus('Multiplayer library failed to load. Check your internet.', 'err');
  const name = myName();
  lockLobby(true);
  setStatus('Joining room ' + code + '...');
  net = new Net();
  try {
    await net.join(code);
    game = new TagGame({ net, scene, me: { name, color: myColor }, mode });
    roomCode = code;
    afterRoomReady('Joined room ' + code + '! Go into VR when you are ready.');
  } catch (e) {
    net.peer?.destroy(); net = null;
    setStatus(e.message || String(e), 'err');
    lockLobby(false);
  }
};
ui.code.addEventListener('keydown', (e) => { if (e.key === 'Enter') ui.join.click(); });

let roomCode = null;
async function afterRoomReady(msg) {
  setStatus(msg, 'ok');
  lockLobby(true);
  myHandMat.color.set(myColor);
  ui.playBox.style.display = 'block';
  let vrOk = false;
  try { vrOk = !!(navigator.xr && await navigator.xr.isSessionSupported('immersive-vr')); } catch { vrOk = false; }
  ui.vr.disabled = !vrOk;
  ui.vr.textContent = vrOk ? 'Enter VR' : 'VR not available here';
  started = true;
}

// ---------------- entering VR ----------------
ui.vr.onclick = async () => {
  ensureAudio();
  try {
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] });
    await renderer.xr.setSession(session);
    ui.lobby.style.display = 'none';
    loco.reset();
    showToast(game?.net ? `Room ${roomCode}` : 'Push off the ground with your hands!', '#ffb238', 3);
    session.addEventListener('end', () => { ui.lobby.style.display = ''; myHands.forEach((h) => (h.visible = false)); });
  } catch (e) {
    setStatus('Could not start VR: ' + e.message, 'err');
  }
};

// ---------------- desktop preview controls ----------------
function lockMouse() {
  try { const p = canvas.requestPointerLock?.(); if (p?.catch) p.catch(() => {}); } catch { /* not allowed here */ }
}
const desk = { on: false, vel: new THREE.Vector3(), yaw: 0, pitch: 0, keys: new Set(), fly: false, grounded: false, punch: 0, mark: false, drawing: false, noteOpen: false };
ui.desk.onclick = () => {
  ensureAudio();
  desk.on = true;
  ui.lobby.style.display = 'none';
  ui.hud.style.display = 'block';
  ui.cross.style.display = 'block';
  camera.position.set(0, 1.6, 0);
  lockMouse();
};
canvas.addEventListener('click', () => {
  if (!desk.on || renderer.xr.isPresenting) return;
  if (document.pointerLockElement !== canvas) lockMouse();
  else if (!desk.mark) desk.punch = 0.25;
});
// marker mode: hold the left mouse button to draw on whatever the crosshair is pointing at
canvas.addEventListener('mousedown', (e) => {
  if (!desk.on || !desk.mark || e.button !== 0 || document.pointerLockElement !== canvas || !marks) return;
  marks.begin(); desk.drawing = true;
});
document.addEventListener('mouseup', (e) => {
  if (!desk.drawing || e.button !== 0) return;
  desk.drawing = false;
  const n = marks.end();
  if (n) showToast(`Mark ${n} saved - N to add a note`, PRI[marks.pri].color);
});
function markInfo() { return `Drawing ON - ${PRI[marks.pri].name}`; }
document.addEventListener('mousemove', (e) => {
  if (!desk.on || document.pointerLockElement !== canvas) return;
  desk.yaw -= e.movementX * 0.0025;
  desk.pitch = THREE.MathUtils.clamp(desk.pitch - e.movementY * 0.0025, -1.5, 1.5);
});
document.addEventListener('keydown', (e) => {
  if (!desk.on) return;
  desk.keys.add(e.code);
  if (e.code === 'KeyF') { desk.fly = !desk.fly; desk.vel.set(0, 0, 0); }
  if (e.code === 'KeyR') respawn();
  if (e.code === 'KeyM' && marks) {
    desk.mark = !desk.mark; if (desk.drawing) { marks.cancel(); desk.drawing = false; }
    if (!desk.mark) marks.hideAim();
    showToast(desk.mark ? `${markInfo()}: hold click to draw` : 'Drawing OFF', desk.mark ? PRI[marks.pri].color : '#ffffff');
  }
  if (desk.mark && marks && /^Digit[1-4]$/.test(e.code)) { marks.setPri(['high', 'med', 'low', 'idea'][+e.code.slice(5) - 1]); showToast(markInfo(), PRI[marks.pri].color); }
  if (desk.mark && marks && e.code === 'KeyZ') showToast(marks.undo() ? 'Removed your last mark' : 'Nothing to undo');
  if (desk.mark && marks && e.code === 'KeyN' && marks.items.length) {
    const n = marks.items.length;
    desk.noteOpen = true; desk.keys.clear();
    document.exitPointerLock?.();
    setTimeout(() => {
      const note = prompt(`Note for mark ${n} (what should change here?)`, marks.items[n - 1].note || '');
      if (note !== null) { marks.setNote(n, note); showToast(`Note saved on mark ${n}`); }
      desk.noteOpen = false;
      showToast('Click the game to carry on');
    }, 50);
  }
  if (e.code === 'Space' && !desk.fly && desk.grounded) desk.vel.y = 6.5;
});
document.addEventListener('keyup', (e) => desk.keys.delete(e.code));
let noteGrace = 0;
document.addEventListener('pointerlockchange', () => {
  if (desk.noteOpen) noteGrace = performance.now() + 60000;
  if (document.pointerLockElement === canvas) noteGrace = 0;
  if (desk.on && document.pointerLockElement !== canvas && !renderer.xr.isPresenting && !desk.noteOpen && performance.now() > noteGrace) {
    // Esc pressed: return to lobby
    desk.on = false; ui.hud.style.display = 'none'; ui.cross.style.display = 'none'; ui.lobby.style.display = '';
  }
});

function updateDesktop(dt) {
  const k = desk.keys;
  camera.position.set(0, 1.6, 0);
  camera.rotation.set(desk.pitch, desk.yaw, 0, 'YXZ');
  const fwd = new THREE.Vector3(-Math.sin(desk.yaw), 0, -Math.cos(desk.yaw));
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const want = new THREE.Vector3();
  if (k.has('KeyW')) want.add(fwd); if (k.has('KeyS')) want.sub(fwd);
  if (k.has('KeyD')) want.add(right); if (k.has('KeyA')) want.sub(right);
  const speed = (k.has('ShiftLeft') || k.has('ShiftRight')) ? 14 : 6;
  if (want.lengthSq() > 0) want.normalize().multiplyScalar(speed * (desk.fly ? 2.5 : 1));
  if (desk.fly) {
    desk.vel.set(want.x, (k.has('Space') ? 1 : 0) * speed * 1.5 - ((k.has('KeyC') || k.has('ControlLeft')) ? 1 : 0) * speed * 1.5, want.z);
  } else {
    const a = 1 - Math.exp(-dt * 10);
    desk.vel.x += (want.x - desk.vel.x) * a; desk.vel.z += (want.z - desk.vel.z) * a;
    desk.vel.y -= 18 * dt;
  }
  // body = sphere 0.45 m radius, centre 0.5 m above the rig origin
  const steps = Math.ceil(desk.vel.length() * dt / 0.15) || 1;
  desk.grounded = false;
  const n = new THREE.Vector3();
  for (let s = 0; s < steps; s++) {
    rig.position.addScaledVector(desk.vel, dt / steps);
    const c = rig.position.clone().add(new THREE.Vector3(0, 0.5, 0));
    const before = c.clone();
    if (world.collideSphere(c, 0.45, n)) {
      rig.position.add(c.sub(before));
      if (n.y > 0.5) { desk.grounded = true; if (desk.vel.y < 0) desk.vel.y = 0; }
      else { const into = desk.vel.dot(n); if (into < 0) desk.vel.addScaledVector(n, -into); }
    }
  }
  // fake hands in front of the camera (left-click to swipe the right one forward for tagging)
  desk.punch = Math.max(0, desk.punch - dt);
  const reach = desk.punch > 0 ? 0.65 : 0.38;
  camera.updateMatrixWorld();
  const L = new THREE.Vector3(-0.25, -0.3, -0.38).applyMatrix4(camera.matrixWorld);
  const R = new THREE.Vector3(0.25, -0.3 + (desk.punch > 0 ? 0.15 : 0), -reach).applyMatrix4(camera.matrixWorld);
  myHands[0].position.copy(L); myHands[1].position.copy(R);
  myHands.forEach((h) => (h.visible = true));
  if (desk.mark && marks) {
    const o = new THREE.Vector3(), d = new THREE.Vector3();
    camera.getWorldPosition(o); camera.getWorldDirection(d);
    const p = marks.aim(o, d);
    if (desk.drawing) marks.add(p);
  }
  return { l: L, r: R };
}

// ---------------- VR per-frame ----------------
let snapReady = true, respawnHeld = false;
const vrMark = { on: false, a: false, x: false, lt: false, drawing: false };
function updateVR(dt) {
  renderer.xr.updateCamera(camera);
  const headLocal = camera.position.clone();
  const lg = gripFor('left'), rg = gripFor('right');
  const handLocal = [lg && lg.visible ? lg.position.clone() : null, rg && rg.visible ? rg.position.clone() : null];
  loco.update(dt, headLocal, handLocal);

  ['left', 'right'].forEach((side, i) => {
    const h = loco.hands[i];
    myHands[i].visible = !!handLocal[i];
    myHands[i].position.copy(h.actual);
    if (h.justTouched) {
      const speed = Math.min(1, loco.velocity.length() / 5 + 0.3);
      tapSound(speed); buzz(side, 0.25 + speed * 0.4, 35);
    }
  });

  // watch follows the left controller
  if (lg && watch.mesh.parent !== lg) lg.add(watch.mesh);

  // right stick: snap turn around the head. B / Y: respawn.
  const rs = rg?.userData.source?.gamepad;
  if (rs) {
    const x = rs.axes[2] ?? 0;
    if (Math.abs(x) > 0.75 && snapReady) {
      snapReady = false;
      const ang = -Math.sign(x) * Math.PI / 6;
      rig.updateMatrixWorld();
      const headW = headLocal.clone().applyMatrix4(rig.matrixWorld);
      rig.position.sub(headW).applyAxisAngle(new THREE.Vector3(0, 1, 0), ang).add(headW);
      rig.rotateY(ang);
    } else if (Math.abs(x) < 0.3) snapReady = true;
  }
  // map marks: A = drawing on/off, X = change colour, hold right trigger = draw with the laser, left trigger = undo
  const lgp = lg?.userData.source?.gamepad, rgp = rs;
  const btn = (gp, i) => !!gp?.buttons?.[i]?.pressed;
  if (marks) {
    const a = btn(rgp, 4), x = btn(lgp, 4), lt = btn(lgp, 0), rt = btn(rgp, 0);
    if (a && !vrMark.a) {
      vrMark.on = !vrMark.on;
      if (!vrMark.on) { if (vrMark.drawing) { marks.cancel(); vrMark.drawing = false; } marks.hideAim(); laser.visible = false; }
      showToast(vrMark.on ? `${markInfo()}: hold trigger` : 'Drawing OFF', vrMark.on ? PRI[marks.pri].color : '#ffffff');
    }
    if (vrMark.on && x && !vrMark.x) { marks.cyclePri(); showToast(markInfo(), PRI[marks.pri].color, 1.5); }
    if (vrMark.on && lt && !vrMark.lt) showToast(marks.undo() ? 'Removed your last mark' : 'Nothing to undo', '#ffffff', 1.5);
    vrMark.a = a; vrMark.x = x; vrMark.lt = lt;
    const ray = rayFor('right');
    if (vrMark.on && ray) {
      const o = new THREE.Vector3(), q = new THREE.Quaternion();
      ray.getWorldPosition(o); ray.getWorldQuaternion(q);
      const d = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      const p = marks.aim(o, d);
      laser.visible = true; laser.material.color.set(PRI[marks.pri].color);
      laser.position.copy(o); laser.quaternion.copy(q); laser.scale.set(1, 1, p ? o.distanceTo(p) : 60);
      if (rt && !vrMark.drawing) { marks.begin(); vrMark.drawing = true; }
      if (vrMark.drawing) marks.add(p);
      if (!rt && vrMark.drawing) {
        vrMark.drawing = false;
        const n = marks.end();
        if (n) { showToast(`Mark ${n} saved`, PRI[marks.pri].color, 1.5); buzz('right', 0.4, 40); }
      }
    }
  }
  const pressB = [lg, rg].some((g) => g?.userData.source?.gamepad?.buttons?.[5]?.pressed);
  if (pressB && !respawnHeld) respawn();
  respawnHeld = pressB;
  if (rig.position.y < world.terrain.min - 20) respawn();

  return { l: handLocal[0] ? loco.hands[0].actual : null, r: handLocal[1] ? loco.hands[1].actual : null };
}

// handy for debugging from the browser console
window.__fylde = { rig, camera, desk, scene, get world() { return world; }, get game() { return game; }, get loco() { return loco; }, get marks() { return marks; } };

// ---------------- main loop ----------------
const clock = new THREE.Clock();
const headW = new THREE.Vector3(), headQ = new THREE.Quaternion();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (world && started) {
    let hands = null;
    if (renderer.xr.isPresenting) hands = updateVR(dt);
    else if (desk.on) hands = updateDesktop(dt);
    camera.getWorldPosition(headW);
    world.update(headW);
    sky.position.copy(headW);

    if (game) {
      camera.getWorldPosition(headW); camera.getWorldQuaternion(headQ);
      game.update(dt, TagGame.makePose(headW, headQ, hands?.l, hands?.r));
      for (const ev of game.events.splice(0)) {
        if (ev.type === 'tagged') { showToast(game.mode === 'classic' ? "You're IT!" : "You got caught! You're IT", IT_COLOR); tagSound(false); buzz('left', 1, 300); buzz('right', 1, 300); }
        else if (ev.type === 'tagger') { showToast('Tagged!', '#6fe08f', 1.5); tagSound(true); }
        else tapSound(0.5);
      }
      const it = game.amIt;
      myHandMat.color.set(it ? IT_COLOR : myColor);
      myHandMat.emissive.set(it ? '#5a0d00' : '#000000');
      const lines = [
        it ? "YOU'RE IT!" : (game.net ? 'Run!' : 'Fylde Tag'),
        game.net ? `Room ${roomCode}  -  ${game.count} player${game.count === 1 ? '' : 's'}` : 'Solo',
        game.message,
      ];
      if ((desk.mark || vrMark.on) && marks) lines[2] = markInfo();
      drawWatch(lines, it);
      if (desk.on) {
        const t = performance.now() < deskToastUntil ? `\n>> ${deskToast}` : '';
        ui.hud.textContent = `${lines[0]}\n${lines[1]}\n${lines[2]}${t}\n\nWASD move | mouse look | Space jump | F fly${desk.fly ? ' (ON)' : ''} | R respawn | ${desk.mark ? 'M drawing ON: hold click = draw, 1-4 colour, Z undo, N note' : 'click = tag swipe | M draw on map'}`;
      }
    }
    if (toast.mesh.visible && performance.now() > toastUntil) toast.mesh.visible = false;
  }
  renderer.render(scene, camera);
});
