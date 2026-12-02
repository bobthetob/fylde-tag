// Builds the 3D town from a map JSON file (format v2: terrain + real buildings + fences)
// and provides sphere collision against it.
import * as THREE from 'three';
import { makeAtlas, makeAtlasMaterial, makeGroundTexture, T, HOUSE_WALLS } from './textures.js';
import { addSwing, addClimbingFrame, addShop, houseHelpers } from './props.js';
import { addTudorHouse } from './house.js';

const CELL = 16;      // collision grid cell (m)
const CHUNK = 250;    // render chunk (m)
const NEAR = 170;     // full-detail trees, cars, lamps, fences within this distance
const FAR = 520;      // nothing beyond this is drawn (it's in the haze anyway)
const DRAPE = 7;      // max triangle edge for ground overlays so they follow the hills (m)
const LIFT = 0.07;    // overlays sit this far above the terrain

function seeded(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

const AREA_STYLE = {
  field: { color: '#9bb26a', order: 1 }, grass: { color: '#79ad57', order: 2 }, lot: { color: '#a3a39b', order: 3 },
  dirt: { color: '#a48c69', order: 4 }, wood: { color: '#5a7f40', order: 5 }, pitch: { color: '#6db556', order: 6 },
  paved: { color: '#85878a', order: 7 }, play: { color: '#b5755a', order: 8 }, water: { color: '#4a7f9e', order: 9 },
};
// overlay layers, drawn in this order
const L = { field: 0, grass: 1, lot: 2, dirt: 3, wood: 4, pitch: 5, paved: 6, play: 7, water: 8, pave: 9, kerb: 10, foot: 11, tar: 12, lines: 13 };
const NLAYERS = 14;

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
// concatenate builders in order (draw order inside one draw call follows index order)
function concatBuilders(list) {
  const out = new GeoBuilder();
  for (const b of list) {
    const off = out.count;
    for (let i = 0; i < b.pos.length; i++) { out.pos.push(b.pos[i]); out.nor.push(b.nor[i]); out.col.push(b.col[i]); }
    for (let i = 0; i < b.uv.length; i++) out.uv.push(b.uv[i]);
    for (let i = 0; i < b.idx.length; i++) out.idx.push(b.idx[i] + off);
  }
  return out;
}

function triangulate(pts) {
  const contour = pts.map(([x, z]) => new THREE.Vector2(x, z));
  try { return THREE.ShapeUtils.triangulateShape(contour, []); } catch { return []; }
}

function addFlatPolygon(b, pts, y, color, uvScale = 1 / 6, tile = 0) {
  const tris = triangulate(pts);
  const base = b.count;
  for (const [x, z] of pts) b.vert(x, y, z, 0, 1, 0, color, x * uvScale, z * uvScale, tile);
  for (const t of tris) {
    const [ax, az] = pts[t[0]], [bx, bz] = pts[t[1]], [cx, cz] = pts[t[2]];
    const up = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (up > 0) b.idx.push(base + t[0], base + t[1], base + t[2]);
    else b.idx.push(base + t[0], base + t[2], base + t[1]);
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
  if (v1 - v0 > u1 - u0) { [ux, uz] = [-uz, ux]; [u0, u1, v0, v1] = [v0, v1, -u1, -u0]; }
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  return { cx: cu * ux - cv * uz, cz: cu * uz + cv * ux, ux, uz, hl: (u1 - u0) / 2, hw: (v1 - v0) / 2, area: best.area };
}

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length]; a += x1 * z2 - x2 * z1; }
  return Math.abs(a / 2);
}

// ---------- terrain (8 m grid from LiDAR, triangle-interpolated exactly like the mesh) ----------
class Terrain {
  constructor(t) {
    this.step = t.step; this.nx = t.nx; this.nz = t.nz; this.x0 = t.x0; this.z0 = t.z0;
    this.h = new Float32Array(t.dm.length);
    for (let i = 0; i < t.dm.length; i++) this.h[i] = t.dm[i] / 10;
    let mn = Infinity; for (const v of this.h) mn = Math.min(mn, v); this.min = mn;
  }
  at(i, j) {
    i = i < 0 ? 0 : i >= this.nx ? this.nx - 1 : i; j = j < 0 ? 0 : j >= this.nz ? this.nz - 1 : j;
    return this.h[j * this.nx + i];
  }
  height(x, z) {
    const fx = (x - this.x0) / this.step, fz = (z - this.z0) / this.step;
    let i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0) i = 0; if (j < 0) j = 0; if (i > this.nx - 2) i = this.nx - 2; if (j > this.nz - 2) j = this.nz - 2;
    let u = fx - i, v = fz - j; u = u < 0 ? 0 : u > 1 ? 1 : u; v = v < 0 ? 0 : v > 1 ? 1 : v;
    const h00 = this.at(i, j), h10 = this.at(i + 1, j), h01 = this.at(i, j + 1), h11 = this.at(i + 1, j + 1);
    return u >= v ? h00 + (h10 - h00) * u + (h11 - h10) * v : h00 + (h01 - h00) * v + (h11 - h01) * u;
  }
}

// ---------- the World ----------
export class World {
  constructor(map) {
    this.map = map;
    const [minX, minZ, maxX, maxZ] = map.bounds;
    this.bounds = { minX, minZ, maxX, maxZ };
    this.terrain = new Terrain(map.terrain);
    this.group = new THREE.Group();
    this.buildings = [];
    this.trees = [];
    this.fences = [];
    this.grid = new Map();
    this.chunks = new Map();
    this._build();
  }

  ground(x, z) { return this.terrain.height(x, z); }

  cellKey(cx, cz) { return cx + ',' + cz; }
  _cell(cx, cz) {
    const k = this.cellKey(cx, cz);
    let c = this.grid.get(k);
    if (!c) { c = { b: [], t: [], f: [] }; this.grid.set(k, c); }
    return c;
  }
  _chunk(x, z) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK), k = cx + ',' + cz;
    let c = this.chunks.get(k);
    if (!c) {
      c = { x: (cx + 0.5) * CHUNK, z: (cz + 0.5) * CHUNK, near: new THREE.Group(), far: new THREE.Group(), city: new THREE.Group(),
        overlay: Array.from({ length: NLAYERS }, () => new GeoBuilder()), fence: new GeoBuilder() };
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

  // ----- draped ground overlays -----
  _drapeTri(layer, a, b, c, color, uvs) {
    const e1 = Math.hypot(b[0] - a[0], b[1] - a[1]), e2 = Math.hypot(c[0] - b[0], c[1] - b[1]), e3 = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const m = Math.max(e1, e2, e3);
    // only split where the ground isn't flat across the triangle (keeps the triangle count down)
    let bumpy = m > 48;
    if (!bumpy && m > DRAPE) {
      const ha = this.ground(a[0], a[1]), hb = this.ground(b[0], b[1]), hc = this.ground(c[0], c[1]);
      const dev = (x, z, lin) => Math.abs(this.ground(x, z) - lin);
      bumpy = dev((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (ha + hb) / 2) > 0.06 || dev((b[0] + c[0]) / 2, (b[1] + c[1]) / 2, (hb + hc) / 2) > 0.06 ||
        dev((c[0] + a[0]) / 2, (c[1] + a[1]) / 2, (hc + ha) / 2) > 0.06 || dev((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (ha + hb + hc) / 3) > 0.06;
    }
    if (bumpy) {
      if (m === e1) { const p = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; this._drapeTri(layer, a, p, c, color, uvs); this._drapeTri(layer, p, b, c, color, uvs); }
      else if (m === e2) { const p = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2]; this._drapeTri(layer, a, b, p, color, uvs); this._drapeTri(layer, a, p, c, color, uvs); }
      else { const p = [(c[0] + a[0]) / 2, (c[1] + a[1]) / 2]; this._drapeTri(layer, a, b, p, color, uvs); this._drapeTri(layer, p, b, c, color, uvs); }
      return;
    }
    const ch = this._chunk((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3);
    const g = ch.overlay[layer];
    const up = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    const vs = up > 0 ? [a, b, c] : [a, c, b];
    const base = g.count;
    for (const [x, z] of vs) g.vert(x, this.ground(x, z) + LIFT, z, 0, 1, 0, color, x * uvs, z * uvs);
    g.idx.push(base, base + 1, base + 2);
  }
  _drapePolygon(layer, pts, color, uvs) {
    for (const t of triangulate(pts)) this._drapeTri(layer, pts[t[0]], pts[t[1]], pts[t[2]], color, uvs);
  }
  _drapeQuad(layer, x1, z1, x2, z2, hw, color, uvs) {
    const len = Math.hypot(x2 - x1, z2 - z1); if (len < 0.01) return;
    const n = Math.max(1, Math.ceil(len / 40)); // long pieces; _drapeTri splits further only on bumpy ground
    const nx = -(z2 - z1) / len * hw, nz = (x2 - x1) / len * hw;
    for (let k = 0; k < n; k++) {
      const ax = x1 + (x2 - x1) * k / n, az = z1 + (z2 - z1) * k / n, bx = x1 + (x2 - x1) * (k + 1) / n, bz = z1 + (z2 - z1) * (k + 1) / n;
      this._drapeTri(layer, [ax + nx, az + nz], [bx + nx, bz + nz], [ax - nx, az - nz], color, uvs);
      this._drapeTri(layer, [ax - nx, az - nz], [bx + nx, bz + nz], [bx - nx, bz - nz], color, uvs);
    }
  }
  _drapeStrip(layer, pts, width, color, uvs) {
    const hw = width / 2;
    for (let i = 0; i < pts.length - 1; i++) this._drapeQuad(layer, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], hw, color, uvs);
    for (let i = 0; i < pts.length; i++) {
      const [x, z] = pts[i];
      if (i > 0 && i < pts.length - 1) {
        const ax = x - pts[i - 1][0], az = z - pts[i - 1][1], bx = pts[i + 1][0] - x, bz = pts[i + 1][1] - z;
        if ((ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1) > 0.985) continue;
      }
      const n = hw > 2 ? 10 : 6;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
        this._drapeTri(layer, [x, z], [x + Math.cos(a0) * hw, z + Math.sin(a0) * hw], [x + Math.cos(a1) * hw, z + Math.sin(a1) * hw], color, uvs);
      }
    }
  }

  _build() {
    const map = this.map, rand = seeded(42);
    const { minX, minZ, maxX, maxZ } = this.bounds;
    const groundTex = makeGroundTexture();
    const tr = this.terrain;

    // ---- terrain mesh, one per chunk ----
    const tb = new Map();
    const gcol = new THREE.Color('#86a46a'), n = new THREE.Vector3();
    for (let j = 0; j < tr.nz - 1; j++) for (let i = 0; i < tr.nx - 1; i++) {
      const x0 = tr.x0 + i * tr.step, z0 = tr.z0 + j * tr.step;
      const ch = this._chunk(x0 + tr.step / 2, z0 + tr.step / 2);
      let b = tb.get(ch); if (!b) { b = new GeoBuilder(); tb.set(ch, b); }
      const base = b.count;
      for (const [di, dj] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const ii = i + di, jj = j + dj, x = tr.x0 + ii * tr.step, z = tr.z0 + jj * tr.step;
        n.set(tr.at(ii - 1, jj) - tr.at(ii + 1, jj), 2 * tr.step, tr.at(ii, jj - 1) - tr.at(ii, jj + 1)).normalize();
        b.vert(x, tr.at(ii, jj), z, n.x, n.y, n.z, gcol, x / 7, z / 7);
      }
      // same diagonal as Terrain.height(): (0,0)-(1,1)
      b.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    const terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true, map: groundTex });
    for (const [ch, b] of tb) { const m = new THREE.Mesh(b.build(), terrainMat); m.renderOrder = -200; ch.city.add(m); }
    // flat surroundings outside the map
    const skirt = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#7f9a66' }));
    skirt.position.set(0, tr.min - 0.3, 0); skirt.renderOrder = -250; this.group.add(skirt);

    // ---- ground overlays: parks, water, roads (draped over the terrain) ----
    for (const a of map.areas) {
      const st = AREA_STYLE[a[0]]; if (!st) continue;
      const pts = []; for (let i = 1; i < a.length; i += 2) pts.push([a[i], a[i + 1]]);
      const c = new THREE.Color(st.color).offsetHSL(0, 0, (rand() - 0.5) * 0.04);
      this._drapePolygon(L[a[0]], pts, c, a[0] === 'water' ? 1 / 40 : 1 / 7);
    }
    const cPave = new THREE.Color('#bdbab2'), cKerb = new THREE.Color('#d9d6ce'), cFoot = new THREE.Color('#a8a090'), cTar = new THREE.Color('#5a5d62'), cLine = new THREE.Color('#f1eee4');
    for (const r of map.roads) {
      const w = r[0], isFoot = r[1] === 1;
      const pts = []; for (let i = 2; i < r.length; i += 2) pts.push([r[i], r[i + 1]]);
      if (isFoot) { this._drapeStrip(L.foot, pts, w, cFoot, 1 / 3); continue; }
      if (w >= 6) { this._drapeStrip(L.pave, pts, w + 3.6, cPave, 1 / 2); this._drapeStrip(L.kerb, pts, w + 0.5, cKerb, 1 / 2); }
      this._drapeStrip(L.tar, pts, w, cTar, 1 / 5);
      if (w >= 6) {
        const dash = w >= 8 ? [3, 6] : [1.5, 7.5], lw = w >= 8 ? 0.15 : 0.1;
        for (let i = 0; i < pts.length - 1; i++) {
          const [x1, z1] = pts[i], [x2, z2] = pts[i + 1], len = Math.hypot(x2 - x1, z2 - z1);
          if (w < 8 && len < 15) continue;
          for (let s = 1; s + dash[0] < len; s += dash[0] + dash[1]) {
            const t1 = s / len, t2 = (s + dash[0]) / len;
            this._drapeQuad(L.lines, x1 + (x2 - x1) * t1, z1 + (z2 - z1) * t1, x1 + (x2 - x1) * t2, z1 + (z2 - z1) * t2, lw, cLine, 1);
          }
        }
      }
    }
    const overlayMat = new THREE.MeshLambertMaterial({ vertexColors: true, map: groundTex, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6 });
    for (const ch of this.chunks.values()) {
      const merged = concatBuilders(ch.overlay);
      ch.overlay = null;
      if (!merged.count) continue;
      const m = new THREE.Mesh(merged.build(), overlayMat); m.renderOrder = -150; ch.city.add(m);
    }

    // ---- buildings ----
    this.atlas = makeAtlas();
    const atlasMat = makeAtlasMaterial(this.atlas);
    const builders = new Map();
    const bFor = (x, z) => { const ch = this._chunk(x, z); let b = builders.get(ch); if (!b) { b = new GeoBuilder(true); builders.set(ch, b); } return b; };
    const hdr = (map.version || 2) >= 3 ? 7 : 6;
    for (const bd of map.buildings) this._addBuilding(bd, bFor, rand, hdr);
    for (const [ch, b] of builders) ch.city.add(new THREE.Mesh(b.build(), atlasMat));

    // ---- fences, trees, lamps, cars ----
    this._addFences(map.fences || [], rand);
    this._addTrees(map.trees, rand);
    this._addLamps(map.lamps || []);
    this._addCars(map.cars || []);
    // hand-placed extras (playground kit, shops you can walk into)
    for (const pr of map.props || []) {
      if (pr[0] === 'swing') addSwing(this, pr[1], pr[2], pr[3] || 0);
      else if (pr[0] === 'climb') addClimbingFrame(this, pr[1], pr[2], pr[3] || 0);
      else if (pr[0] === 'shop') addShop(this, pr[1]);
      else if (pr[0] === 'house') addTudorHouse(this, pr[1], houseHelpers);
    }

    // ---- place-name signs ----
    const seen = new Set();
    for (const [name, x, z] of map.labels || []) {
      if (seen.has(name)) continue; seen.add(name);
      const s = makeLabel(name); s.position.set(x, this.heightAt(x, z) + 7, z); this.group.add(s);
    }

    // ---- map edge: soft glowing fence ----
    const fenceMat = new THREE.MeshBasicMaterial({ color: '#ffb238', transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, fog: false });
    const W = maxX - minX, D = maxZ - minZ, H = 45;
    [[W, (minX + maxX) / 2, minZ, 0], [W, (minX + maxX) / 2, maxZ, 0], [D, minX, (minZ + maxZ) / 2, Math.PI / 2], [D, maxX, (minZ + maxZ) / 2, Math.PI / 2]]
      .forEach(([len, x, z, ry]) => { const f = new THREE.Mesh(new THREE.PlaneGeometry(len, H), fenceMat); f.position.set(x, tr.min + H / 2 - 5, z); f.rotation.y = ry; this.group.add(f); });
  }

  // bd = [ridge, eave, base, style, front, pitched, bottom, x0, z0, x1, z1, ...] (heights relative to base).
  // bottom > 0: an upper section of a bigger building (e.g. a sports hall rising out of a lower block);
  // its walls start on the lower section's roof.
  // styles: 0/1 houses, 2 garage, 3 office, 4 industrial, 5 church, 6 civic (health centre, library, shops),
  // 7 sports / pool hall, 8 school or college
  _addBuilding(bd, bFor, rand, hdr = 7) {
    const [ridgeR, eaveR, base, style, front, pitched] = bd;
    const bottom = hdr >= 7 ? bd[6] : 0;
    const pts = []; for (let i = hdr; i < bd.length; i += 2) pts.push([bd[i], bd[i + 1]]);
    if (pts.length < 3) return;
    let cx = 0, cz = 0; for (const [x, z] of pts) { cx += x; cz += z; } cx /= pts.length; cz /= pts.length;
    const b = bFor(cx, cz);
    const area = polyArea(pts);
    const house = style === 0 || style === 1;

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
    else if (style === 6) { wall = T.civic; plain = T.civic; rowH = 3.8; }
    else if (style === 7) { wall = T.hall; plain = T.hall; rowH = 99; }
    else if (style === 8) { wall = T.school; plain = T.school; rowH = 3.7; }
    else { wall = T.church; plain = T.church; rowH = 4; }

    // real heights from LiDAR: hipped roof where the scan shows a pitched roof on a roughly rectangular footprint
    let roof = null, eaveRel = eaveR, topRel = ridgeR;
    if (pitched) {
      const obb = orientedBox(pts);
      if (obb && area / obb.area > 0.72 && obb.hw > 1.8) roof = { ...obb, eave: base + eaveR, rh: Math.max(0.8, ridgeR - eaveR) };
      else { eaveRel = topRel = (eaveR + ridgeR) / 2; }
    }
    const eaveAbs = base + eaveRel;
    const storeys = Math.max(1, Math.round(eaveRel / rowH));
    const vScale = storeys / eaveRel;
    const yBot = bottom > 0 ? base + bottom : base - 1.5; // sink walls into slopes
    const wallBot = base + bottom;
    const tileW = style === 7 ? 4.5 : 3;
    const parapet = !roof && !house && style !== 2 && style !== 4 && eaveRel > 3.5 ? 0.45 : 0;

    const shade = style >= 6 ? 0.95 + rand() * 0.05 : 0.88 + rand() * 0.14;
    const cTop = new THREE.Color(shade, shade, shade), cBot = new THREE.Color(shade * 0.72, shade * 0.72, shade * 0.74);

    let back = -1;
    if (front >= 0 && house) {
      const fn = edgeNormal(pts, front); let best = 0.5;
      for (let i = 0; i < pts.length; i++) { const n = edgeNormal(pts, i); const d = -(n[0] * fn[0] + n[1] * fn[1]); if (d > best) { best = d; back = i; } }
    }

    const wallQuad = (x1, z1, x2, z2, nx, nz, u0, u1, y0, y1, tile) => {
      const c0 = y0 <= base + 0.01 || (bottom > 0 && y0 <= wallBot + 0.01) ? cBot : cTop;
      const v0 = (y0 - base) * vScale, v1 = (y1 - base) * vScale - (y1 >= eaveAbs - 0.01 ? 0.0001 : 0);
      const a = b.vert(x1, y0, z1, nx, 0, nz, c0, u0, v0, tile);
      const b2 = b.vert(x2, y0, z2, nx, 0, nz, c0, u1, v0, tile);
      const c = b.vert(x2, y1, z2, nx, 0, nz, cTop, u1, v1, tile);
      const d = b.vert(x1, y1, z1, nx, 0, nz, cTop, u0, v1, tile);
      b.idx.push(a, c, b2, a, d, c);
    };

    for (let i = 0; i < pts.length; i++) {
      const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length];
      const len = Math.hypot(x2 - x1, z2 - z1); if (len < 0.01) continue;
      const nx = (z2 - z1) / len, nz = -(x2 - x1) / len;
      const n = Math.max(1, Math.round(len / tileW));
      let tile = wall;
      if (house && i !== front && i !== back && len < 6.5) tile = plain;
      if (len < 1.8) tile = plain;
      if (style === 2) tile = (i === front) ? T.garage : T.brickPlain;
      // plinth below ground level on slopes
      if (bottom <= 0) wallQuad(x1, z1, x2, z2, nx, nz, 0, n, yBot, base, plain);
      if (parapet) {
        // low wall around a flat roof (outside face + inside face)
        const pc = new THREE.Color(shade * 0.62, shade * 0.63, shade * 0.64);
        const y0 = eaveAbs, y1 = eaveAbs + parapet;
        const a = b.vert(x1, y0, z1, nx, 0, nz, pc, 0, 0, T.flatRoof), b2 = b.vert(x2, y0, z2, nx, 0, nz, pc, len / 4, 0, T.flatRoof);
        const c = b.vert(x2, y1, z2, nx, 0, nz, pc, len / 4, 0.1, T.flatRoof), d = b.vert(x1, y1, z1, nx, 0, nz, pc, 0, 0.1, T.flatRoof);
        b.idx.push(a, c, b2, a, d, c);
        const e = b.vert(x1, y0, z1, -nx, 0, -nz, pc, 0, 0, T.flatRoof), f2 = b.vert(x2, y0, z2, -nx, 0, -nz, pc, len / 4, 0, T.flatRoof);
        const g2 = b.vert(x2, y1, z2, -nx, 0, -nz, pc, len / 4, 0.1, T.flatRoof), h2 = b.vert(x1, y1, z1, -nx, 0, -nz, pc, 0, 0.1, T.flatRoof);
        b.idx.push(e, f2, g2, e, g2, h2);
      }
      if ((style === 6 || style === 8) && i === front && bottom <= 0 && len >= 9) {
        // glazed entrance / atrium in the middle of the side facing the road or car park
        const k = Math.max(1, Math.round(n / 2) - 1), w = Math.min(3, n - 2), t0 = k / n, t1 = (k + w) / n;
        const px = (t) => x1 + (x2 - x1) * t, pz = (t) => z1 + (z2 - z1) * t;
        const y1s = base + eaveRel / storeys;
        wallQuad(x1, z1, px(t0), pz(t0), nx, nz, 0, k, base, eaveAbs, tile);
        wallQuad(px(t0), pz(t0), px(t1), pz(t1), nx, nz, 0, w, base, y1s, T.entrance);
        if (storeys > 1) wallQuad(px(t0), pz(t0), px(t1), pz(t1), nx, nz, 0, w, y1s, eaveAbs, T.glass);
        wallQuad(px(t1), pz(t1), x2, z2, nx, nz, 0, n - k - w, base, eaveAbs, tile);
      } else if (house && i === front && len >= 2.4) {
        const k = Math.floor(n / 2), t0 = k / n, t1 = (k + 1) / n;
        const px = (t) => x1 + (x2 - x1) * t, pz = (t) => z1 + (z2 - z1) * t;
        if (k > 0) wallQuad(x1, z1, px(t0), pz(t0), nx, nz, 0, k, base, eaveAbs, tile);
        wallQuad(px(t0), pz(t0), px(t1), pz(t1), nx, nz, 0, 1, base, base + eaveRel / storeys, wall + 1);
        if (storeys > 1) wallQuad(px(t0), pz(t0), px(t1), pz(t1), nx, nz, 0, 1, base + eaveRel / storeys, eaveAbs, tile);
        if (k + 1 < n) wallQuad(px(t1), pz(t1), x2, z2, nx, nz, 0, n - k - 1, base, eaveAbs, tile);
      } else {
        wallQuad(x1, z1, x2, z2, nx, nz, 0, style === 2 && i === front ? 1 : n, wallBot, eaveAbs, tile);
      }
    }

    const roofCol = new THREE.Color(shade, shade, shade);
    if (roof) this._hipRoof(b, roof, roofTile, roofCol, rand);
    else addFlatPolygon(b, pts, base + topRel, roofCol, 1 / 4, T.flatRoof);

    const f = new Float32Array(pts.length * 2);
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    pts.forEach(([x, z], i) => { f[i * 2] = x; f[i * 2 + 1] = z; bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z); });
    this._addCollider({ pts: f, base: yBot, h: roof ? roof.eave + roof.rh : base + topRel, eave: roof ? roof.eave : base + topRel, roof, minX: bx0, maxX: bx1, minZ: bz0, maxZ: bz1 });
  }

  _hipRoof(b, r, tile, col, rand) {
    const o = 0.3;
    const { cx, cz, ux, uz } = r, vx = -uz, vz = ux;
    const hl = r.hl + o, hw = r.hw + o, y0 = r.eave - o * (r.rh / r.hw), y1 = r.eave + r.rh;
    const P = (u, v, y) => [cx + ux * u + vx * v, y, cz + uz * u + vz * v];
    const ridge = Math.max(0, hl - hw);
    const A = P(-hl, -hw, y0), B = P(hl, -hw, y0), C = P(hl, hw, y0), D = P(-hl, hw, y0);
    const R1 = P(-ridge, 0, y1), R2 = P(ridge, 0, y1);
    const face = (vs) => {
      const [p0, p1, p2] = vs;
      const e1 = new THREE.Vector3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const e2 = new THREE.Vector3(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
      const n = new THREE.Vector3().crossVectors(e2, e1).normalize();
      if (n.y < 0) { n.negate(); vs = vs.slice().reverse(); }
      const t = e1.clone().setY(0).normalize();
      const base = b.count;
      for (const p of vs) {
        const u = (p[0] * t.x + p[2] * t.z) / 2.6;
        const v = (p[1] - y0) / Math.max(0.3, Math.sqrt(1 - n.y * n.y)) / 2.6;
        b.vert(p[0], p[1], p[2], n.x, n.y, n.z, col, u, v, tile);
      }
      for (let i = 1; i < vs.length - 1; i++) b.idx.push(base, base + i + 1, base + i);
    };
    face([A, B, R2, R1]); face([C, D, R1, R2]); face([B, C, R2]); face([D, A, R1]);
    const sb = b.count, sc = new THREE.Color(0.85, 0.85, 0.82);
    for (const p of [A, B, C, D]) b.vert(p[0], p[1], p[2], 0, -1, 0, sc, 0, 0, T.plainWhite);
    b.idx.push(sb, sb + 1, sb + 2, sb, sb + 2, sb + 3);
    if (rand() < 0.5 && ridge > 0.6) {
      const s = (rand() < 0.5 ? -1 : 1) * ridge * 0.8, cw = 0.45, cd = 0.9, ch = 1.1;
      const bp = P(s, 0, 0);
      const corners = [[-cw, -cd], [cw, -cd], [cw, cd], [-cw, cd]].map(([a, c]) => [bp[0] + ux * a + vx * c, bp[2] + uz * a + vz * c]);
      const ytop = y1 + ch, ybot = y1 - 1.2;
      for (let i = 0; i < 4; i++) {
        const [x1, z1] = corners[i], [x2, z2] = corners[(i + 1) % 4];
        const l = Math.hypot(x2 - x1, z2 - z1), nx = (z2 - z1) / l, nz = -(x2 - x1) / l;
        const q = b.count;
        b.vert(x1, ybot, z1, nx, 0, nz, col, 0, 0, T.plainRed); b.vert(x2, ybot, z2, nx, 0, nz, col, l / 3, 0, T.plainRed);
        b.vert(x2, ytop, z2, nx, 0, nz, col, l / 3, 0.8, T.plainRed); b.vert(x1, ytop, z1, nx, 0, nz, col, 0, 0.8, T.plainRed);
        b.idx.push(q, q + 2, q + 1, q, q + 3, q + 2);
      }
      addFlatPolygon(b, corners, ytop, col, 1 / 4, T.flatRoof);
    }
  }

  // fences: [ax, az, bx, bz, height] along real property boundaries
  _addFences(data, rand) {
    if (!data.length) return;
    const wood = [new THREE.Color('#7a5a3c'), new THREE.Color('#6b4f36'), new THREE.Color('#8a6a48')];
    const low = [new THREE.Color('#8c5a46'), new THREE.Color('#4f7a3a'), new THREE.Color('#b7b1a5')]; // brick wall, hedge, render wall
    const dark = new THREE.Color();
    for (const [ax, az, bx, bz, h] of data) {
      const ya = this.ground(ax, az), yb = this.ground(bx, bz);
      const ch = this._chunk((ax + bx) / 2, (az + bz) / 2);
      const g = ch.fence;
      // colour by neighbourhood (so one boundary line stays one colour)
      const hsh = Math.abs(Math.floor((ax + bx) / 30) * 73856093 ^ Math.floor((az + bz) / 30) * 19349663) % 3;
      const c = (h >= 1.4 ? wood : low)[hsh];
      dark.copy(c).multiplyScalar(0.7);
      const len = Math.hypot(bx - ax, bz - az) || 1, nx = (bz - az) / len, nz = -(bx - ax) / len;
      const q = g.count;
      g.vert(ax, ya - 0.2, az, nx, 0, nz, dark, 0, 0); g.vert(bx, yb - 0.2, bz, nx, 0, nz, dark, len / 1.8, 0);
      g.vert(bx, yb + h, bz, nx, 0, nz, c, len / 1.8, 1); g.vert(ax, ya + h, az, nx, 0, nz, c, 0, 1);
      g.idx.push(q, q + 2, q + 1, q, q + 3, q + 2);
      const id = this.fences.push({ ax, az, bx, bz, ya, yb, h }) - 1;
      for (let gx = Math.floor((Math.min(ax, bx) - 0.5) / CELL); gx <= Math.floor((Math.max(ax, bx) + 0.5) / CELL); gx++)
        for (let gz = Math.floor((Math.min(az, bz) - 0.5) / CELL); gz <= Math.floor((Math.max(az, bz) + 0.5) / CELL); gz++) this._cell(gx, gz).f.push(id);
    }
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, map: makeFenceTexture() });
    for (const ch of this.chunks.values()) {
      if (ch.fence.count) ch.near.add(new THREE.Mesh(ch.fence.build(), mat));
      ch.fence = null;
    }
  }

  _addTrees(data, rand) {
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
    const shadowMat = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -8 });

    const buckets = new Map();
    data.forEach((t) => { const ch = this._chunk(t[0], t[1]); (buckets.get(ch) || buckets.set(ch, []).get(ch)).push(t); });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
    const Y = new THREE.Vector3(0, 1, 0);
    for (const [ch, list] of buckets) {
      const dec = list.filter((t) => t[4] !== 1), con = list.filter((t) => t[4] === 1);
      const mk = (geo, mat, n) => new THREE.InstancedMesh(geo, mat, n);
      const dN = mk(decNear, leafMat, dec.length), dF = mk(decFar, leafMat, dec.length);
      const cN = mk(conNear, leafMat, con.length), cF = mk(conFar, leafMat, con.length);
      const tN = mk(trunkGeo, trunkMat, list.length), tF = mk(trunkFar, trunkMat, list.length);
      const sh = mk(shadowGeo, shadowMat, list.length); sh.renderOrder = -140;
      let di = 0, ci = 0;
      list.forEach((t, i) => {
        const [x, z, h, cr, kind] = t;
        const y0 = this.ground(x, z);
        const conifer = kind === 1;
        const r = conifer ? Math.min(cr, h * 0.22) : Math.min(cr, h * 0.42 + 0.6);
        const crownH = conifer ? h * 0.88 : Math.min(h * 0.82, Math.max(h * 0.66, r * 1.5));
        const trunkH = conifer ? h * 0.18 : h - crownH * 0.92;
        const trunkR = 0.1 + h * 0.016;
        q.setFromAxisAngle(Y, rand() * Math.PI * 2);
        m.compose(p.set(x, y0 - 0.3, z), q, s.set(trunkR, trunkH + crownH * 0.3 + 0.3, trunkR)); tN.setMatrixAt(i, m); tF.setMatrixAt(i, m);
        m.compose(p.set(x, y0 + 0.06, z), q.identity(), s.set(r * 1.1, 1, r * 1.1)); sh.setMatrixAt(i, m);
        q.setFromAxisAngle(Y, rand() * Math.PI * 2);
        m.compose(p.set(x, y0 + h - crownH / 2, z), q, s.set(r, crownH / 2, r));
        if (conifer) {
          col.setHSL(0.36 + rand() * 0.04, 0.35 + rand() * 0.1, 0.2 + rand() * 0.05);
          cN.setMatrixAt(ci, m); cF.setMatrixAt(ci, m); cN.setColorAt(ci, col); cF.setColorAt(ci, col); ci++;
        } else {
          col.setHSL(0.24 + rand() * 0.07, 0.42 + rand() * 0.18, 0.26 + rand() * 0.1);
          dN.setMatrixAt(di, m); dF.setMatrixAt(di, m); dN.setColorAt(di, col); dF.setColorAt(di, col); di++;
        }
        this._addPole({ x, z, base: y0, trunkR: trunkR * 1.4, trunkH: y0 + trunkH + 0.5, cy: y0 + h - crownH / 2, cr: Math.min(r, crownH / 2) * 0.95 });
      });
      for (const im of [dN, dF, cN, cF, tN, tF, sh]) { im.instanceMatrix.needsUpdate = true; if (im.count) im.computeBoundingSphere(); }
      ch.near.add(dN, cN, tN, sh); ch.far.add(dF, cF, tF);
    }
  }

  _addLamps(data) {
    if (!data.length) return;
    const grey = (g, k) => { const c = new Float32Array(g.attributes.position.count * 3).fill(k); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; };
    const geo = mergeGeos([
      grey(new THREE.CylinderGeometry(0.06, 0.09, 6, 6, 1, true).translate(0, 3, 0), 0.55),
      grey(new THREE.BoxGeometry(0.07, 0.07, 1.1).translate(0, 5.95, 0.5), 0.55),
      grey(new THREE.BoxGeometry(0.22, 0.12, 0.55).translate(0, 5.92, 1.1), 0.4),
      grey(new THREE.BoxGeometry(0.16, 0.02, 0.45).translate(0, 5.85, 1.1), 1.0),
    ]);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, color: '#c9cdd1' });
    const buckets = new Map();
    data.forEach((l) => { const ch = this._chunk(l[0], l[1]); (buckets.get(ch) || buckets.set(ch, []).get(ch)).push(l); });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (const [ch, list] of buckets) {
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach(([x, z, a], i) => {
        const y0 = this.ground(x, z);
        m.compose(p.set(x, y0, z), q.setFromAxisAngle(Y, a), one); im.setMatrixAt(i, m);
        this._addPole({ x, z, base: y0, trunkR: 0.12, trunkH: y0 + 6.1, cy: -1000, cr: 0 });
      });
      im.computeBoundingSphere(); ch.near.add(im);
    }
  }

  _addCars(data) {
    if (!data.length) return;
    const paint = (g, k) => { const c = new Float32Array(g.attributes.position.count * 3).fill(k); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; };
    const parts = [
      paint(new THREE.BoxGeometry(1.78, 0.62, 4.2).translate(0, 0.62, 0), 1),
      paint(new THREE.BoxGeometry(1.56, 0.5, 2.2).translate(0, 1.17, -0.2), 1),
      paint(new THREE.BoxGeometry(1.6, 0.4, 2.0).translate(0, 1.17, -0.2), 0.12),
      paint(new THREE.BoxGeometry(1.5, 0.14, 0.04).translate(0, 0.75, 2.11), 2.2),
    ];
    for (const [wx, wz] of [[-0.82, 1.35], [0.82, 1.35], [-0.82, -1.35], [0.82, -1.35]])
      parts.push(paint(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 7).rotateZ(Math.PI / 2).translate(wx, 0.33, wz), 0.06));
    const geo = mergeGeos(parts);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const palette = ['#c8ccd0', '#f2f2f0', '#1e2124', '#1f3557', '#8e1d1d', '#5c6166', '#2d4a3a', '#3a6fb0'].map((c) => new THREE.Color(c));
    const buckets = new Map();
    data.forEach((c) => { const ch = this._chunk(c[0], c[1]); (buckets.get(ch) || buckets.set(ch, []).get(ch)).push(c); });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (const [ch, list] of buckets) {
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach(([x, z, a, ci], i) => {
        const y0 = this.ground(x, z);
        m.compose(p.set(x, y0, z), q.setFromAxisAngle(Y, a), one); im.setMatrixAt(i, m);
        im.setColorAt(i, palette[ci % palette.length]);
        const ux = Math.sin(a), uz = Math.cos(a), vx = uz, vz = -ux, hl = 2.1, hw = 0.9;
        const f = new Float32Array([x - ux * hl - vx * hw, z - uz * hl - vz * hw, x + ux * hl - vx * hw, z + uz * hl - vz * hw,
          x + ux * hl + vx * hw, z + uz * hl + vz * hw, x - ux * hl + vx * hw, z - uz * hl + vz * hw]);
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let k = 0; k < 8; k += 2) { x0 = Math.min(x0, f[k]); x1 = Math.max(x1, f[k]); z0 = Math.min(z0, f[k + 1]); z1 = Math.max(z1, f[k + 1]); }
        this._addCollider({ pts: f, base: y0 - 0.5, h: y0 + 1.42, eave: y0 + 1.42, roof: null, minX: x0, maxX: x1, minZ: z0, maxZ: z1 });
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

  _top(b, x, z) {
    if (!b.roof) return b.h;
    const r = b.roof, dx = x - r.cx, dz = z - r.cz;
    const u = Math.abs(dx * r.ux + dz * r.uz), v = Math.abs(-dx * r.uz + dz * r.ux);
    const t = Math.min(r.hw - v, r.hl - u) / r.hw;
    return r.eave + r.rh * THREE.MathUtils.clamp(t, 0, 1);
  }

  /** Highest solid surface at (x,z): ground or a roof. */
  heightAt(x, z) {
    let h = this.ground(x, z);
    const c = this.grid.get(this.cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (c) for (const id of c.b) {
      const b = this.buildings[id];
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInPoly(b.pts, x, z)) h = Math.max(h, this._top(b, x, z));
    }
    return h;
  }

  findOpenSpot(x, z, radius = 8) {
    for (let i = 0; i < 80; i++) {
      const a = Math.random() * Math.PI * 2, r = i === 0 ? 0 : Math.random() * radius * (1 + i / 20);
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const gy = this.ground(px, pz);
      if (!this.collideSphere(new THREE.Vector3(px, gy + 1.2, pz), 1.0, null, true)) return new THREE.Vector3(px, gy, pz);
    }
    return new THREE.Vector3(x, this.ground(x, z), z);
  }

  /**
   * Pushes sphere centre `p` (modified in place) out of the world. Returns true if it touched anything.
   * outNormal (optional) receives the push direction. testOnly: report overlap without moving p.
   */
  collideSphere(p, r, outNormal, testOnly = false) {
    let hit = false;
    const n = outNormal || _tmpN;
    n.set(0, 0, 0);
    const g = this.ground(p.x, p.z);
    if (p.y < g + r) { if (testOnly) return true; p.y = g + r; n.set(0, 1, 0); hit = true; }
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
        if (p.y - r > b.h || p.y + r < b.base) continue;
        if (p.x + r < b.minX || p.x - r > b.maxX || p.z + r < b.minZ || p.z - r > b.maxZ) continue;
        const res = closestOnPoly(b.pts, p.x, p.z);
        if (pointInPoly(b.pts, p.x, p.z)) {
          const top = this._top(b, p.x, p.z);
          if (p.y - r > top) continue;
          const up = top + r - p.y, side = res.d + r;
          if (testOnly) return true;
          if (b.ceil && p.y < (b.base + top) / 2) { p.y = b.base - r; n.set(0, -1, 0); }   // a ceiling: push down, not through
          else if (up <= side) { p.y = top + r; n.set(0, 1, 0); }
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
        if (p.y < t.trunkH && p.y > t.base - 1) {
          const dx = p.x - t.x, dz = p.z - t.z, d = Math.hypot(dx, dz), rr = t.trunkR + r;
          if (d < rr) { if (testOnly) return true; const l = d || 1; p.x = t.x + dx / l * rr; p.z = t.z + dz / l * rr; n.set(dx / l, 0, dz / l); hit = true; }
        }
        if (t.cr > 0) {
          const dx = p.x - t.x, dy = p.y - t.cy, dz = p.z - t.z, d = Math.hypot(dx, dy, dz), rr = t.cr + r;
          if (d < rr) { if (testOnly) return true; const l = d || 1; p.x = t.x + dx / l * rr; p.y = t.cy + dy / l * rr; p.z = t.z + dz / l * rr; n.set(dx / l, dy / l, dz / l); hit = true; }
        }
      }
      for (const id of c.f) {
        if (visited.has(1e7 + id)) continue; visited.add(1e7 + id);
        const f = this.fences[id];
        const ex = f.bx - f.ax, ez = f.bz - f.az, l2 = ex * ex + ez * ez || 1;
        let t = ((p.x - f.ax) * ex + (p.z - f.az) * ez) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = f.ax + ex * t, qz = f.az + ez * t, top = f.ya + (f.yb - f.ya) * t + f.h;
        const dx = p.x - qx, dz = p.z - qz, d = Math.hypot(dx, dz), th = 0.05;
        if (p.y <= top) {
          if (d < r + th) {
            if (testOnly) return true;
            let ux = dx / (d || 1), uz = dz / (d || 1);
            if (d < 1e-4) { ux = ez / Math.sqrt(l2); uz = -ex / Math.sqrt(l2); }
            p.x = qx + ux * (r + th); p.z = qz + uz * (r + th); n.set(ux, 0, uz); hit = true;
          }
        } else {
          const dy = p.y - top, d3 = Math.hypot(Math.max(0, d - th), dy);
          if (d3 < r) {
            if (testOnly) return true;
            const k = (r - d3);
            const nx2 = d > th ? dx / d * (d - th) / (d3 || 1) : 0, ny2 = dy / (d3 || 1), nz2 = d > th ? dz / d * (d - th) / (d3 || 1) : 0;
            p.x += nx2 * k; p.y += ny2 * k; p.z += nz2 * k; n.set(nx2, ny2, nz2); hit = true;
          }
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

function makeFenceTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#e0e0e0'; g.fillRect(0, 0, 128, 64);
  for (let i = 0; i < 16; i++) { const v = 200 + (i * 37) % 50; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(i * 8, 0, 7, 64); }
  g.fillStyle = '#9a9a9a'; g.fillRect(0, 0, 5, 64); g.fillRect(0, 6, 128, 3); g.fillRect(0, 50, 128, 3);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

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
