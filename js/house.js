// A modelled house, from the player's reference photo of planner mark #9:
// detached mock-Tudor house, brick ground floor, black-and-white timbered gable wing on the right,
// a double garage with its own gable and a diamond brick pattern on the left, dark tiled roofs, a chimney.
import * as THREE from 'three';

let rs = 777;
const rnd = () => ((rs = (rs * 1664525 + 1013904223) >>> 0) / 4294967296);

function canvasTex(w, h, paint) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  paint(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}

function brickPaint(g, w, h, base, mortar, diamond) {
  g.fillStyle = mortar; g.fillRect(0, 0, w, h);
  const rows = 16, cols = diamond ? 8 : 4, rh = h / rows, cw = w / cols;
  for (let j = 0; j < rows; j++) for (let i = -1; i <= cols; i++) {
    const v = (rnd() - 0.5) * 30, x = i * cw + (j % 2) * cw / 2;
    let [r, gg, b] = base;
    if (diamond) { // diamonds of darker bricks
      const dx = Math.abs(((x + cw / 2) % (w / 2)) - w / 4) / (w / 4), dy = Math.abs(j * rh + rh / 2 - h / 2) / (h / 2);
      const d = dx + dy; if (d > 0.55 && d < 0.9) { r -= 40; gg -= 22; b -= 16; }
    }
    g.fillStyle = `rgb(${r + v | 0},${gg + v * 0.8 | 0},${b + v * 0.7 | 0})`;
    g.fillRect(Math.max(0, x + 1), j * rh + 1, cw - 2, rh - 2);
  }
}

let tex = null;
function textures() {
  if (tex) return tex;
  tex = {
    brick: canvasTex(128, 128, (g, w, h) => brickPaint(g, w, h, [142, 70, 46], '#b7a99a', false)),   // 1 m x 1 m
    diamond: canvasTex(256, 128, (g, w, h) => brickPaint(g, w, h, [150, 76, 50], '#b7a99a', true)),   // 2 m x 1 m
    tudor: canvasTex(128, 256, (g, w, h) => {                                                        // 1.2 m x 2.5 m
      g.fillStyle = '#f1efe8'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#2f231b';
      g.fillRect(0, 0, w, 10); g.fillRect(0, h - 12, w, 12); g.fillRect(0, h / 2 - 6, w, 12);
      g.fillRect(0, 0, 10, h); g.fillRect(w / 2 - 5, 0, 10, h);
    }),
    roof: canvasTex(128, 128, (g) => {                                                               // 1 m x 1 m
      g.fillStyle = '#1e2124'; g.fillRect(0, 0, 128, 128);
      for (let j = 0; j < 4; j++) for (let i = -1; i < 4; i++) {
        const v = (rnd() - 0.5) * 16; g.fillStyle = `rgb(${46 + v | 0},${49 + v | 0},${54 + v | 0})`;
        g.fillRect(i * 32 + (j % 2) * 16 + 1, j * 32 + 1, 30, 29);
      }
    }),
    garage: canvasTex(256, 128, (g, w, h) => {                                                       // the whole door
      g.fillStyle = '#2b1d17'; g.fillRect(0, 0, w, h);
      for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) {
        g.fillStyle = '#3a2820'; g.fillRect(i * 32 + 4, j * 32 + 4, 24, 24);
        g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(i * 32 + 4, j * 32 + 26, 24, 2);
      }
    }),
    window: canvasTex(128, 128, (g, w, h) => {                                                       // leaded casement
      g.fillStyle = '#4e3322'; g.fillRect(0, 0, w, h);
      const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#9fb4c2'); gr.addColorStop(0.5, '#3e5260'); gr.addColorStop(1, '#25313a');
      g.fillStyle = gr; g.fillRect(8, 8, w - 16, h - 16);
      g.strokeStyle = 'rgba(30,30,30,0.6)'; g.lineWidth = 1.5;
      for (let k = 0; k < w; k += 14) { g.beginPath(); g.moveTo(8, 8 + k); g.lineTo(8 + k, 8); g.stroke(); g.beginPath(); g.moveTo(w - 8 - k, 8); g.lineTo(w - 8, 8 + k); g.stroke(); }
      g.fillStyle = '#4e3322'; g.fillRect(w / 3 - 3, 0, 6, h); g.fillRect(2 * w / 3 - 3, 0, 6, h); g.fillRect(0, h * 0.3, w, 6);
    }),
    door: canvasTex(64, 128, (g, w) => {
      g.fillStyle = '#3a2418'; g.fillRect(0, 0, w, 128);
      g.fillStyle = '#6f8ea3'; g.fillRect(14, 12, w - 28, 40);
      g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(12, 64, w - 24, 24); g.fillRect(12, 94, w - 24, 24);
      g.fillStyle = '#c9b46a'; g.fillRect(w - 14, 70, 4, 10);
    }),
  };
  return tex;
}

class TexKit {
  constructor() { this.lists = new Map(); }
  tri(key, a, b, c, ta = [0, 0], tb = [1, 0], tc = [0.5, 1]) {
    let l = this.lists.get(key); if (!l) this.lists.set(key, (l = { p: [], t: [] }));
    l.p.push(...a, ...b, ...c); l.t.push(...ta, ...tb, ...tc);
  }
  quad(key, a, b, c, d, ta = [0, 0], tb = [1, 0], tc = [1, 1], td = [0, 1]) { this.tri(key, a, b, c, ta, tb, tc); this.tri(key, a, c, d, ta, tc, td); }
  meshes(matrix, mats) {
    const out = [];
    for (const [key, l] of this.lists) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(l.p, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(l.t, 2));
      g.computeVertexNormals(); g.applyMatrix4(matrix);
      out.push(new THREE.Mesh(g, mats[key]));
    }
    return out;
  }
}

/**
 * spec: { x, z, a }  local frame: u along the front, v into the plot (front faces -v, towards the road), y up.
 * helpers: { frame(x, y, z, a), cornersCollider(world, corners, y0, y1, extra), solidBlock(world, F, boxes) }
 */
export function addTudorHouse(world, spec, helpers) {
  const { x, z, a } = spec, y = world.ground(x, z), T = textures();
  const F = helpers.frame(x, y, z, a), K = new TexKit();
  const mats = {};
  for (const k of Object.keys(T)) mats[k] = new THREE.MeshLambertMaterial({ map: T[k], side: THREE.DoubleSide });
  mats.timber = new THREE.MeshLambertMaterial({ color: '#2f231b', side: THREE.DoubleSide });
  mats.stone = new THREE.MeshLambertMaterial({ color: '#d9d4c8', side: THREE.DoubleSide });
  const E = 0.03; // overlay offset so details sit on top of walls
  const faceV = (key, v, u0, u1, y0, y1, tw = 1, th = 1) =>
    K.quad(key, [u0, y0, v], [u1, y0, v], [u1, y1, v], [u0, y1, v], [u0 / tw, y0 / th], [u1 / tw, y0 / th], [u1 / tw, y1 / th], [u0 / tw, y1 / th]);
  const faceU = (key, u, v0, v1, y0, y1, tw = 1, th = 1) =>
    K.quad(key, [u, y0, v0], [u, y0, v1], [u, y1, v1], [u, y1, v0], [v0 / tw, y0 / th], [v1 / tw, y0 / th], [v1 / tw, y1 / th], [v0 / tw, y1 / th]);
  const pic = (key, along, at, s0, s1, y0, y1) => (along === 'v'
    ? K.quad(key, [s0, y0, at], [s1, y0, at], [s1, y1, at], [s0, y1, at])
    : K.quad(key, [at, y0, s0], [at, y0, s1], [at, y1, s1], [at, y1, s0]));
  const gableV = (key, v, u0, u1, y0, y1, tw = 1, th = 1) => { const um = (u0 + u1) / 2; K.tri(key, [u0, y0, v], [u1, y0, v], [um, y1, v], [u0 / tw, y0 / th], [u1 / tw, y0 / th], [um / tw, y1 / th]); };
  const gableU = (key, u, v0, v1, y0, y1, tw = 1, th = 1) => { const vm = (v0 + v1) / 2; K.tri(key, [u, y0, v0], [u, y0, v1], [u, y1, vm], [v0 / tw, y0 / th], [v1 / tw, y0 / th], [vm / tw, y1 / th]); };
  const roofAlongV = (u0, u1, v0, v1, ye, yr, o = 0.35) => {
    const um = (u0 + u1) / 2, sl = (yr - ye) / ((u1 - u0) / 2), yl = ye - o * sl, L = Math.hypot((u1 - u0) / 2 + o, yr - yl), D = v1 - v0 + 2 * o;
    K.quad('roof', [u0 - o, yl, v0 - o], [um, yr, v0 - o], [um, yr, v1 + o], [u0 - o, yl, v1 + o], [0, 0], [L, 0], [L, D], [0, D]);
    K.quad('roof', [u1 + o, yl, v0 - o], [um, yr, v0 - o], [um, yr, v1 + o], [u1 + o, yl, v1 + o], [0, 0], [L, 0], [L, D], [0, D]);
  };
  const roofAlongU = (u0, u1, v0, v1, ye, yr, o = 0.35) => {
    const vm = (v0 + v1) / 2, sl = (yr - ye) / ((v1 - v0) / 2), yl = ye - o * sl, L = Math.hypot((v1 - v0) / 2 + o, yr - yl), D = u1 - u0 + 2 * o;
    K.quad('roof', [u0 - o, yl, v0 - o], [u0 - o, yr, vm], [u1 + o, yr, vm], [u1 + o, yl, v0 - o], [0, 0], [L, 0], [L, D], [0, D]);
    K.quad('roof', [u0 - o, yl, v1 + o], [u0 - o, yr, vm], [u1 + o, yr, vm], [u1 + o, yl, v1 + o], [0, 0], [L, 0], [L, D], [0, D]);
  };

  // main block: 2 storeys, ridge along u (gable ends at the sides)
  const M = { u0: -3.5, u1: 6.6, v0: 0, v1: 9.5, ye: 5.2, yr: 8.6 };
  faceV('brick', M.v0, -0.6, 1.2, -0.5, M.ye);
  faceV('brick', M.v0, M.u0, -0.6, 2.6, M.ye);
  faceV('brick', M.v1, M.u0, M.u1, -0.5, M.ye);
  faceU('brick', M.u0, 4.0, M.v1, -0.5, M.ye); faceU('brick', M.u0, M.v0, 4.0, 2.6, M.ye);
  faceU('brick', M.u1, 0, M.v1, -0.5, M.ye);
  gableU('brick', M.u0, M.v0, M.v1, M.ye, M.yr); gableU('brick', M.u1, M.v0, M.v1, M.ye, M.yr);
  roofAlongU(M.u0, M.u1, M.v0, M.v1, M.ye, M.yr);
  // right wing: projects forward, Tudor first floor and front gable, ridge along v
  const R = { u0: 1.2, u1: 6.6, v0: -1.2, v1: 6.0, ye: 5.2, yr: 8.0 };
  faceV('brick', R.v0, R.u0, R.u1, -0.5, 2.7);
  faceV('tudor', R.v0 - E, R.u0, R.u1, 2.7, R.ye, 1.2, 2.5);
  faceU('brick', R.u1 + E, R.v0, 0, -0.5, 2.7); faceU('tudor', R.u1 + 2 * E, R.v0, 0, 2.7, R.ye, 1.2, 2.5);
  faceU('brick', R.u0, R.v0, 0, -0.5, 2.7); faceU('tudor', R.u0 - E, R.v0, 0, 2.7, R.ye, 1.2, 2.5);
  gableV('tudor', R.v0 - E, R.u0, R.u1, R.ye, R.yr, 1.2, 2.5);
  pic('timber', 'v', R.v0 - 2 * E, R.u0 - 0.1, R.u1 + 0.1, 2.62, 2.78);
  roofAlongV(R.u0, R.u1, R.v0, R.v1, R.ye, R.yr);
  // double garage on the left: single storey, front gable with a timbered apex, ridge along v
  const G = { u0: -6.6, u1: -0.6, v0: -2.0, v1: 4.0, ye: 2.6, yr: 5.0 };
  faceV('brick', G.v0, G.u0, G.u1, -0.5, G.ye);
  faceV('diamond', G.v0 - E, G.u0 + 0.6, G.u1 - 0.6, 2.15, G.ye, 2, 1);
  gableV('diamond', G.v0, G.u0, G.u1, G.ye, G.yr, 2, 1);
  K.tri('tudor', [G.u0 + 1.7, G.yr - 1.25, G.v0 - E], [G.u1 - 1.7, G.yr - 1.25, G.v0 - E], [(G.u0 + G.u1) / 2, G.yr - 0.05, G.v0 - E], [0, 0], [1.2, 0], [0.6, 0.6]);
  pic('timber', 'v', G.v0 - 2 * E, G.u0 + 1.6, G.u1 - 1.6, G.yr - 1.32, G.yr - 1.18);
  faceU('brick', G.u0, G.v0, G.v1, -0.5, G.ye);
  faceU('brick', G.u1, G.v0, M.v0, -0.5, G.ye);
  faceV('brick', G.v1, G.u0, M.u0, -0.5, G.ye);
  gableV('brick', G.v1, G.u0, G.u1, G.ye, G.yr);
  roofAlongV(G.u0, G.u1, G.v0, G.v1, G.ye, G.yr);
  pic('garage', 'v', G.v0 - 2 * E, G.u0 + 0.75, G.u1 - 0.75, 0, 2.1);
  // porch: front door under a small lean-to canopy
  pic('door', 'v', M.v0 - E, -0.1, 0.85, 0, 2.05);
  K.quad('roof', [-0.6, 3.0, M.v0], [1.2, 3.0, M.v0], [1.2, 2.55, -1.1], [-0.6, 2.55, -1.1], [0, 0], [1.8, 0], [1.8, 1.2], [0, 1.2]);
  pic('stone', 'v', -1.1, -0.6, 1.2, 0, 0.12);
  // windows: brown leaded casements
  pic('window', 'v', R.v0 - 2 * E, 2.2, 5.6, 0.85, 2.2);
  pic('window', 'v', R.v0 - 3 * E, 2.5, 5.3, 3.25, 4.45);
  pic('window', 'v', M.v0 - E, -0.35, 0.95, 3.5, 4.55);
  pic('window', 'v', M.v0 - E, -2.7, -1.6, 4.05, 4.95);
  for (const [u0, u1] of [[-2.8, -1.4], [0.2, 1.8], [3.4, 5.0]]) pic('window', 'v', M.v1 + E, u0, u1, 3.4, 4.6);
  for (const [u0, u1] of [[-2.2, -0.2], [2.6, 5.2]]) pic('window', 'v', M.v1 + E, u0, u1, 0.9, 2.2);
  pic('window', 'u', M.u1 + E, 7.0, 8.2, 3.4, 4.5);
  // chimney on the right-hand gable
  const C = { u0: 6.6, u1: 7.2, v0: 4.2, v1: 5.3 };
  faceV('brick', C.v0, C.u0, C.u1, -0.5, 9.7); faceV('brick', C.v1, C.u0, C.u1, -0.5, 9.7);
  faceU('brick', C.u1, C.v0, C.v1, -0.5, 9.7);
  K.quad('stone', [C.u0, 9.7, C.v0], [C.u1, 9.7, C.v0], [C.u1, 9.7, C.v1], [C.u0, 9.7, C.v1]);

  const ch = world._chunk(x, z);
  for (const m of K.meshes(F.m, mats)) ch.near.add(m);
  helpers.farBlocks(world, F, [[10.1, 5.2, 9.5, 1.55, 2.6, 4.75], [6, 2.6, 6, -3.6, 1.3, 1]], '#8e4a33', ch);

  // colliders: walls plus sloped roofs you can climb on
  const c = Math.cos(a), s = Math.sin(a), U = [c, -s], V = [s, c];
  const block = (u0, u1, v0, v1, ye, yr, alongU) => {
    const corners = [F.w(u0, v0), F.w(u1, v0), F.w(u1, v1), F.w(u0, v1)];
    const [cx, cz] = F.w((u0 + u1) / 2, (v0 + v1) / 2), dir = alongU ? U : V, hw = (alongU ? (v1 - v0) : (u1 - u0)) / 2;
    helpers.cornersCollider(world, corners, y - 1, y + yr, { eave: y + ye, roof: { cx, cz, ux: dir[0], uz: dir[1], hl: 1000, hw, eave: y + ye, rh: yr - ye } });
  };
  block(M.u0, M.u1, M.v0, M.v1, M.ye, M.yr, true);
  block(R.u0, R.u1, R.v0, M.v0 + 0.01, R.ye, R.yr, false);
  block(G.u0, G.u1, G.v0, G.v1, G.ye, G.yr, false);
  helpers.cornersCollider(world, [F.w(C.u0, C.v0), F.w(C.u1, C.v0), F.w(C.u1, C.v1), F.w(C.u0, C.v1)], y - 1, y + 9.7);
}
