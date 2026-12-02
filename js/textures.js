// Procedural textures painted on canvases at load time (no image files needed).
import * as THREE from 'three';

export const ATLAS_COLS = 8, ATLAS_ROWS = 4, TILE = 256;

// Tile indices in the atlas
export const T = {
  // wall materials: window tile = base, door tile = base + 1
  brickRed: 0, brickDark: 2, brickBuff: 4, renderWhite: 6, renderCream: 8, pebbledash: 10,
  garage: 12, brickPlain: 13, office: 14, cladding: 15, church: 16, school: 17,
  roofBrown: 18, roofSlate: 19, roofRed: 20, flatRoof: 21,
  // plain (side wall) versions of the six house wall materials
  plainRed: 22, plainDark: 23, plainBuff: 24, plainWhite: 25, plainCream: 26, plainPebble: 27,
  // public buildings: health centre / library panels, sports or pool hall, glazed atrium, entrance doors
  civic: 28, hall: 29, glass: 30, entrance: 31,
};
export const HOUSE_WALLS = [
  { win: T.brickRed, plain: T.plainRed, w: 5 },
  { win: T.brickDark, plain: T.plainDark, w: 2 },
  { win: T.brickBuff, plain: T.plainBuff, w: 2 },
  { win: T.renderWhite, plain: T.plainWhite, w: 3 },
  { win: T.renderCream, plain: T.plainCream, w: 2 },
  { win: T.pebbledash, plain: T.plainPebble, w: 3 },
];

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const hex = (r, g, b) => `rgb(${r | 0},${g | 0},${b | 0})`;

function brick(g, x0, y0, base, mortar, r) {
  g.fillStyle = mortar; g.fillRect(x0, y0, TILE, TILE);
  const rows = 43, cols = 14, rh = TILE / rows, cw = TILE / cols;
  for (let j = 0; j < rows; j++) {
    const off = (j % 2) * cw / 2;
    for (let i = -1; i < cols + 1; i++) {
      const v = (r() - 0.5) * 34, k = r() < 0.08 ? -25 : 0;
      g.fillStyle = hex(base[0] + v + k, base[1] + v * 0.8 + k, base[2] + v * 0.7 + k);
      const x = x0 + i * cw + off;
      const xa = Math.max(x0, x + 0.6), xb = Math.min(x0 + TILE, x + cw - 0.6);
      if (xb > xa) g.fillRect(xa, y0 + j * rh + 0.6, xb - xa, rh - 1.2);
    }
  }
}
function render(g, x0, y0, base, speck, r) {
  g.fillStyle = hex(...base); g.fillRect(x0, y0, TILE, TILE);
  for (let i = 0; i < (speck ? 5000 : 1600); i++) {
    const v = (r() - 0.5) * (speck ? 60 : 22);
    g.fillStyle = hex(base[0] + v, base[1] + v, base[2] + v);
    const s = speck ? 1 + r() * 2.2 : 2 + r() * 3;
    g.fillRect(x0 + r() * TILE, y0 + r() * TILE, s, s);
  }
}
// uPVC window: white frame, dark glass with sky reflection, sill
function windowAt(g, x, y, w, h) {
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x - 3, y - 3, w + 6, h + 10);
  g.fillStyle = '#f2f2ee'; g.fillRect(x, y, w, h);
  const gx = x + 6, gy = y + 6, gw = w - 12, gh = h - 12;
  const grad = g.createLinearGradient(gx, gy, gx + gw, gy + gh);
  grad.addColorStop(0, '#9fb8cc'); grad.addColorStop(0.45, '#3d5568'); grad.addColorStop(1, '#23323f');
  g.fillStyle = grad; g.fillRect(gx, gy, gw, gh);
  g.fillStyle = '#f2f2ee'; g.fillRect(x + w / 2 - 3, y, 6, h); g.fillRect(x, y + h * 0.32, w / 2, 5);
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.beginPath(); g.moveTo(gx, gy + gh * 0.6); g.lineTo(gx + gw * 0.35, gy); g.lineTo(gx + gw * 0.5, gy); g.lineTo(gx, gy + gh * 0.9); g.fill();
  g.fillStyle = '#d9d6cf'; g.fillRect(x - 6, y + h, w + 12, 7);
}
function door(g, x0, y0, color) {
  const w = 82, h = 175, x = x0 + TILE / 2 - w / 2, y = y0 + TILE - h;
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(x - 6, y - 6, w + 12, h + 6);
  g.fillStyle = '#efefea'; g.fillRect(x - 3, y - 3, w + 6, h + 3);
  g.fillStyle = color; g.fillRect(x + 3, y + 3, w - 6, h - 3);
  g.fillStyle = '#6d8296'; g.fillRect(x + 18, y + 14, w - 36, 46);
  g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x + 14, y + 74, w - 28, 40); g.fillRect(x + 14, y + 122, w - 28, 40);
  g.fillStyle = '#c9b46a'; g.fillRect(x + w - 18, y + 100, 6, 14);
  g.fillStyle = '#bdb9b0'; g.fillRect(x - 14, y0 + TILE - 6, w + 28, 6); // step
}

export function makeAtlas() {
  const c = document.createElement('canvas');
  c.width = ATLAS_COLS * TILE; c.height = ATLAS_ROWS * TILE;
  const g = c.getContext('2d');
  const r = rng(99);
  const at = (i) => [(i % ATLAS_COLS) * TILE, Math.floor(i / ATLAS_COLS) * TILE];

  const walls = [
    (x, y) => brick(g, x, y, [150, 72, 50], '#b9ab9a', r),
    (x, y) => brick(g, x, y, [112, 62, 46], '#9c9083', r),
    (x, y) => brick(g, x, y, [196, 160, 112], '#d6cbb8', r),
    (x, y) => render(g, x, y, [236, 234, 226], false, r),
    (x, y) => render(g, x, y, [228, 214, 182], false, r),
    (x, y) => render(g, x, y, [190, 186, 176], true, r),
  ];
  const doorColors = ['#f3f3ef', '#2a2f36', '#7a1f24', '#24395e', '#2f4a36', '#f3f3ef'];
  walls.forEach((paint, k) => {
    // window tile: one storey, a window in the middle
    let [x, y] = at(k * 2); paint(x, y); windowAt(g, x + 70, y + 62, 116, 112);
    // door tile: door + small window above (fan light handled by door glass)
    [x, y] = at(k * 2 + 1); paint(x, y); door(g, x, y, doorColors[k]);
    // plain tile
    [x, y] = at(22 + k); paint(x, y);
  });
  // garage: plain brick with up-and-over door
  { const [x, y] = at(T.garage); brick(g, x, y, [150, 72, 50], '#b9ab9a', r);
    g.fillStyle = '#e8e6df'; g.fillRect(x + 28, y + 40, 200, 216);
    for (let i = 0; i < 10; i++) { g.fillStyle = i % 2 ? '#d8d6cf' : '#ecebe6'; g.fillRect(x + 34, y + 46 + i * 21, 188, 21); } }
  { const [x, y] = at(T.brickPlain); brick(g, x, y, [150, 72, 50], '#b9ab9a', r); }
  // office / college: panels + big glass
  { const [x, y] = at(T.office); g.fillStyle = '#c9ced3'; g.fillRect(x, y, TILE, TILE);
    const grad = g.createLinearGradient(x, y, x + TILE, y + TILE); grad.addColorStop(0, '#8fb0c8'); grad.addColorStop(1, '#2f4658');
    g.fillStyle = grad; g.fillRect(x + 10, y + 40, TILE - 20, 170);
    g.fillStyle = '#d8dde1'; for (let i = 0; i < 4; i++) g.fillRect(x + 10 + i * 79, y + 40, 6, 170);
    g.fillStyle = '#9aa3aa'; g.fillRect(x, y + 222, TILE, 10); }
  // industrial ribbed cladding
  { const [x, y] = at(T.cladding); for (let i = 0; i < 32; i++) { g.fillStyle = i % 2 ? '#8c979e' : '#a2acb2'; g.fillRect(x + i * 8, y, 8, TILE); } }
  // church: sandstone blocks + arched window
  { const [x, y] = at(T.church); g.fillStyle = '#8d8270'; g.fillRect(x, y, TILE, TILE);
    for (let j = 0; j < 12; j++) for (let i = 0; i < 6; i++) { const v = (r() - 0.5) * 30; g.fillStyle = hex(168 + v, 154 + v, 128 + v); g.fillRect(x + i * 43 + (j % 2) * 20 + 1, y + j * 21.33 + 1, 41, 19); }
    g.fillStyle = '#3b4652'; g.beginPath(); g.moveTo(x + 98, y + 220); g.lineTo(x + 98, y + 90); g.arc(x + 128, y + 90, 30, Math.PI, 0); g.lineTo(x + 158, y + 220); g.fill(); }
  // school: modern brick with wide windows
  { const [x, y] = at(T.school); brick(g, x, y, [140, 80, 60], '#b0a495', r);
    g.fillStyle = '#e9e9e4'; g.fillRect(x + 12, y + 70, TILE - 24, 110);
    g.fillStyle = '#3e5668'; g.fillRect(x + 18, y + 76, TILE - 36, 98);
    g.fillStyle = '#e9e9e4'; for (let i = 1; i < 4; i++) g.fillRect(x + 12 + i * 58, y + 70, 5, 110); }
  // roof tiles
  const roof = (i, base, slate) => {
    const [x, y] = at(i); g.fillStyle = hex(base[0] * 0.55, base[1] * 0.55, base[2] * 0.55); g.fillRect(x, y, TILE, TILE);
    const rows = 16, cols = slate ? 12 : 10, rh = TILE / rows, cw = TILE / cols;
    for (let j = 0; j < rows; j++) for (let k = -1; k <= cols; k++) {
      const v = (r() - 0.5) * 26; const xx = x + k * cw + (j % 2) * cw / 2;
      const xa = Math.max(x, xx + 1), xb = Math.min(x + TILE, xx + cw - 1);
      if (xb <= xa) continue;
      const gr = g.createLinearGradient(0, y + j * rh, 0, y + (j + 1) * rh);
      gr.addColorStop(0, hex(base[0] + v + 12, base[1] + v + 12, base[2] + v + 12)); gr.addColorStop(1, hex(base[0] + v - 18, base[1] + v - 18, base[2] + v - 18));
      g.fillStyle = gr; g.fillRect(xa, y + j * rh + 1, xb - xa, rh - 2);
    }
  };
  roof(T.roofBrown, [118, 86, 68], false);
  roof(T.roofSlate, [86, 90, 98], true);
  roof(T.roofRed, [150, 74, 56], false);
  { const [x, y] = at(T.flatRoof); render(g, x, y, [112, 112, 110], true, r); }
  // modern public building, one storey per tile: light render panels, ribbon window, grey cladding band
  { const [x, y] = at(T.civic); render(g, x, y, [226, 228, 224], false, r);
    g.fillStyle = 'rgba(0,0,0,0.10)'; for (let i = 0; i < 4; i++) g.fillRect(x + i * 64, y, 2, TILE); g.fillRect(x, y + 128, TILE, 2);
    g.fillStyle = '#6f7b84'; g.fillRect(x, y + 212, TILE, 44);
    g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x, y + 212, TILE, 4);
    const gr = g.createLinearGradient(x, y + 58, x + TILE, y + 188); gr.addColorStop(0, '#8aa6ba'); gr.addColorStop(0.5, '#3c5466'); gr.addColorStop(1, '#22313d');
    g.fillStyle = '#4a545b'; g.fillRect(x, y + 54, TILE, 140);
    g.fillStyle = gr; g.fillRect(x, y + 60, TILE, 128);
    g.fillStyle = '#b7bec4'; for (let i = 0; i < 4; i++) g.fillRect(x + i * 64 - 2, y + 54, 5, 140);
    g.fillStyle = 'rgba(255,255,255,0.14)';
    g.beginPath(); g.moveTo(x + 10, y + 188); g.lineTo(x + 70, y + 60); g.lineTo(x + 100, y + 60); g.lineTo(x + 40, y + 188); g.fill(); }
  // sports / pool hall, one tile = whole wall height: blockwork base, profiled cladding, high glazing strip, coping
  { const [x, y] = at(T.hall);
    for (let i = 0; i < 64; i++) { g.fillStyle = i % 2 ? '#c4cacf' : '#d3d8dc'; g.fillRect(x + i * 4, y, 4, TILE); }
    g.fillStyle = '#7d8a93'; g.fillRect(x, y, TILE, 12);
    const gr = g.createLinearGradient(x, y + 20, x, y + 62); gr.addColorStop(0, '#9fb8cc'); gr.addColorStop(1, '#2c3e4c');
    g.fillStyle = '#4b555c'; g.fillRect(x, y + 18, TILE, 48);
    g.fillStyle = gr; g.fillRect(x, y + 22, TILE, 40);
    g.fillStyle = '#b7bec4'; for (let i = 0; i < 6; i++) g.fillRect(x + i * 43, y + 18, 4, 48);
    g.fillStyle = '#2f6f8f'; g.fillRect(x, y + 150, TILE, 8);
    for (let j = 0; j < 14; j++) for (let i = -1; i < 9; i++) {
      const v = (r() - 0.5) * 18; g.fillStyle = hex(122 + v, 126 + v, 128 + v);
      g.fillRect(x + i * 32 + (j % 2) * 16 + 1, y + 160 + j * 7 + 1, 30, 5); } }
  // curtain-wall glazing (atrium / entrance hall), one storey per tile
  { const [x, y] = at(T.glass);
    const gr = g.createLinearGradient(x, y, x + TILE, y + TILE); gr.addColorStop(0, '#a9c3d4'); gr.addColorStop(0.5, '#47637a'); gr.addColorStop(1, '#26384a');
    g.fillStyle = gr; g.fillRect(x, y, TILE, TILE);
    g.fillStyle = 'rgba(255,255,255,0.13)';
    g.beginPath(); g.moveTo(x, y + 200); g.lineTo(x + 120, y); g.lineTo(x + 170, y); g.lineTo(x, y + 256); g.fill();
    g.fillStyle = '#c9ced2'; for (let i = 0; i < 4; i++) g.fillRect(x + i * 64 - 3, y, 6, TILE);
    g.fillRect(x, y, TILE, 6); g.fillRect(x, y + 150, TILE, 5); }
  // entrance: glazed sliding doors under a canopy
  { const [x, y] = at(T.entrance);
    const gr = g.createLinearGradient(x, y, x + TILE, y + TILE); gr.addColorStop(0, '#a9c3d4'); gr.addColorStop(0.5, '#47637a'); gr.addColorStop(1, '#26384a');
    g.fillStyle = gr; g.fillRect(x, y, TILE, TILE);
    g.fillStyle = '#c9ced2'; for (let i = 0; i < 4; i++) g.fillRect(x + i * 64 - 3, y, 6, TILE);
    g.fillStyle = '#5a6670'; g.fillRect(x, y + 40, TILE, 22);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x, y + 62, TILE, 10);
    g.fillStyle = '#1d2a35'; g.fillRect(x + 64, y + 86, 128, 170);
    g.fillStyle = '#9db3c4'; g.fillRect(x + 70, y + 92, 56, 164); g.fillRect(x + 130, y + 92, 56, 164);
    g.fillStyle = '#f2f2ee'; g.font = 'bold 22px sans-serif'; g.textAlign = 'center'; g.fillText('WELCOME', x + 128, y + 30); }

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Lambert material that samples one atlas tile per vertex ("tile" attribute) and repeats it.
export function makeAtlasMaterial(atlas) {
  const m = new THREE.MeshLambertMaterial({ map: atlas, vertexColors: true });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float tile;\nvarying vec2 vTileOff;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vTileOff = vec2(mod(tile, ${ATLAS_COLS}.0) / ${ATLAS_COLS}.0, 1.0 - (floor(tile / ${ATLAS_COLS}.0) + 1.0) / ${ATLAS_ROWS}.0);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vTileOff;')
      .replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec2 tsz = vec2(1.0 / ${ATLAS_COLS}.0, 1.0 / ${ATLAS_ROWS}.0);
          vec2 pad = tsz * (3.0 / ${TILE}.0);
          vec2 tuv = vTileOff + pad + fract(vMapUv) * (tsz - 2.0 * pad);
          vec4 sampledDiffuseColor = textureGrad(map, tuv, dFdx(vMapUv) * tsz, dFdy(vMapUv) * tsz);
          diffuseColor *= sampledDiffuseColor;
        #endif`);
  };
  return m;
}

// Tileable greyscale noise used under grass, tarmac and paving (multiplied by vertex colour).
export function makeGroundTexture() {
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'), r = rng(5);
  g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 260; i++) { // soft blotches
    const x = r() * S, y = r() * S, rad = 8 + r() * 30, v = 200 + r() * 55;
    for (const [dx, dy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      const gr = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, rad);
      gr.addColorStop(0, `rgba(${v},${v},${v},0.35)`); gr.addColorStop(1, `rgba(${v},${v},${v},0)`);
      g.fillStyle = gr; g.fillRect(x + dx - rad, y + dy - rad, rad * 2, rad * 2);
    }
  }
  for (let i = 0; i < 9000; i++) { const v = 150 + r() * 105; g.fillStyle = hex(v, v, v); g.fillRect(r() * S, r() * S, 1.5, 1.5); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
