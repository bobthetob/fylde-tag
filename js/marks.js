// Map marks: drawings shared with the Map planner (planner.html) through the browser's storage.
// Marks drawn in the planner show up in the game, and marks drawn in the game (on roofs, roads,
// walls or the ground while walking or flying) show up in the planner and its "Copy list for Claude".
import * as THREE from 'three';
import { toLatLon, toGame } from './geo.js';

export const STORE = 'fyldeTag.plan.v1';
export const PRI = {
  high: { name: 'High', color: '#e5372b' }, med: { name: 'Medium', color: '#f28c18' },
  low: { name: 'Low', color: '#2f9e4f' }, idea: { name: 'Idea', color: '#2f7bd8' },
};
export const PRI_ORDER = ['high', 'med', 'low', 'idea'];
const R = 0.22;        // stroke radius (m)
const LIFT = 0.25;     // above the surface

function numberSprite(n, color) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill();
  g.lineWidth = 12; g.strokeStyle = color; g.stroke();
  g.fillStyle = '#111'; g.font = 'bold 64px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(n), 64, 68);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, depthWrite: false, fog: false }));
  s.scale.set(2.2, 2.2, 1); s.renderOrder = 50;
  return s;
}

export class Marks {
  constructor(scene, world) {
    this.world = world;
    this.group = new THREE.Group(); scene.add(this.group);
    this.mats = {};
    for (const k of PRI_ORDER) this.mats[k] = new THREE.MeshBasicMaterial({ color: PRI[k].color, fog: false });
    this.pri = 'high';
    this.items = [];
    this.stroke = null;
    // where the pointer / laser is aiming
    this.reticle = new THREE.Mesh(new THREE.RingGeometry(0.35, 0.55, 24), new THREE.MeshBasicMaterial({ color: PRI.high.color, side: THREE.DoubleSide, depthTest: false, fog: false }));
    this.reticle.rotation.x = -Math.PI / 2; this.reticle.renderOrder = 60; this.reticle.visible = false;
    scene.add(this.reticle);
    this.load();
    window.addEventListener('storage', (e) => { if (e.key === STORE) this.load(); });
  }

  load() {
    try { this.items = JSON.parse(localStorage.getItem(STORE) || '[]'); } catch { this.items = []; }
    this.rebuild();
  }

  save() { try { localStorage.setItem(STORE, JSON.stringify(this.items)); } catch { /* storage full or blocked */ } }

  setPri(p) { this.pri = p; this.reticle.material.color.set(PRI[p].color); }
  cyclePri() { this.setPri(PRI_ORDER[(PRI_ORDER.indexOf(this.pri) + 1) % PRI_ORDER.length]); return this.pri; }

  /** Surface point (ground, roof or wall) hit by a ray, or null. */
  hit(origin, dir, maxDist = 450) {
    const w = this.world, p = new THREE.Vector3();
    let prev = 0, t = 0.3;
    if (origin.y <= w.heightAt(origin.x, origin.z)) return null;
    while (t < maxDist) {
      p.copy(origin).addScaledVector(dir, t);
      if (p.y <= w.heightAt(p.x, p.z)) {
        let a = prev, b = t;
        for (let i = 0; i < 8; i++) { const m = (a + b) / 2; p.copy(origin).addScaledVector(dir, m); if (p.y <= w.heightAt(p.x, p.z)) b = m; else a = m; }
        p.copy(origin).addScaledVector(dir, a);
        return p;
      }
      prev = t; t += 0.4 + t * 0.01;
    }
    return null;
  }

  aim(origin, dir) {
    const p = this.hit(origin, dir);
    this.reticle.visible = !!p;
    if (p) this.reticle.position.set(p.x, p.y + 0.08, p.z);
    return p;
  }
  hideAim() { this.reticle.visible = false; }

  // ---------------- drawing
  begin() { this.stroke = { pts: [], mesh: null }; }
  add(p) {
    const s = this.stroke; if (!s || !p) return;
    const q = new THREE.Vector3(p.x, p.y + LIFT, p.z);
    const last = s.pts[s.pts.length - 1];
    if (last && last.distanceTo(q) < 0.6) return;
    if (last && last.distanceTo(q) > 25) return; // jumped to another surface far away: skip that point
    s.pts.push(q);
    if (s.pts.length >= 2) {
      if (s.mesh) { this.group.remove(s.mesh); s.mesh.geometry.dispose(); }
      s.mesh = this._tube(s.pts, false, this.pri); this.group.add(s.mesh);
    }
  }
  /** Finish the stroke and store it. Returns the new mark's number, or 0 if it was too short. */
  end() {
    const s = this.stroke; this.stroke = null;
    if (!s) return 0;
    if (s.mesh) { this.group.remove(s.mesh); s.mesh.geometry.dispose(); }
    let pts = s.pts;
    if (pts.length < 2) {
      if (!pts.length) return 0;
      pts = [pts[0]];   // a click without dragging: a pin
    }
    let kind = 'line';
    if (pts.length === 1) kind = 'pin';
    else if (pts.length >= 6 && pts[0].distanceTo(pts[pts.length - 1]) < Math.max(3, 0.15 * this._length(pts))) kind = 'area';
    const step = Math.max(1, Math.ceil(pts.length / 200));
    const keep = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const it = {
      id: Math.random().toString(36).slice(2, 9), kind, pri: this.pri, note: '', src: 'game',
      pts: keep.map((p) => toLatLon(p.x, p.z).map((v) => +v.toFixed(6))),
      ys: keep.map((p) => +p.y.toFixed(2)),
      at: new Date().toISOString(),
    };
    this.load();                       // pick up anything the planner changed meanwhile
    this.items.push(it); this.save(); this.rebuild();
    return this.items.length;
  }
  cancel() { if (this.stroke?.mesh) { this.group.remove(this.stroke.mesh); this.stroke.mesh.geometry.dispose(); } this.stroke = null; }

  undo() {
    this.load();
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (this.items[i].src === 'game') { this.items.splice(i, 1); this.save(); this.rebuild(); return true; }
    }
    return false;
  }

  setNote(n, note) {
    this.load();
    const it = this.items[n - 1]; if (!it) return;
    it.note = note; this.save();
  }

  // ---------------- meshes
  _length(pts) { let l = 0; for (let i = 1; i < pts.length; i++) l += pts[i].distanceTo(pts[i - 1]); return l; }

  _tube(pts, closed, pri) {
    const curve = new THREE.CurvePath();
    const all = closed ? [...pts, pts[0]] : pts;
    for (let i = 1; i < all.length; i++) curve.add(new THREE.LineCurve3(all[i - 1], all[i]));
    const g = new THREE.TubeGeometry(curve, Math.min(1200, Math.max(2, (all.length - 1) * 2)), R, 5, false);
    return new THREE.Mesh(g, this.mats[pri]);
  }

  /** planner marks have no heights: follow the ground / roofs every 2 m */
  _drape(ll) {
    const g = ll.map(([a, b]) => toGame(a, b)), out = [];
    for (let i = 0; i < g.length; i++) {
      const [x1, z1] = g[i];
      if (i > 0) {
        const [x0, z0] = g[i - 1], n = Math.min(200, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2));
        for (let k = 1; k < n; k++) { const x = x0 + (x1 - x0) * k / n, z = z0 + (z1 - z0) * k / n; out.push(new THREE.Vector3(x, this.world.heightAt(x, z) + LIFT, z)); }
      }
      out.push(new THREE.Vector3(x1, this.world.heightAt(x1, z1) + LIFT, z1));
    }
    return out;
  }

  rebuild() {
    for (const c of [...this.group.children]) {
      if (this.stroke && c === this.stroke.mesh) continue;
      this.group.remove(c); c.geometry?.dispose(); if (c.material?.map) { c.material.map.dispose(); c.material.dispose(); }
    }
    this.items.forEach((it, i) => {
      if (!PRI[it.pri] || !Array.isArray(it.pts) || !it.pts.length) return;
      let pts;
      if (it.ys && it.ys.length === it.pts.length) pts = it.pts.map(([a, b], k) => { const [x, z] = toGame(a, b); return new THREE.Vector3(x, it.ys[k], z); });
      else pts = it.kind === 'area' ? this._drape([...it.pts, it.pts[0]]) : this._drape(it.pts);
      let top;
      if (it.kind === 'pin' || pts.length < 2) {
        const p = pts[0];
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 8, 6), this.mats[it.pri]);
        pole.position.set(p.x, p.y + 4, p.z); this.group.add(pole);
        top = new THREE.Vector3(p.x, p.y + 9.2, p.z);
      } else {
        this.group.add(this._tube(pts, it.kind === 'area' && !!it.ys, it.pri));
        top = pts[0].clone(); top.y += 2.2;
      }
      const s = numberSprite(i + 1, PRI[it.pri].color); s.position.copy(top); this.group.add(s);
    });
  }
}
