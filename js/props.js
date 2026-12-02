// Hand-placed extras on top of the surveyed map: playground equipment and a shop you can walk into.
// Each one adds meshes to its chunk and colliders to the world so you can climb, swing and walk on them.
import * as THREE from 'three';

/** Collects coloured boxes/cylinders in a prop's local frame, then bakes them into one world-space mesh. */
class Kit {
  constructor() { this.parts = []; }
  _col(g, color) {
    if (g.index) g = g.toNonIndexed();
    const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    if (g.attributes.uv) g.deleteAttribute('uv');
    this.parts.push(g);
    return g;
  }
  box(w, h, d, x, y, z, color, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); return this._col(g, color);
  }
  /** cylinder from point a to point b (local coords) */
  rod(a, b, r, color, seg = 6) {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), len = d.length();
    const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
    return this._col(g, color);
  }
  geometry(matrix) {
    let n = 0; for (const g of this.parts) n += g.attributes.position.count;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
    let o = 0;
    for (const g of this.parts) {
      g.applyMatrix4(matrix);
      pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); col.set(g.attributes.color.array, o * 3);
      o += g.attributes.position.count;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return out;
  }
}

const solidMat = new THREE.MeshLambertMaterial({ vertexColors: true });

/** Local frame helper: origin (x, y, z), rotation a about Y. */
function frame(x, y, z, a) {
  const m = new THREE.Matrix4().makeRotationY(a); m.setPosition(x, y, z);
  const c = Math.cos(a), s = Math.sin(a);
  // local (u, v) on the ground -> world (x, z); three's rotateY maps (u,0,v) to (u c + v s, -u s + v c)
  const w = (u, v) => [x + u * c + v * s, z - u * s + v * c];
  return { m, w };
}

/** Axis-aligned-in-local-frame solid block collider (a prism the world already knows how to collide with). */
function blockCollider(world, F, u0, u1, v0, v1, y0, y1, extra = {}) {
  const p = [F.w(u0, v0), F.w(u1, v0), F.w(u1, v1), F.w(u0, v1)];
  const f = new Float32Array(8); let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  p.forEach(([x, z], i) => { f[i * 2] = x; f[i * 2 + 1] = z; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); });
  world._addCollider({ pts: f, base: y0, h: y1, eave: y1, roof: null, minX: x0, maxX: x1, minZ: z0, maxZ: z1, ...extra });
}

// ------------------------------------------------------------------ playground
export function addSwing(world, x, z, a) {
  const y = world.ground(x, z), F = frame(x, y, z, a), k = new Kit();
  const frameCol = '#2e6b3f', H = 2.3, L = 1.85;
  for (const s of [-1, 1]) {
    k.rod([s * L, 0, -0.95], [s * L, H, 0], 0.045, frameCol);
    k.rod([s * L, 0, 0.95], [s * L, H, 0], 0.045, frameCol);
    world._addPole({ x: F.w(s * L, -0.5)[0], z: F.w(s * L, -0.5)[1], base: y, trunkR: 0.06, trunkH: y + H, cy: -1000, cr: 0 });
    world._addPole({ x: F.w(s * L, 0.5)[0], z: F.w(s * L, 0.5)[1], base: y, trunkR: 0.06, trunkH: y + H, cy: -1000, cr: 0 });
  }
  k.rod([-L - 0.1, H, 0], [L + 0.1, H, 0], 0.055, frameCol);
  blockCollider(world, F, -L, L, -0.06, 0.06, y + H - 0.06, y + H + 0.06);
  for (const sx of [-0.8, 0.8]) {             // a double swing: two seats
    for (const cx of [-0.21, 0.21]) k.rod([sx + cx, H, 0], [sx + cx, 0.5, 0], 0.012, '#9aa0a6', 4);
    k.box(0.48, 0.05, 0.18, sx, 0.47, 0, '#1d1f22');
    blockCollider(world, F, sx - 0.24, sx + 0.24, -0.09, 0.09, y + 0.44, y + 0.5);
  }
  world._chunk(x, z).near.add(new THREE.Mesh(k.geometry(F.m), solidMat));
}

export function addClimbingFrame(world, x, z, a) {
  const y = world.ground(x, z), F = frame(x, y, z, a), k = new Kit();
  const post = '#7a5a3c', panel = '#c0392b', deck = '#8a6a48', P = 0.6, D = 0.95, T = 2.0;
  for (const [u, v] of [[-P, -P], [P, -P], [P, P], [-P, P]]) {
    k.box(0.09, T, 0.09, u, T / 2, v, post);
    const [px, pz] = F.w(u, v); world._addPole({ x: px, z: pz, base: y, trunkR: 0.07, trunkH: y + T, cy: -1000, cr: 0 });
  }
  k.box(1.3, 0.06, 1.3, 0, D, 0, deck);                       // platform
  blockCollider(world, F, -0.65, 0.65, -0.65, 0.65, y + D - 0.05, y + D + 0.03);
  k.box(1.25, 0.55, 0.04, 0, D + 0.35, -P, panel);              // side panels
  k.box(0.04, 0.55, 1.25, -P, D + 0.35, 0, panel);
  blockCollider(world, F, -0.65, 0.65, -P - 0.03, -P + 0.03, y + D, y + D + 0.62);
  blockCollider(world, F, -P - 0.03, -P + 0.03, -0.65, 0.65, y + D, y + D + 0.62);
  k.box(1.3, 0.05, 1.3, 0, T, 0, '#2e6b3f');                    // little roof
  blockCollider(world, F, -0.68, 0.68, -0.68, 0.68, y + T - 0.03, y + T + 0.03);
  // ladder up the front
  for (const s of [-0.25, 0.25]) k.rod([s, 0, P + 0.55], [s, D, P], 0.03, post);
  for (let i = 1; i <= 3; i++) { const t = i / 4; k.rod([-0.25, D * t, P + 0.55 * (1 - t)], [0.25, D * t, P + 0.55 * (1 - t)], 0.022, '#c9cdd1'); }
  // short slide off the open side
  const sl = new THREE.Vector3(1.75, -D + 0.25, 0), len = sl.length(), ang = Math.atan2(sl.y, sl.x);
  const g = k.box(len, 0.05, 0.5, 0, 0, 0, '#f2c230');
  g.rotateZ(ang); g.translate(P + sl.x / 2, D + sl.y / 2, 0);
  for (const s of [-0.26, 0.26]) { const e = k.box(len, 0.14, 0.03, 0, 0, 0, '#f2c230'); e.rotateZ(ang); e.translate(P + sl.x / 2, D + sl.y / 2 + 0.07, s); }
  world._chunk(x, z).near.add(new THREE.Mesh(k.geometry(F.m), solidMat));
}

function cornersCollider(world, corners, y0, y1, extra = {}) {
  const f = new Float32Array(corners.length * 2); let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  corners.forEach(([x, z], i) => { f[i * 2] = x; f[i * 2 + 1] = z; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); });
  world._addCollider({ pts: f, base: y0, h: y1, eave: y1, roof: null, minX: x0, maxX: x1, minZ: z0, maxZ: z1, ...extra });
}
function addWall(world, ax, az, bx, bz, y0, h) {
  const id = world.fences.push({ ax, az, bx, bz, ya: y0, yb: y0, h }) - 1;
  const C = 16;
  for (let gx = Math.floor((Math.min(ax, bx) - 0.5) / C); gx <= Math.floor((Math.max(ax, bx) + 0.5) / C); gx++)
    for (let gz = Math.floor((Math.min(az, bz) - 0.5) / C); gz <= Math.floor((Math.max(az, bz) + 0.5) / C); gz++) world._cell(gx, gz).f.push(id);
}

// ------------------------------------------------------------------ shop you can walk into
function canvasTex(w, h, paint) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  paint(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}
const rnd = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
const PRODUCT = ['#d62828', '#f77f00', '#fcbf49', '#2a9d8f', '#264653', '#e9c46a', '#6a4c93', '#1982c4', '#8ac926', '#ff595e', '#ffffff', '#3d405b'];

function shelfTexture() { // 4 shelves of packets, tins and bottles; one tile = 1 m wide x 1.6 m tall
  return canvasTex(256, 410, (g, w, h) => {
    g.fillStyle = '#e8e8e4'; g.fillRect(0, 0, w, h);
    const rows = 4, rh = h / rows;
    for (let r = 0; r < rows; r++) {
      const y1 = (r + 1) * rh - 10;
      g.fillStyle = '#5b6770'; g.fillRect(0, y1, w, 10);                    // shelf edge
      let x = 2;
      while (x < w - 4) {
        const kind = rnd(), pw = 12 + rnd() * 22, ph = rh * (0.45 + rnd() * 0.4), col = PRODUCT[Math.floor(rnd() * PRODUCT.length)];
        const n = 1 + Math.floor(rnd() * 3);
        for (let i = 0; i < n && x < w - 4; i++) {
          g.fillStyle = col;
          if (kind < 0.25) { g.fillRect(x, y1 - ph * 0.7, pw * 0.8, ph * 0.7); g.fillRect(x + pw * 0.25, y1 - ph, pw * 0.3, ph * 0.3); } // bottle
          else g.fillRect(x, y1 - ph, pw, ph);
          g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x + 2, y1 - ph * 0.6, pw * 0.6, ph * 0.15);
          x += pw + 2;
        }
        x += 2;
      }
      g.fillStyle = '#f5d33a'; for (let px = 20; px < w; px += 64) g.fillRect(px, y1 + 1, 18, 8);   // price labels
    }
  });
}
function chillerTexture() { // glass doors with lit drinks behind; one tile = one 0.8 m door x 2 m
  return canvasTex(128, 320, (g, w, h) => {
    g.fillStyle = '#dfe9ef'; g.fillRect(0, 0, w, h);
    for (let r = 0; r < 5; r++) {
      const y1 = 30 + (r + 1) * 52;
      g.fillStyle = '#b8c2c8'; g.fillRect(6, y1, w - 12, 4);
      for (let x = 10; x < w - 14; x += 13) {
        g.fillStyle = PRODUCT[Math.floor(rnd() * PRODUCT.length)];
        g.fillRect(x, y1 - 34, 9, 34); g.fillRect(x + 3, y1 - 42, 3, 8);
      }
    }
    g.strokeStyle = '#2b2f33'; g.lineWidth = 8; g.strokeRect(4, 4, w - 8, h - 8);
    g.fillStyle = '#2b2f33'; g.fillRect(w - 18, h * 0.45, 5, 40);
    g.fillStyle = '#1f6f3a'; g.fillRect(4, 4, w - 8, 24);
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(10, 200); g.lineTo(80, 30); g.lineTo(100, 30); g.lineTo(30, 200); g.fill();
  });
}
function floorTexture() {
  return canvasTex(128, 128, (g) => {
    g.fillStyle = '#c9c7c1'; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const v = 196 + Math.floor(rnd() * 14); g.fillStyle = `rgb(${v},${v - 2},${v - 6})`; g.fillRect(i * 32 + 1, j * 32 + 1, 30, 30); }
  });
}
function fasciaTexture(name) {
  return canvasTex(1024, 128, (g, w, h) => {
    g.fillStyle = '#0f7a3a'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#d7262e'; g.fillRect(0, h - 16, w, 16);
    g.fillStyle = '#ffffff'; g.font = 'bold 84px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(name, w / 2, h / 2 - 6);
  });
}

function brandSign(name, w, h, vertical) {
  return canvasTex(w, h, (g) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#1f8a3b'; if (vertical) g.fillRect(0, 0, w * 0.12, h); else g.fillRect(0, h - h * 0.08, w, h * 0.08);
    g.fillStyle = '#d7262e'; g.textAlign = 'center'; g.textBaseline = 'middle';
    if (vertical) {
      g.save(); g.translate(w * 0.56, h * 0.55); g.rotate(-Math.PI / 2);
      g.font = `bold ${Math.round(w * 0.5)}px system-ui, sans-serif`; g.fillText(name, 0, 0); g.restore();
      g.fillStyle = '#1f8a3b'; g.beginPath(); g.arc(w * 0.56, h * 0.12, w * 0.18, 0, Math.PI * 2); g.fill();
    } else {
      g.font = `bold ${Math.round(h * 0.55)}px system-ui, sans-serif`; g.fillText(name, w * 0.45, h * 0.47);
      g.fillStyle = '#1f8a3b'; g.beginPath(); g.arc(w * 0.84, h * 0.47, h * 0.22, 0, Math.PI * 2); g.fill();
    }
  });
}

let shopTex = null;

/**
 * spec: { pts: [[x,z]...] footprint, base: ground y, front: edge index facing the street, name, wall: '#hex', upper: bool }
 * Ground floor only; anything above (flats) is drawn and collided as a normal building section.
 */
export function addShop(world, spec) {
  if (!shopTex) shopTex = { shelf: shelfTexture(), chill: chillerTexture(), floor: floorTexture() };
  const pts = spec.pts, n = pts.length, CH = 3.3, WT = 0.18;
  // shop floor sits just above the highest ground inside the outline (so grass never pokes through)
  let y = spec.base;
  { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [px, pz] of pts) { y = Math.max(y, world.ground(px, pz)); x0 = Math.min(x0, px); x1 = Math.max(x1, px); z0 = Math.min(z0, pz); z1 = Math.max(z1, pz); }
    for (let gx = x0; gx <= x1; gx += 2) for (let gz = z0; gz <= z1; gz += 2) y = Math.max(y, world.ground(gx, gz));
    y += 0.06; }
  const ch = world._chunk(pts[0][0], pts[0][1]);
  // frame aligned with the front wall: u along it, v into the shop
  const fi = spec.front >= 0 ? spec.front : 0;
  const [ax, az] = pts[fi], [bx, bz] = pts[(fi + 1) % n];
  const fl = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / fl, uz = (bz - az) / fl;
  // the polygon is counter-clockwise in (x, z) viewed from above with z south, so inward is to the left of the edge
  let vx = uz, vz = -ux;
  { let cx = 0, cz = 0; for (const [x, z] of pts) { cx += x; cz += z; } cx /= n; cz /= n;
    if ((cx - ax) * vx + (cz - az) * vz < 0) { vx = -vx; vz = -vz; } }
  let u0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const [x, z] of pts) { const u = (x - ax) * ux + (z - az) * uz, v = (x - ax) * vx + (z - az) * vz; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v1 = Math.max(v1, v); }
  const W = (u, v) => [ax + ux * u + vx * v, az + uz * u + vz * v];
  const boxUV = (a0, a1, b0, b1, y0, y1) => cornersCollider(world, [W(a0, b0), W(a1, b0), W(a1, b1), W(a0, b1)], y0, y1);

  const k = new Kit();
  const brickCol = '#8c4a36', renderCol = '#ecebe6', inside = '#efe9dc';
  // walls: every edge, with the shopfront and door on the front edge
  const doorW = 1.4, doorC = Math.min(Math.max(fl / 2, 1.2), fl - 1.2);   // door in the middle of the shopfront (u measured from its corner)
  const glassMat = new THREE.MeshLambertMaterial({ color: '#9fc3d6', transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
  const glassGeo = [];
  for (let i = 0; i < n; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % n];
    const len = Math.hypot(x2 - x1, z2 - z1); if (len < 0.05) continue;
    const mx = (x1 + x2) / 2, mz = (z1 + z2) / 2, ry = Math.atan2(x2 - x1, z2 - z1) + Math.PI / 2;
    if (i === fi) {
      // stall riser, glass, fascia; leave a door gap
      const a = doorC - doorW / 2, b = doorC + doorW / 2, t = (s) => [x1 + (x2 - x1) * s / len, z1 + (z2 - z1) * s / len];
      for (const [s0, s1] of [[0, a], [b, len]]) {
        if (s1 - s0 < 0.05) continue;
        const [p0x, p0z] = t(s0), [p1x, p1z] = t(s1), l = s1 - s0, cx = (p0x + p1x) / 2, cz = (p0z + p1z) / 2;
        const g1 = new THREE.BoxGeometry(l, 0.5, WT); g1.rotateY(ry); g1.translate(cx, y + 0.25, cz); k._col(g1, '#3c4146');
        const g2 = new THREE.PlaneGeometry(l, 2.1); g2.rotateY(ry); g2.translate(cx, y + 1.55, cz); glassGeo.push(g2);
        addWall(world, p0x, p0z, p1x, p1z, y - 0.2, 2.8);
      }
      const gf = new THREE.BoxGeometry(len, CH + 0.2 - 2.6, WT * 1.4); gf.rotateY(ry); gf.translate(mx, y + 2.6 + (CH + 0.2 - 2.6) / 2, mz); k._col(gf, renderCol);
      const [d0x, d0z] = t(a), [d1x, d1z] = t(b);
      const gt = new THREE.PlaneGeometry(b - a, CH - 2.25); gt.rotateY(ry); gt.translate((d0x + d1x) / 2, y + 2.25 + (CH - 2.25) / 2 - 0.35, (d0z + d1z) / 2); glassGeo.push(gt);
    } else {
      const [dxw, dzw] = W(doorC, 0);
      const wallCol = spec.render !== false && Math.hypot(mx - dxw, mz - dzw) < 12 ? renderCol : brickCol;
      const g = new THREE.BoxGeometry(len, CH + 0.4, WT); g.rotateY(ry); g.translate(mx, y + (CH + 0.4) / 2 - 0.2, mz); k._col(g, wallCol);
      // painted inside face
      const gi = new THREE.PlaneGeometry(len, CH); gi.rotateY(ry); gi.translate(mx, y + CH / 2, mz);
      const nrm = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), ry);
      // push the inside face towards the shop's centre by half the wall thickness
      let cx = 0, cz = 0; for (const [px, pz] of pts) { cx += px; cz += pz; } cx /= n; cz /= n;
      const towards = Math.sign((cx - mx) * nrm.x + (cz - mz) * nrm.z) || 1;
      gi.translate(nrm.x * towards * (WT / 2 + 0.01), 0, nrm.z * towards * (WT / 2 + 0.01));
      k._col(gi, inside);
      addWall(world, x1, z1, x2, z2, y - 0.2, CH + 0.4);
    }
  }
  if (glassGeo.length) {
    const merged = new THREE.Mesh(mergePlain(glassGeo), glassMat); merged.renderOrder = 5; ch.near.add(merged);
  }

  // ---- entrance porch: a white gable over the door, the shop's name on it
  {
    const out = new THREE.Vector3(-vx, 0, -vz), pw = 2.3, pd = 1.7, ye = y + CH, yr = y + CH + 1.9;
    const P = (u, v, yy) => { const [px, pz] = W(u, v); return [px, yy, pz]; };
    const tri = (a, b, c, col) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3)); g.computeVertexNormals(); k._col(g, col); };
    const quad = (a, b, c, d, col) => { tri(a, b, c, col); tri(a, c, d, col); };
    const u0p = doorC - pw, u1p = doorC + pw, vf = -pd;
    tri(P(u0p, vf, ye), P(u1p, vf, ye), P(doorC, vf, yr), renderCol);                        // gable face
    quad(P(u0p - 0.2, vf - 0.2, ye - 0.15), P(doorC, vf - 0.2, yr + 0.05), P(doorC, 0, yr + 0.05), P(u0p - 0.2, 0, ye - 0.15), '#7d8287');
    quad(P(u1p + 0.2, vf - 0.2, ye - 0.15), P(doorC, vf - 0.2, yr + 0.05), P(doorC, 0, yr + 0.05), P(u1p + 0.2, 0, ye - 0.15), '#7d8287');
    quad(P(u0p, vf, ye - 0.35), P(u1p, vf, ye - 0.35), P(u1p, 0, ye - 0.35), P(u0p, 0, ye - 0.35), renderCol);   // soffit
    quad(P(u0p, vf, ye - 0.35), P(u1p, vf, ye - 0.35), P(u1p, vf, ye), P(u0p, vf, ye), renderCol);           // beam
    for (const u of [u0p + 0.15, u1p - 0.15]) {                                                          // posts
      const [px, pz] = W(u, vf + 0.15); k.box(0.22, ye - y, 0.22, px, y + (ye - y) / 2, pz, renderCol, Math.atan2(-uz, ux));
      world._addPole({ x: px, z: pz, base: y, trunkR: 0.13, trunkH: ye, cy: -1000, cr: 0 });
    }
    cornersCollider(world, [W(u0p - 0.2, vf - 0.2), W(u1p + 0.2, vf - 0.2), W(u1p + 0.2, 0), W(u0p - 0.2, 0)], ye - 0.35, yr, { eave: ye,
      roof: { cx: W(doorC, vf / 2)[0], cz: W(doorC, vf / 2)[1], ux: vx, uz: vz, hl: 1000, hw: pw + 0.2, eave: ye - 0.15, rh: yr - ye + 0.2 } });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.75), new THREE.MeshBasicMaterial({ map: brandSign(spec.name || 'SHOP', 512, 148, false) }));
    const [sx, sz] = W(doorC, vf - 0.03);
    sign.position.set(sx, ye + 0.55, sz); sign.lookAt(sign.position.clone().add(out)); ch.near.add(sign);
    // tall sign by the road
    const [tx, tz] = W(doorC + 4.5, -9), ty = world.ground(tx, tz);
    const totem = new THREE.Mesh(new THREE.BoxGeometry(1.0, 4.2, 0.3), [
      new THREE.MeshLambertMaterial({ color: '#f2f2f2' }), new THREE.MeshLambertMaterial({ color: '#f2f2f2' }),
      new THREE.MeshLambertMaterial({ color: '#f2f2f2' }), new THREE.MeshLambertMaterial({ color: '#f2f2f2' }),
      new THREE.MeshBasicMaterial({ map: brandSign(spec.name || 'SHOP', 128, 540, true) }), new THREE.MeshBasicMaterial({ map: brandSign(spec.name || 'SHOP', 128, 540, true) })]);
    totem.position.set(tx, ty + 2.1, tz); totem.rotation.y = Math.atan2(-vx, -vz) + Math.PI / 2 * 0; totem.lookAt(totem.position.clone().add(new THREE.Vector3(ux, 0, uz)));
    ch.near.add(totem);
    world._addPole({ x: tx, z: tz, base: ty, trunkR: 0.5, trunkH: ty + 4.2, cy: -1000, cr: 0 });
  }

  // floor and ceiling
  const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, z)));
  const fg = new THREE.ShapeGeometry(shape); fg.rotateX(Math.PI / 2);
  // ShapeGeometry is in x/y; rotateX(+90deg) maps y -> z (keeps x, sends shape y to +z)
  const uvs = fg.attributes.uv; for (let i = 0; i < uvs.count; i++) uvs.setXY(i, uvs.getX(i) / 0.6, uvs.getY(i) / 0.6);
  const floor = new THREE.Mesh(fg, new THREE.MeshLambertMaterial({ map: shopTex.floor, side: THREE.DoubleSide }));
  floor.position.y = y + 0.02; ch.near.add(floor);
  const ceil = new THREE.Mesh(fg.clone(), new THREE.MeshLambertMaterial({ color: '#f4f4f0', emissive: '#3a3a38', side: THREE.DoubleSide }));
  ceil.position.y = y + CH; ch.near.add(ceil);
  if (spec.upper === false) {
    const roof = new THREE.Mesh(fg.clone(), new THREE.MeshLambertMaterial({ color: '#6f6f6c', side: THREE.DoubleSide }));
    roof.position.y = y + CH + 0.2; ch.near.add(roof);
  }
  // ceiling slab: you stand on it from above; from inside it stops your hands instead of popping you onto the roof
  cornersCollider(world, pts, y + CH, y + CH + 0.2, { ceil: true });
  cornersCollider(world, pts, y - 0.8, y);   // the shop floor you walk on
  // ceiling lights
  const lights = new Kit();
  for (let u = u0 + 1.5; u < u1 - 1; u += 2.4) for (let v = 1.5; v < v1 - 1; v += 2.4) lights.box(1.2, 0.03, 0.3, 0, 0, 0, '#ffffff').translate(...lpos(u, v, y + CH - 0.03));
  function lpos(u, v, yy) { const [x, z] = W(u, v); return [x, yy, z]; }
  ch.near.add(new THREE.Mesh(lights.geometry(new THREE.Matrix4()), new THREE.MeshBasicMaterial({ vertexColors: true })));

  // ---- fittings, laid out in the shop's own frame (u along the front, v into the shop)
  const fit = new Kit(), shelfFaces = [], chillFaces = [];
  const place = (w, h, d, u, yy, v, col) => { const [x, z] = W(u, v); fit.box(w, h, d, 0, 0, 0, col, 0).rotateY(Math.atan2(-uz, ux)).translate(x, yy, z); };
  // world-space vertical face helper: a plane centred at (u, v), facing direction (fu, fv) in the shop frame
  const face = (list, u, v, yy, w, h, fu, fv, rep) => {
    const g = new THREE.PlaneGeometry(w, h);
    const dx = ux * fu + vx * fv, dz = uz * fu + vz * fv;
    g.rotateY(Math.atan2(dx, dz));
    const [x, z] = W(u, v); g.translate(x, yy, z);
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * rep);
    list.push(g);
  };
  const depth = v1;
  // till counter beside the door, with the cigarette / tobacco gantry behind
  const cu0 = Math.min(doorC + doorW / 2 + 0.6, u1 - 3.2), cw = Math.min(2.6, u1 - cu0 - 0.4);
  if (cw > 1.2) {
    place(cw, 1.0, 0.7, cu0 + cw / 2, y + 0.5, 1.6, '#7a5c43');
    place(cw + 0.1, 0.04, 0.8, cu0 + cw / 2, y + 1.02, 1.6, '#d9d4c8');
    place(0.35, 0.3, 0.3, cu0 + 0.5, y + 1.19, 1.55, '#1f2328');               // till
    place(0.25, 0.2, 0.05, cu0 + 0.5, y + 1.42, 1.45, '#2c3e50');               // screen
    place(cw, 2.0, 0.45, cu0 + cw / 2, y + 1.0, 2.9, '#4a4f55');                // gantry
    boxUV(cu0, cu0 + cw, 1.25, 1.95, y, y + 1.04);
    boxUV(cu0, cu0 + cw, 2.67, 3.13, y, y + 2.0);
  }
  // newspaper stand by the door
  place(1.0, 0.9, 0.5, Math.max(u0 + 0.8, doorC - doorW / 2 - 1.0), y + 0.45, 0.7, '#3d6ea8');
  // drinks chillers along the back wall
  const chillU0 = u0 + 0.4, chillU1 = u1 - 0.4;
  if (chillU1 - chillU0 > 1.6 && depth > 6) {
    const cv = depth - 0.45;
    place(chillU1 - chillU0, 2.1, 0.75, (chillU0 + chillU1) / 2, y + 1.05, cv, '#2b2f33');
    face(chillFaces, (chillU0 + chillU1) / 2, cv - 0.38, y + 1.05, chillU1 - chillU0, 2.0, 0, -1, Math.max(1, Math.round((chillU1 - chillU0) / 0.8)));
    boxUV(chillU0, chillU1, cv - 0.38, cv + 0.38, y, y + 2.1);
  }
  // shelving aisles running from the front area to the chillers
  const aV0 = 3.6, aV1 = depth - 2.2;
  if (aV1 - aV0 > 1.5) {
    const usable0 = u0 + 1.3, usable1 = u1 - 1.3, count = Math.max(1, Math.floor((usable1 - usable0 + 1.6) / 2.5));
    const step = count > 1 ? (usable1 - usable0) / (count - 1) : 0;
    for (let i = 0; i < count; i++) {
      const u = count > 1 ? usable0 + i * step : (u0 + u1) / 2, len = aV1 - aV0, vm = (aV0 + aV1) / 2;
      place(0.9, 1.6, len, u, y + 0.8, vm, '#d6d6d2');
      face(shelfFaces, u - 0.46, vm, y + 0.8, len, 1.6, -1, 0, Math.max(1, Math.round(len)));
      face(shelfFaces, u + 0.46, vm, y + 0.8, len, 1.6, 1, 0, Math.max(1, Math.round(len)));
      place(0.9, 0.35, 0.03, u, y + 1.85, aV0 - 0.02, '#0f7a3a');          // aisle header
      boxUV(u - 0.45, u + 0.45, aV0, aV1, y, y + 1.6);
    }
  }
  // wall shelving down one side
  if (depth > 5) {
    const sv0 = 2.0, sv1 = depth - 1.4, su = u0 + 0.3;
    place(0.5, 1.8, sv1 - sv0, su, y + 0.9, (sv0 + sv1) / 2, '#d6d6d2');
    face(shelfFaces, su + 0.26, (sv0 + sv1) / 2, y + 0.9, sv1 - sv0, 1.8, 1, 0, Math.max(1, Math.round(sv1 - sv0)));
    boxUV(su - 0.25, su + 0.25, sv0, sv1, y, y + 1.8);
  }
  ch.near.add(new THREE.Mesh(fit.geometry(new THREE.Matrix4()), solidMat));
  if (shelfFaces.length) ch.near.add(new THREE.Mesh(mergePlain(shelfFaces), new THREE.MeshLambertMaterial({ map: shopTex.shelf })));
  if (chillFaces.length) ch.near.add(new THREE.Mesh(mergePlain(chillFaces), new THREE.MeshBasicMaterial({ map: shopTex.chill })));
  ch.near.add(new THREE.Mesh(k.geometry(new THREE.Matrix4()), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));
}

function mergePlain(geos) {
  const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); uv.set(g.attributes.uv.array, o * 2);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return out;
}

// shared with house.js
export const houseHelpers = {
  frame, cornersCollider,
  farBlocks(world, F, boxes, color, ch) {
    const k = new Kit(); for (const [w, h, d, u, yy, v] of boxes) k.box(w, h, d, u, yy, v, color);
    ch.far.add(new THREE.Mesh(k.geometry(F.m), solidMat));
  },
};
