// Builds the 3D town from a map JSON file and provides sphere collision against it.
import * as THREE from 'three';
import { makeAtlas, makeAtlasMaterial, makeGroundTexture, T, HOUSE_WALLS } from './textures.js';

const CELL = 16;      // collision grid cell (m)
const CHUNK = 250;    // render chunk (m)
const NEAR = 170;     // full-detail trees, cars, lamps within this distance
const FAR = 520;      // nothing beyond this is drawn (it's in the haze anyway)

function seeded(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

const AREA_STYLE = {
  field: { color: '#9bb26a', order: 1 }, grass: { color: '#79ad57', order: 2 }, lot: { color: '#a3a39b', order: 3 },
  dirt: { color: '#a48c69', order: 4 }, wood: { color: '#5a7f40', order: 5 }, pitch: { color: '#6db556', order: 6 },
  paved: { color: '#85878a', order: 7 }, play: { color: '#b5755a', order: 8 }, water: { color: '#4a7f9e', order: 9 },
};

// ---------- geometry builder ----------
class GeoBuilder {
  constructor(withTile = false) { this.pos = []; this.nor = []; this.col = []; this.uv = []; this.tile = withTile ? [] : null; this.idx = []; }
  get count() { return this.pos.length / 3; }
  vert(x, y, z, nx, ny, nz, c, u = 0, v = 0, tile = 0) {
    this.pos.push(x, y, z); this.nor.push(nx, ny, nz); this.col.push(c.r, c.g, c.b); this.uv.push(u, v);
    if (this.tile) this.tile.push(tile);
    return this.count - 1;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.tile) g.setAttribute('tile', new THREE.Float32BufferAttribute(this.tile, 1));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

function addFlatPolygon(b, pts, y, color, uvScale = 1 / 6, tile = 0, uvFn = null) {
  const contour = pts.map(([x, z]) => new THREE.Vector2(x, z));
  let tris;
  try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { return; }
  const base = b.count;
  for (const [x, z] of pts) {
    const [u, v] = uvFn ? uvFn(x, z) : [x * uvScale, z * uvScale];
    b.vert(x, y, z, 0, 1, 0, color, u, v, tile);
  }
  for (const t of tris) {
    const [ax, az] = pts[t[0]], [bx, bz] = pts[t[1]], [cx, cz] = pts[t[2]];
    const up = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (up > 0) b.idx.push(base + t[0], base + t[1], base + t[2]);
    else b.idx.push(base + t[0], base + t[2], base + t[1]);
  }
}

function quadUp(b, x1, z1, x2, z2, hw, y, color, uvs) {
  const dx = x2 - x1, dz = z2 - z1, len = Math.hypot(dx, dz);
  if (len < 0.01) return;
  const nx = -dz / len * hw, nz = dx / len * hw;
  const a = b.vert(x1 + nx, y, z1 + nz, 0, 1, 0, color, (x1 + nx) * uvs, (z1 + nz) * uvs);
  const bb = b.vert(x1 - nx, y, z1 - nz, 0, 1, 0, color, (x1 - nx) * uvs, (z1 - nz) * uvs);
  const c = b.vert(x2 + nx, y, z2 + nz, 0, 1, 0, color, (x2 + nx) * uvs, (z2 + nz) * uvs);
  const d = b.vert(x2 - nx, y, z2 - nz, 0, 1, 0, color, (x2 - nx) * uvs, (z2 - nz) * uvs);
  b.idx.push(a, c, bb, bb, c, d);
}

function addStrip(b, pts, width, y, color, uvs = 1 / 6) {
  const hw = width / 2;
  for (let i = 0; i < pts.length - 1; i++) quadUp(b, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], hw, y, color, uvs);
  // fill the gaps only where the road actually bends (and at the ends, where junctions usually are)
  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i];
    if (i > 0 && i < pts.length - 1) {
      const ax = x - pts[i - 1][0], az = z - pts[i - 1][1], bx = pts[i + 1][0] - x, bz = pts[i + 1][1] - z;
      const cos = (ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1);
      if (cos > 0.985) continue;
    }
    const center = b.vert(x, y, z, 0, 1, 0, color, x * uvs, z * uvs);
    const n = hw > 2 ? 10 : 6, first = b.count;
    for (let k = 0; k < n; k++) {
      const ang = (k / n) * Math.PI * 2, px = x + Math.cos(ang) * hw, pz = z + Math.sin(ang) * hw;
      b.vert(px, y, pz, 0, 1, 0, color, px * uvs, pz * uvs);
    }
    for (let k = 0; k < n; k++) b.idx.push(center, first + ((k + 1) % n), first + k);
  }
}

// Smallest rotated rectangle around a footprint.
function orientedBox(pts) {
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length];
    const l = Math.hypot(x2 - x1, z2 - z1); if (l < 0.5) continue;
    const ux = (x2 - x1) / l, uz = (z2 - z1) / l;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of pts) {
      const u = x * ux + z * uz, v = -x * uz + z * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, ux, uz, u0, u1, v0, v1 };
  }
  if (!best) return null;
  let { ux, uz, u0, u1, v0, v1 } = best;
  // make u the long axis
  if (v1 - v0 > u1 - u0) { [ux, uz] = [-uz, ux]; [u0, u1, v0, v1] = [v0, v1, -u1, -u0]; }
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  return { cx: cu * ux - cv * uz, cz: cu * uz + cv * ux, ux, uz, hl: (u1 - u0) / 2, hw: (v1 - v0) / 2, area: best.area };
}

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length]; a += x1 * z2 - x2 * z1; }
  return Math.abs(a / 2);
}

// ---------- the World ----------
export class World {
  constructor(map) {
    this.map = map;
    const [minX, minZ, maxX, maxZ] = map.bounds;
    this.bounds = { minX, minZ, maxX, maxZ };
    this.group = new THREE.Group();
    this.buildings = [];
    this.trees = [];
    this.grid = new Map();
    this.chunks = new Map(); // key -> {cx, cz, near: Group, far: Group, city: Group}
    this._build();
  }

  cellKey(cx, cz) { return cx + ',' + cz; }
  _cell(cx, cz) {
    const k = this.cellKey(cx, cz);
    let c = this.grid.get(k);
    if (!c) { c = { b: [], t: [] }; this.grid.set(k, c); }
    return c;
  }
  _chunk(x, z) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK), k = cx + ',' + cz;
    let c = this.chunks.get(k);
    if (!c) {
      c = { x: (cx + 0.5) * CHUNK, z: (cz + 0.5) * CHUNK, near: new THREE.Group(), far: new THREE.Group(), city: new THREE.Group(), items: {} };
      this.group.add(c.near, c.far, c.city);
      this.chunks.set(k, c);
    }
    return c;
  }
  _addCollider(rec) {
    const id = this.buildings.push(rec) - 1;
    for (let gx = Math.floor(rec.minX / CELL); gx <= Math.floor(rec.maxX / CELL); gx++)
      for (let gz = Math.floor(rec.minZ / CELL); gz <= Math.floor(rec.maxZ / CELL); gz++) this._cell(gx, gz).b.push(id);
  }
  _addPole(rec) {
    const id = this.trees.push(rec) - 1;
    const r = Math.max(rec.cr, rec.trunkR) + 0.5;
    for (let gx = Math.floor((rec.x - r) / CELL); gx <= Math.floor((rec.x + r) / CELL); gx++)
      for (let gz = Math.floor((rec.z - r) / CELL); gz <= Math.floor((rec.z + r) / CELL); gz++) this._cell(gx, gz).t.push(id);
  }

  _build() {
    const map = this.map, rand = seeded(42);
    const { minX, minZ, maxX, maxZ } = this.bounds;
    const groundTex = makeGroundTexture();
    const flatMat = (order) => {
      const m = new THREE.MeshLambertMaterial({ vertexColors: true, map: groundTex, depthWrite: false });
      return m;
    };

    // ---- ground (layers drawn in order without depth writes, so nothing flickers) ----
    const pad = 600;
    const gb = new GeoBuilder();
    addFlatPolygon(gb, [[minX - pad, minZ - pad], [maxX + pad, minZ - pad], [maxX + pad, maxZ + pad], [minX - pad, maxZ + pad]], 0, new THREE.Color('#86a46a'), 1 / 7);
    const ground = new THREE.Mesh(gb.build(), flatMat()); ground.renderOrder = -100; this.group.add(ground);

    const byKind = {};
    for (const a of map.areas) {
      if (!AREA_STYLE[a[0]]) continue;
      const pts = []; for (let i = 1; i < a.length; i += 2) pts.push([a[i], a[i + 1]]);
      (byKind[a[0]] ||= []).push(pts);
    }
    for (const [kind, polys] of Object.entries(byKind)) {
      const st = AREA_STYLE[kind], b = new GeoBuilder(), col = new THREE.Color(st.color);
      for (const p of polys) { const c = col.clone().offsetHSL(0, 0, (rand() - 0.5) * 0.04); addFlatPolygon(b, p, 0, c, kind === 'water' ? 1 / 20 : 1 / 7); }
      const mat = flatMat();
      if (kind === 'water') { mat.map = null; mat.color.set('#ffffff'); }
      const mesh = new THREE.Mesh(b.build(), mat); mesh.renderOrder = -90 + st.order; this.group.add(mesh);
    }

    // ---- roads ----
    const pave = new GeoBuilder(), kerb = new GeoBuilder(), foot = new GeoBuilder(), tar = new GeoBuilder(), lines = new GeoBuilder();
    const cPave = new THREE.Color('#bdbab2'), cKerb = new THREE.Color('#d9d6ce'), cFoot = new THREE.Color('#a8a090'), cTar = new THREE.Color('#5a5d62'), cLine = new THREE.Color('#f1eee4');
    for (const r of map.roads) {
      const w = r[0], isFoot = r[1] === 1;
      const pts = []; for (let i = 2; i < r.length; i += 2) pts.push([r[i], r[i + 1]]);
      if (isFoot) { addStrip(foot, pts, w, 0, cFoot, 1 / 3); continue; }
      if (w >= 6) { addStrip(pave, pts, w + 3.6, 0, cPave, 1 / 2); addStrip(kerb, pts, w + 0.5, 0, cKerb, 1 / 2); }
      addStrip(tar, pts, w, 0, cTar, 1 / 5);
      if (w >= 6) {
        const dash = w >= 8 ? [3, 6] : [1.5, 7.5], lw = w >= 8 ? 0.15 : 0.1;
        for (let i = 0; i < pts.length - 1; i++) {
          const [x1, z1] = pts[i], [x2, z2] = pts[i + 1], len = Math.hypot(x2 - x1, z2 - z1);
          if (w < 8 && len < 15) continue;
          for (let s = 1; s + dash[0] < len; s += dash[0] + dash[1]) {
            const t1 = s / len, t2 = (s + dash[0]) / len;
            quadUp(lines, x1 + (x2 - x1) * t1, z1 + (z2 - z1) * t1, x1 + (x2 - x1) * t2, z1 + (z2 - z1) * t2, lw, 0, cLine, 1);
          }
        }
      }
    }
    [[pave, -62], [kerb, -61], [foot, -55], [tar, -50], [lines, -45]].forEach(([b, order]) => {
      if (!b.count) return;
      const mesh = new THREE.Mesh(b.build(), flatMat()); mesh.renderOrder = order; this.group.add(mesh);
    });

    // ---- buildings ----
    this.atlas = makeAtlas();
    const atlasMat = makeAtlasMaterial(this.atlas);
    const builders = new Map();
    const bFor = (x, z) => { const ch = this._chunk(x, z); let b = builders.get(ch); if (!b) { b = new GeoBuilder(true); builders.set(ch, b); } return b; };
    for (const bd of map.buildings) this._addBuilding(bd, bFor, rand);
    for (const [ch, b] of builders) ch.city.add(new THREE.Mesh(b.build(), atlasMat));

    // ---- trees, lamps, cars (instanced per chunk, with a cheaper far version) ----
    this._addTrees(map.trees, rand);
    this._addLamps(map.lamps || []);
    this._addCars(map.cars || [], rand);

    // ---- place-name signs ----
    const seen = new Set();
    for (const [name, x, z] of map.labels || []) {
      if (seen.has(name)) continue; seen.add(name);
      const s = makeLabel(name); s.position.set(x, this.heightAt(x, z) + 7, z); this.group.add(s);
    }

    // ---- map edge: soft glowing fence ----
    const fenceMat = new THREE.MeshBasicMaterial({ color: '#ffb238', transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, fog: false });
    const W = maxX - minX, D = maxZ - minZ, H = 30;
    [[W, (minX + maxX) / 2, minZ, 0], [W, (minX + maxX) / 2, maxZ, 0], [D, minX, (minZ + maxZ) / 2, Math.PI / 2], [D, maxX, (minZ + maxZ) / 2, Math.PI / 2]]
      .forEach(([len, x, z, ry]) => { const f = new THREE.Mesh(new THREE.PlaneGeometry(len, H), fenceMat); f.position.set(x, H / 2, z); f.rotation.y = ry; this.group.add(f); });
  }

  _addBuilding(bd, bFor, rand) {
    const h = bd[0], style = bd[1], front = bd[2];
    const pts = []; for (let i = 3; i < bd.length; i += 2) pts.push([bd[i], bd[i + 1]]);
    if (pts.length < 3) return;
    let cx = 0, cz = 0; for (const [x, z] of pts) { cx += x; cz += z; } cx /= pts.length; cz /= pts.length;
    const b = bFor(cx, cz);
    const area = polyArea(pts);
    const house = style === 0 || style === 1;

    // wall material + roof
    let wall, plain, rowH, roofTile = T.flatRoof;
    if (house) {
      const opts = style === 0 ? HOUSE_WALLS.slice(0, 3) : HOUSE_WALLS.slice(3);
      const tot = opts.reduce((s, o) => s + o.w, 0); let pick = rand() * tot, o = opts[0];
      for (const op of opts) { pick -= op.w; if (pick <= 0) { o = op; break; } }
      wall = o.win; plain = o.plain; rowH = 2.6;
      roofTile = [T.roofBrown, T.roofSlate, T.roofRed, T.roofBrown][Math.floor(rand() * 4)];
    } else if (style === 2) { wall = T.brickPlain; plain = T.brickPlain; rowH = 2.6; }
    else if (style === 3) { wall = rand() < 0.5 ? T.office : T.school; plain = wall; rowH = 3.6; }
    else if (style === 4) { wall = T.cladding; plain = T.cladding; rowH = 4; }
    else { wall = T.church; plain = T.church; rowH = 4; }

    // hipped roof for roughly rectangular houses
    let roof = null, eave = h;
    const obb = house && area < 320 ? orientedBox(pts) : null;
    if (obb && area / obb.area > 0.78 && obb.hw > 2) {
      const rh = THREE.MathUtils.clamp(obb.hw * 0.85, 1.8, 3.2);
      eave = Math.max(2.5, h - rh);
      roof = { ...obb, eave, rh };
    }
    const storeys = Math.max(1, Math.round(eave / rowH));
    const vScale = storeys / eave;

    // per-building brightness variation; walls darker at the bottom (fake ambient occlusion)
    const shade = 0.88 + rand() * 0.14;
    const cTop = new THREE.Color(shade, shade, shade), cBot = new THREE.Color(shade * 0.72, shade * 0.72, shade * 0.74);

    // which edge is the back (most opposite to the front)
    let back = -1;
    if (front >= 0 && house) {
      const fn = edgeNormal(pts, front); let best = 0.5;
      for (let i = 0; i < pts.length; i++) { const n = edgeNormal(pts, i); const d = -(n[0] * fn[0] + n[1] * fn[1]); if (d > best) { best = d; back = i; } }
    }

    const wallQuad = (x1, z1, x2, z2, nx, nz, u0, u1, y0, y1, tile) => {
      const c0 = y0 < 0.01 ? cBot : cTop;
      const a = b.vert(x1, y0, z1, nx, 0, nz, c0, u0, y0 * vScale, tile);
      const b2 = b.vert(x2, y0, z2, nx, 0, nz, c0, u1, y0 * vScale, tile);
      const c = b.vert(x2, y1, z2, nx, 0, nz, cTop, u1, y1 * vScale - (y1 >= eave - 0.01 ? 0.0001 : 0), tile);
      const d = b.vert(x1, y1, z1, nx, 0, nz, cTop, u0, y1 * vScale - (y1 >= eave - 0.01 ? 0.0001 : 0), tile);
      b.idx.push(a, c, b2, a, d, c);
    };

    for (let i = 0; i < pts.length; i++) {
      const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length];
      const len = Math.hypot(x2 - x1, z2 - z1); if (len < 0.01) continue;
      const nx = (z2 - z1) / len, nz = -(x2 - x1) / len;
      const n = Math.max(1, Math.round(len / 3));
      let tile = wall;
      if (house && i !== front && i !== back && len < 6.5) tile = plain;
      if (len < 1.8) tile = plain;
      if (style === 2) tile = (i === front) ? T.garage : T.brickPlain;
      if (house && i === front && len >= 2.4) {
        // door column in the middle tile, on the ground floor
        const k = Math.floor(n / 2);
        const t0 = k / n, t1 = (k + 1) / n;
        const px = (t) => x1 + (x2 - x1) * t, pz = (t) => z1 + (z2 - z1) * t;
        if (k > 0) wallQuad(x1, z1, px(t0), pz(t0), nx, nz, 0, k, 0, eave, tile);
        wallQuad(px(t0), pz(t0), px(t1), pz(t1), nx, nz, 0, 1, 0, eave / storeys, wall + 1);
        if (storeys > 1) wallQuad(px(t0), pz(t0), px(t1), pz(t1), nx, nz, 0, 1, eave / storeys, eave, tile);
        if (k + 1 < n) wallQuad(px(t1), pz(t1), x2, z2, nx, nz, 0, n - k - 1, 0, eave, tile);
      } else {
        wallQuad(x1, z1, x2, z2, nx, nz, 0, style === 2 && i === front ? 1 : n, 0, eave, tile);
      }
    }

    const roofCol = new THREE.Color(shade, shade, shade);
    if (roof) this._hipRoof(b, roof, roofTile, roofCol, rand);
    else addFlatPolygon(b, pts, h, roofCol, 1 / 4, T.flatRoof);

    // collision
    const f = new Float32Array(pts.length * 2);
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    pts.forEach(([x, z], i) => { f[i * 2] = x; f[i * 2 + 1] = z; bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z); });
    this._addCollider({ pts: f, h: roof ? eave + roof.rh : h, eave, roof, minX: bx0, maxX: bx1, minZ: bz0, maxZ: bz1 });
  }

  _hipRoof(b, r, tile, col, rand) {
    const o = 0.3; // overhang
    const { cx, cz, ux, uz } = r, vx = -uz, vz = ux;
    const hl = r.hl + o, hw = r.hw + o, y0 = r.eave - o * (r.rh / r.hw), y1 = r.eave + r.rh;
    const P = (u, v, y) => [cx + ux * u + vx * v, y, cz + uz * u + vz * v];
    const ridge = Math.max(0, hl - hw);
    const A = P(-hl, -hw, y0), B = P(hl, -hw, y0), C = P(hl, hw, y0), D = P(-hl, hw, y0);
    const R1 = P(-ridge, 0, y1), R2 = P(ridge, 0, y1);
    const face = (vs) => {
      // normal from first three points; uv: along first edge / up the slope
      const [p0, p1, p2] = vs;
      const e1 = new THREE.Vector3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const e2 = new THREE.Vector3(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
      const n = new THREE.Vector3().crossVectors(e2, e1).normalize();
      if (n.y < 0) { n.negate(); vs = vs.slice().reverse(); }
      const t = e1.clone().setY(0).normalize();
      const base = b.count;
      for (const p of vs) {
        const u = (p[0] * t.x + p[2] * t.z) / 2.6;
        const v = (p[1] - y0) / Math.max(0.3, Math.sqrt(1 - n.y * n.y)) / 2.6; // distance up the slope
        b.vert(p[0], p[1], p[2], n.x, n.y, n.z, col, u, v, tile);
      }
      // fan triangulation; winding chosen so the face points outward/up
      for (let i = 1; i < vs.length - 1; i++) b.idx.push(base, base + i + 1, base + i);
    };
    face([A, B, R2, R1]);
    face([C, D, R1, R2]);
    face([B, C, R2]);
    face([D, A, R1]);
    // soffit (underside), so the overhang isn't see-through from below
    const sb = b.count, sc = new THREE.Color(0.85, 0.85, 0.82);
    for (const p of [A, B, C, D]) b.vert(p[0], p[1], p[2], 0, -1, 0, sc, 0, 0, T.plainWhite);
    b.idx.push(sb, sb + 1, sb + 2, sb, sb + 2, sb + 3);
    // chimney on about half the houses
    if (rand() < 0.5 && ridge > 0.6) {
      const s = (rand() < 0.5 ? -1 : 1) * ridge * 0.8, cw = 0.45, cd = 0.9, ch = 1.1;
      const base = P(s, 0, 0);
      const corners = [[-cw, -cd], [cw, -cd], [cw, cd], [-cw, cd]].map(([a, c]) => [base[0] + ux * a + vx * c, base[2] + uz * a + vz * c]);
      const ytop = y1 + ch, ybot = y1 - 1.2;
      for (let i = 0; i < 4; i++) {
        const [x1, z1] = corners[i], [x2, z2] = corners[(i + 1) % 4];
        const l = Math.hypot(x2 - x1, z2 - z1), nx = (z2 - z1) / l, nz = -(x2 - x1) / l;
        const q = b.count;
        b.vert(x1, ybot, z1, nx, 0, nz, col, 0, 0, T.plainRed); b.vert(x2, ybot, z2, nx, 0, nz, col, l / 3, 0, T.plainRed);
        b.vert(x2, ytop, z2, nx, 0, nz, col, l / 3, 0.8, T.plainRed); b.vert(x1, ytop, z1, nx, 0, nz, col, 0, 0.8, T.plainRed);
        const cross = (z2 - z1) * 0; // winding: same as walls (polygon order)
        b.idx.push(q, q + 2, q + 1, q, q + 3, q + 2);
      }
      addFlatPolygon(b, corners, ytop, col, 1 / 4, T.flatRoof);
    }
  }

  _addTrees(data, rand) {
    // geometry: deciduous crown = 4 merged blobs; conifer = 3 stacked cones. Unit size, scaled per tree.
    const blob = (x, y, z, s, shade) => {
      const g = new THREE.IcosahedronGeometry(s, 0); g.translate(x, y, z);
      const c = new Float32Array(g.attributes.position.count * 3);
      for (let i = 0; i < g.attributes.position.count; i++) {
        const yy = g.attributes.position.getY(i); const k = shade * (0.78 + 0.22 * THREE.MathUtils.clamp((yy + 1) / 2, 0, 1));
        c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = k;
      }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      return g;
    };
    const decNear = mergeGeos([blob(0, 0.25, 0, 0.72, 1), blob(0.42, -0.2, 0.15, 0.6, 0.9), blob(-0.38, -0.15, 0.3, 0.6, 0.92), blob(0.05, -0.18, -0.45, 0.6, 0.88)]);
    const decFar = blob(0, 0, 0, 0.95, 0.95);
    const cone = (y, r, h, shade) => {
      const g = new THREE.ConeGeometry(r, h, 7, 1, true); g.translate(0, y, 0);
      const c = new Float32Array(g.attributes.position.count * 3).fill(shade); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g;
    };
    const conNear = mergeGeos([cone(-0.45, 1, 0.9, 0.8), cone(0.05, 0.8, 0.85, 0.9), cone(0.5, 0.55, 0.8, 1)]);
    const conFar = cone(0, 0.9, 2, 0.9);
    const trunkGeo = new THREE.CylinderGeometry(0.7, 1, 1, 6, 1, true); trunkGeo.translate(0, 0.5, 0);
    const trunkFar = new THREE.CylinderGeometry(0.7, 1, 1, 3, 1, true); trunkFar.translate(0, 0.5, 0);
    const shadowGeo = new THREE.CircleGeometry(1, 12); shadowGeo.rotateX(-Math.PI / 2);

    const leafMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const trunkMat = new THREE.MeshLambertMaterial({ color: '#5e4634' });
    const shadowMat = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.2, depthWrite: false });

    // bucket per chunk
    const buckets = new Map();
    data.forEach((t) => { const ch = this._chunk(t[0], t[1]); (buckets.get(ch) || buckets.set(ch, []).get(ch)).push(t); });

    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
    const Y = new THREE.Vector3(0, 1, 0);
    for (const [ch, list] of buckets) {
      const dec = list.filter((t) => t[4] !== 1), con = list.filter((t) => t[4] === 1);
      const mk = (geo, mat, n) => { const im = new THREE.InstancedMesh(geo, mat, n); im.frustumCulled = true; return im; };
      const dN = mk(decNear, leafMat, dec.length), dF = mk(decFar, leafMat, dec.length);
      const cN = mk(conNear, leafMat, con.length), cF = mk(conFar, leafMat, con.length);
      const tN = mk(trunkGeo, trunkMat, list.length), tF = mk(trunkFar, trunkMat, list.length);
      const sh = mk(shadowGeo, shadowMat, list.length); sh.renderOrder = -40;
      let di = 0, ci = 0;
      list.forEach((t, i) => {
        const [x, z, h, cr, kind] = t;
        const conifer = kind === 1;
        const r = conifer ? Math.min(cr, h * 0.22) : Math.min(cr, h * 0.42 + 0.6);
        const crownH = conifer ? h * 0.88 : Math.min(h * 0.82, Math.max(h * 0.66, r * 1.5));
        const trunkH = conifer ? h * 0.18 : h - crownH * 0.92;
        const trunkR = 0.1 + h * 0.016;
        q.setFromAxisAngle(Y, rand() * Math.PI * 2);
        m.compose(p.set(x, 0, z), q, s.set(trunkR, trunkH + crownH * 0.3, trunkR)); tN.setMatrixAt(i, m); tF.setMatrixAt(i, m);
        m.compose(p.set(x, 0.02, z), q.identity(), s.set(r * 1.1, 1, r * 1.1)); sh.setMatrixAt(i, m);
        q.setFromAxisAngle(Y, rand() * Math.PI * 2);
        if (conifer) {
          m.compose(p.set(x, h - crownH / 2, z), q, s.set(r, crownH / 2, r));
          col.setHSL(0.36 + rand() * 0.04, 0.35 + rand() * 0.1, 0.2 + rand() * 0.05);
          cN.setMatrixAt(ci, m); cF.setMatrixAt(ci, m); cN.setColorAt(ci, col); cF.setColorAt(ci, col); ci++;
        } else {
          m.compose(p.set(x, h - crownH / 2, z), q, s.set(r, crownH / 2, r));
          col.setHSL(0.24 + rand() * 0.07, 0.42 + rand() * 0.18, 0.26 + rand() * 0.1);
          dN.setMatrixAt(di, m); dF.setMatrixAt(di, m); dN.setColorAt(di, col); dF.setColorAt(di, col); di++;
        }
        this._addPole({ x, z, trunkR: trunkR * 1.4, trunkH: trunkH + 0.5, cy: h - crownH / 2, cr: Math.min(r, crownH / 2) * 0.95 });
      });
      for (const im of [dN, dF, cN, cF, tN, tF, sh]) { im.instanceMatrix.needsUpdate = true; if (im.count) im.computeBoundingSphere(); }
      ch.near.add(dN, cN, tN, sh); ch.far.add(dF, cF, tF);
    }
  }

  _addLamps(data) {
    if (!data.length) return;
    const grey = (g, k) => { const c = new Float32Array(g.attributes.position.count * 3).fill(k); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; };
    const pole = grey(new THREE.CylinderGeometry(0.06, 0.09, 6, 6, 1, true).translate(0, 3, 0), 0.55);
    const arm = grey(new THREE.BoxGeometry(0.07, 0.07, 1.1).translate(0, 5.95, 0.5), 0.55);
    const head = grey(new THREE.BoxGeometry(0.22, 0.12, 0.55).translate(0, 5.92, 1.1), 0.4);
    const lens = grey(new THREE.BoxGeometry(0.16, 0.02, 0.45).translate(0, 5.85, 1.1), 1.0);
    const geo = mergeGeos([pole, arm, head, lens]);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, color: '#c9cdd1' });
    const buckets = new Map();
    data.forEach((l) => { const ch = this._chunk(l[0], l[1]); (buckets.get(ch) || buckets.set(ch, []).get(ch)).push(l); });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (const [ch, list] of buckets) {
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach(([x, z, a], i) => {
        m.compose(p.set(x, 0, z), q.setFromAxisAngle(Y, a), one); im.setMatrixAt(i, m);
        this._addPole({ x, z, trunkR: 0.12, trunkH: 6.1, cy: -100, cr: 0 });
      });
      im.computeBoundingSphere(); ch.near.add(im);
    }
  }

  _addCars(data, rand) {
    if (!data.length) return;
    const paint = (g, k) => { const c = new Float32Array(g.attributes.position.count * 3).fill(k); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; };
    const body = paint(new THREE.BoxGeometry(1.78, 0.62, 4.2).translate(0, 0.62, 0), 1);
    const cabin = paint(new THREE.BoxGeometry(1.56, 0.5, 2.2).translate(0, 1.17, -0.2), 1);
    const glass = paint(new THREE.BoxGeometry(1.6, 0.4, 2.0).translate(0, 1.17, -0.2), 0.12);
    const wheels = [];
    for (const [wx, wz] of [[-0.82, 1.35], [0.82, 1.35], [-0.82, -1.35], [0.82, -1.35]])
      wheels.push(paint(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 7).rotateZ(Math.PI / 2).translate(wx, 0.33, wz), 0.06));
    const lights = paint(new THREE.BoxGeometry(1.5, 0.14, 0.04).translate(0, 0.75, 2.11), 2.2);
    const geo = mergeGeos([body, cabin, glass, lights, ...wheels]);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const palette = ['#c8ccd0', '#f2f2f0', '#1e2124', '#1f3557', '#8e1d1d', '#5c6166', '#2d4a3a', '#3a6fb0'].map((c) => new THREE.Color(c));
    const buckets = new Map();
    data.forEach((c) => { const ch = this._chunk(c[0], c[1]); (buckets.get(ch) || buckets.set(ch, []).get(ch)).push(c); });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (const [ch, list] of buckets) {
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach(([x, z, a, ci], i) => {
        m.compose(p.set(x, 0, z), q.setFromAxisAngle(Y, a), one); im.setMatrixAt(i, m);
        im.setColorAt(i, palette[ci % palette.length]);
        // collision box (you can climb on cars)
        const ux = Math.sin(a), uz = Math.cos(a), vx = uz, vz = -ux, hl = 2.1, hw = 0.9;
        const f = new Float32Array([x - ux * hl - vx * hw, z - uz * hl - vz * hw, x + ux * hl - vx * hw, z + uz * hl - vz * hw,
          x + ux * hl + vx * hw, z + uz * hl + vz * hw, x - ux * hl + vx * hw, z - uz * hl + vz * hw]);
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let k = 0; k < 8; k += 2) { x0 = Math.min(x0, f[k]); x1 = Math.max(x1, f[k]); z0 = Math.min(z0, f[k + 1]); z1 = Math.max(z1, f[k + 1]); }
        this._addCollider({ pts: f, h: 1.42, eave: 1.42, roof: null, minX: x0, maxX: x1, minZ: z0, maxZ: z1 });
      });
      im.computeBoundingSphere(); ch.near.add(im);
    }
  }

  /** Call every frame with the viewer position: swaps tree detail and hides far chunks. */
  update(viewPos) {
    for (const ch of this.chunks.values()) {
      const dx = Math.max(0, Math.abs(viewPos.x - ch.x) - CHUNK / 2), dz = Math.max(0, Math.abs(viewPos.z - ch.z) - CHUNK / 2);
      const d = Math.hypot(dx, dz);
      ch.near.visible = d < NEAR;
      ch.far.visible = d >= NEAR && d < FAR;
      ch.city.visible = d < FAR + 150;
    }
  }

  // Top of a building at (x,z) (roof slope aware).
  _top(b, x, z) {
    if (!b.roof) return b.h;
    const r = b.roof, dx = x - r.cx, dz = z - r.cz;
    const u = Math.abs(dx * r.ux + dz * r.uz), v = Math.abs(-dx * r.uz + dz * r.ux);
    const t = Math.min(r.hw - v, r.hl - u) / r.hw;
    return r.eave + r.rh * THREE.MathUtils.clamp(t, 0, 1);
  }

  heightAt(x, z) {
    const c = this.grid.get(this.cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    let h = 0;
    if (c) for (const id of c.b) {
      const b = this.buildings[id];
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInPoly(b.pts, x, z)) h = Math.max(h, this._top(b, x, z));
    }
    return h;
  }

  findOpenSpot(x, z, radius = 8) {
    for (let i = 0; i < 80; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * radius * (1 + i / 20);
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (!this.collideSphere(new THREE.Vector3(px, 1.2, pz), 1.0, null, true)) return new THREE.Vector3(px, 0, pz);
    }
    return new THREE.Vector3(x, 0, z);
  }

  /**
   * Pushes sphere centre `p` (modified in place) out of the world. Returns true if it touched anything.
   * outNormal (optional) receives the push direction. testOnly: report overlap without moving p.
   */
  collideSphere(p, r, outNormal, testOnly = false) {
    let hit = false;
    const n = outNormal || _tmpN;
    n.set(0, 0, 0);
    if (p.y < r) { if (testOnly) return true; p.y = r; n.set(0, 1, 0); hit = true; }
    const { minX, minZ, maxX, maxZ } = this.bounds;
    if (p.x < minX + r) { if (testOnly) return true; p.x = minX + r; n.set(1, 0, 0); hit = true; }
    if (p.x > maxX - r) { if (testOnly) return true; p.x = maxX - r; n.set(-1, 0, 0); hit = true; }
    if (p.z < minZ + r) { if (testOnly) return true; p.z = minZ + r; n.set(0, 0, 1); hit = true; }
    if (p.z > maxZ - r) { if (testOnly) return true; p.z = maxZ - r; n.set(0, 0, -1); hit = true; }

    const gx0 = Math.floor((p.x - r) / CELL), gx1 = Math.floor((p.x + r) / CELL);
    const gz0 = Math.floor((p.z - r) / CELL), gz1 = Math.floor((p.z + r) / CELL);
    const visited = _visited; visited.clear();
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
      const c = this.grid.get(this.cellKey(gx, gz));
      if (!c) continue;
      for (const id of c.b) {
        if (visited.has(id)) continue; visited.add(id);
        const b = this.buildings[id];
        if (p.y - r > b.h) continue;
        if (p.x + r < b.minX || p.x - r > b.maxX || p.z + r < b.minZ || p.z - r > b.maxZ) continue;
        const res = closestOnPoly(b.pts, p.x, p.z);
        if (pointInPoly(b.pts, p.x, p.z)) {
          const top = this._top(b, p.x, p.z);
          if (p.y - r > top) continue;
          const up = top + r - p.y, side = res.d + r;
          if (testOnly) return true;
          if (up <= side) { p.y = top + r; n.set(0, 1, 0); }
          else { const dx = res.x - p.x, dz = res.z - p.z, l = Math.hypot(dx, dz) || 1; p.x += dx / l * side; p.z += dz / l * side; n.set(dx / l, 0, dz / l); }
          hit = true;
        } else if (p.y <= b.eave) {
          if (res.d < r) {
            if (testOnly) return true;
            const dx = p.x - res.x, dz = p.z - res.z, l = res.d || 1;
            p.x = res.x + dx / l * r; p.z = res.z + dz / l * r; n.set(dx / l, 0, dz / l); hit = true;
          }
        } else {
          const dy = p.y - b.eave, d3 = Math.hypot(res.d, dy);
          if (d3 < r) {
            if (testOnly) return true;
            const dx = (p.x - res.x) / d3, dz = (p.z - res.z) / d3, ny = dy / d3;
            p.x = res.x + dx * r; p.y = b.eave + ny * r; p.z = res.z + dz * r; n.set(dx, ny, dz); hit = true;
          }
        }
      }
      for (const id of c.t) {
        if (visited.has(-1 - id)) continue; visited.add(-1 - id);
        const t = this.trees[id];
        if (p.y < t.trunkH) {
          const dx = p.x - t.x, dz = p.z - t.z, d = Math.hypot(dx, dz), rr = t.trunkR + r;
          if (d < rr) { if (testOnly) return true; const l = d || 1; p.x = t.x + dx / l * rr; p.z = t.z + dz / l * rr; n.set(dx / l, 0, dz / l); hit = true; }
        }
        if (t.cr > 0) {
          const dx = p.x - t.x, dy = p.y - t.cy, dz = p.z - t.z, d = Math.hypot(dx, dy, dz), rr = t.cr + r;
          if (d < rr) { if (testOnly) return true; const l = d || 1; p.x = t.x + dx / l * rr; p.y = t.cy + dy / l * rr; p.z = t.z + dz / l * rr; n.set(dx / l, dy / l, dz / l); hit = true; }
        }
      }
    }
    return hit;
  }
}

const _tmpN = new THREE.Vector3();
const _visited = new Set();

function edgeNormal(pts, i) {
  const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length];
  const l = Math.hypot(x2 - x1, z2 - z1) || 1;
  return [(z2 - z1) / l, -(x2 - x1) / l];
}

// Merge non-indexed-compatible geometries (position, normal, color) into one.
function mergeGeos(geos) {
  const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
    if (g.attributes.color) col.set(g.attributes.color.array, o * 3); else col.fill(1, o * 3, (o + g.attributes.position.count) * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

export function pointInPoly(f, x, z) {
  let inside = false;
  const n = f.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = f[i * 2], zi = f[i * 2 + 1], xj = f[j * 2], zj = f[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

const _res = { x: 0, z: 0, d: 0 };
function closestOnPoly(f, x, z) {
  let best = Infinity, bx = 0, bz = 0;
  const n = f.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = f[j * 2], az = f[j * 2 + 1], cx = f[i * 2], cz = f[i * 2 + 1];
    const ex = cx - ax, ez = cz - az, l2 = ex * ex + ez * ez || 1;
    let t = ((x - ax) * ex + (z - az) * ez) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + ex * t, pz = az + ez * t, d = (px - x) ** 2 + (pz - z) ** 2;
    if (d < best) { best = d; bx = px; bz = pz; }
  }
  _res.x = bx; _res.z = bz; _res.d = Math.sqrt(best);
  return _res;
}

function makeLabel(text) {
  const c = document.createElement('canvas'), g = c.getContext('2d'), fs = 44;
  g.font = `bold ${fs}px system-ui, sans-serif`;
  c.width = Math.ceil(g.measureText(text).width) + 40; c.height = fs + 30;
  g.font = `bold ${fs}px system-ui, sans-serif`;
  g.fillStyle = 'rgba(15,26,20,0.72)'; roundRect(g, 0, 0, c.width, c.height, 18); g.fill();
  g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.fillText(text, 20, c.height / 2 + 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthWrite: false, fog: true }));
  s.scale.set(c.width * 0.06, c.height * 0.06, 1);
  return s;
}

export function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
