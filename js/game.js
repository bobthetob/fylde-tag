// Tag rules (run by the host) + drawing the other players.
import * as THREE from 'three';
import { roundRect } from './world.js';

const TICK = 1 / 20;           // network send rate
const TAG_DIST_HEAD = 0.34;    // hand-to-head distance that counts as a tag
const TAG_DIST_BODY = 0.36;    // hand-to-body distance that counts as a tag
const NO_TAGBACK = 3;          // seconds (classic mode)
const ROUND_END_PAUSE = 6;     // seconds between infection rounds

export const IT_COLOR = '#ff4b2b';

const r3 = (v) => Math.round(v * 1000) / 1000;

export class TagGame {
  constructor({ net, scene, me, mode }) {
    this.net = net;
    this.scene = scene;
    this.mode = mode || 'infection';
    this.myId = net ? net.myId : 'solo';
    this.players = new Map();
    this.phase = 'waiting';
    this.message = net ? 'Waiting for friends to join...' : 'Solo mode - explore the map!';
    this.events = [];          // local events for main.js (sounds/haptics): {type:'tagged'|'tagger'|'tag'}
    this.sendTimer = 0;
    this.overAt = 0;
    this.players.set(this.myId, this._newPlayer(this.myId, me.name, me.color, true));

    if (net) {
      net.onMessage = (from, msg) => this._onMessage(from, msg);
      net.onLeave = (id) => {
        if (net.isHost) this._removePlayer(id);
        else { this.message = 'The room creator left. Reload the page to start a new room.'; this.hostGone = true; }
      };
      if (!net.isHost) net.sendToHost({ t: 'hello', name: me.name, color: me.color });
    }
  }

  get isHost() { return !this.net || this.net.isHost; }
  get me() { return this.players.get(this.myId); }
  get amIt() { return !!this.me?.it; }
  get count() { return this.players.size; }

  _newPlayer(id, name, color, local = false) {
    return { id, name: (name || 'Player').slice(0, 14), color: color || '#4fb3ff', it: false, pose: null,
      immuneUntil: 0, local, avatar: local ? null : new Avatar(this.scene, name, color) };
  }

  _removePlayer(id) {
    const p = this.players.get(id);
    if (!p || p.local) return;
    p.avatar?.dispose();
    this.players.delete(id);
  }

  _onMessage(from, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (this.isHost) {
      if (msg.t === 'hello') {
        if (!this.players.has(from)) this.players.set(from, this._newPlayer(from, String(msg.name || ''), String(msg.color || '')));
      } else if (msg.t === 'pose') {
        const p = this.players.get(from);
        if (p) p.pose = msg.p;
      }
    } else {
      if (msg.t === 'state') this._applyState(msg);
      else if (msg.t === 'tag') this._tagEvent(msg.who, msg.by);
    }
  }

  _applyState(s) {
    this.mode = s.mode; this.phase = s.phase; this.message = s.msg;
    const seen = new Set();
    for (const ps of s.players) {
      seen.add(ps.id);
      let p = this.players.get(ps.id);
      if (!p) {
        if (ps.id === this.myId) continue;
        p = this._newPlayer(ps.id, ps.name, ps.color);
        this.players.set(ps.id, p);
      }
      p.it = ps.it;
      if (!p.local) p.pose = ps.p;
    }
    for (const id of [...this.players.keys()]) if (!seen.has(id) && id !== this.myId) this._removePlayer(id);
  }

  _tagEvent(who, by) {
    if (who === this.myId) this.events.push({ type: 'tagged' });
    else if (by === this.myId) this.events.push({ type: 'tagger' });
    else this.events.push({ type: 'tag' });
  }

  /** myPose: {h:[x,y,z,qx,qy,qz,qw], l:[x,y,z]|null, r:[x,y,z]|null} */
  update(dt, myPose) {
    const me = this.me;
    me.pose = myPose;
    this.sendTimer += dt;
    if (this.sendTimer >= TICK) {
      this.sendTimer = 0;
      if (this.isHost) this._hostTick();
      else if (this.net && !this.hostGone) this.net.sendToHost({ t: 'pose', p: myPose });
    }
    for (const p of this.players.values()) if (p.avatar) p.avatar.update(dt, p.pose, p.it);
  }

  _hostTick() {
    const now = performance.now() / 1000;
    const list = [...this.players.values()];
    const n = list.length;

    if (!this.net) {
      this.phase = 'solo';
    } else if (n < 2) {
      this.phase = 'waiting';
      this.message = 'Waiting for friends to join...';
      list.forEach((p) => (p.it = false));
    } else {
      const its = list.filter((p) => p.it);
      if (this.phase === 'over') {
        if (now - this.overAt > ROUND_END_PAUSE) { list.forEach((p) => (p.it = false)); this._startRound(list); }
      } else if (this.phase === 'waiting' || its.length === 0) {
        this._startRound(list);
      } else {
        this._checkTags(list, now);
        if (this.mode === 'infection' && list.every((p) => p.it)) {
          this.phase = 'over';
          this.overAt = now;
          this.message = `${this.lastCaught || 'Everyone'} lasted the longest! New round soon...`;
        }
      }
    }

    if (this.net) {
      this.net.broadcast({
        t: 'state', mode: this.mode, phase: this.phase, msg: this.message,
        players: list.map((p) => ({ id: p.id, name: p.name, color: p.color, it: p.it, p: p.pose })),
      });
    }
  }

  _startRound(list) {
    const it = list[Math.floor(Math.random() * list.length)];
    it.it = true;
    this.phase = 'playing';
    this.lastCaught = null;
    this.message = `${it.name} is IT! ${this.mode === 'infection' ? 'Tagged players join them.' : 'Pass it on!'}`;
    const ev = { t: 'tag', who: it.id, by: null };
    this.net.broadcast(ev);
    this._tagEvent(it.id, null);
  }

  _checkTags(list, now) {
    const hands = new THREE.Vector3(), target = new THREE.Vector3();
    for (const a of list) {
      if (!a.it || !a.pose) continue;
      for (const b of list) {
        if (b === a || b.it || !b.pose || now < b.immuneUntil) continue;
        const h = b.pose.h;
        let tagged = false;
        for (const hp of [a.pose.l, a.pose.r]) {
          if (!hp) continue;
          hands.set(hp[0], hp[1], hp[2]);
          if (hands.distanceTo(target.set(h[0], h[1], h[2])) < TAG_DIST_HEAD ||
              hands.distanceTo(target.set(h[0], h[1] - 0.38, h[2])) < TAG_DIST_BODY) { tagged = true; break; }
        }
        if (!tagged) continue;
        b.it = true;
        if (this.mode === 'classic') {
          a.it = false;
          a.immuneUntil = now + NO_TAGBACK;
          this.message = `${b.name} is IT!`;
        } else {
          this.lastCaught = b.name;
          const left = list.filter((p) => !p.it).length;
          this.message = left > 0 ? `${a.name} caught ${b.name}! ${left} left to catch.` : this.message;
        }
        this.net.broadcast({ t: 'tag', who: b.id, by: a.id });
        this._tagEvent(b.id, a.id);
        if (this.mode === 'classic') return; // one tag per tick in classic
      }
    }
  }

  static makePose(headPos, headQuat, l, r) {
    return {
      h: [r3(headPos.x), r3(headPos.y), r3(headPos.z), r3(headQuat.x), r3(headQuat.y), r3(headQuat.z), r3(headQuat.w)],
      l: l ? [r3(l.x), r3(l.y), r3(l.z)] : null,
      r: r ? [r3(r.x), r3(r.y), r3(r.z)] : null,
    };
  }
}

// ---------- avatar for other players: a round fuzzy-ish blob with big eyes and floating mitts ----------
const headGeo = new THREE.SphereGeometry(0.2, 20, 14);
const bodyGeo = new THREE.CapsuleGeometry(0.19, 0.22, 6, 12);
const eyeGeo = new THREE.SphereGeometry(0.055, 12, 8);
const pupilGeo = new THREE.SphereGeometry(0.028, 10, 6);
const handGeo = new THREE.SphereGeometry(0.075, 14, 10);
const hornGeo = new THREE.ConeGeometry(0.05, 0.16, 8);
const eyeMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
const pupilMat = new THREE.MeshBasicMaterial({ color: '#111111' });

export class Avatar {
  constructor(scene, name, color) {
    this.scene = scene;
    this.color = new THREE.Color(color || '#4fb3ff');
    this.mat = new THREE.MeshLambertMaterial({ color: this.color });
    this.root = new THREE.Group();
    this.head = new THREE.Group();
    const headMesh = new THREE.Mesh(headGeo, this.mat);
    this.head.add(headMesh);
    for (const sx of [-1, 1]) {
      const e = new THREE.Mesh(eyeGeo, eyeMat); e.position.set(0.075 * sx, 0.04, -0.165); this.head.add(e);
      const pu = new THREE.Mesh(pupilGeo, pupilMat); pu.position.set(0.075 * sx, 0.04, -0.212); this.head.add(pu);
    }
    // little horns appear when IT
    this.horns = new THREE.Group();
    for (const sx of [-1, 1]) {
      const h = new THREE.Mesh(hornGeo, new THREE.MeshLambertMaterial({ color: '#ffd54a', emissive: '#663300' }));
      h.position.set(0.11 * sx, 0.2, 0); h.rotation.z = -0.35 * sx; this.horns.add(h);
    }
    this.head.add(this.horns);
    this.body = new THREE.Mesh(bodyGeo, this.mat);
    this.hands = [new THREE.Mesh(handGeo, this.mat), new THREE.Mesh(handGeo, this.mat)];
    this.tag = makeNameTag(name);
    this.root.add(this.head, this.body, ...this.hands, this.tag);
    scene.add(this.root);
    this.ready = false;
  }

  update(dt, pose, it) {
    if (!pose) { this.root.visible = false; return; }
    this.root.visible = true;
    const k = this.ready ? 1 - Math.exp(-dt * 18) : 1;
    const h = pose.h;
    this.head.position.lerp(_v.set(h[0], h[1], h[2]), k);
    this.head.quaternion.slerp(_q.set(h[3], h[4], h[5], h[6]), k);
    // body hangs under the head, only turns left/right
    _e.setFromQuaternion(this.head.quaternion, 'YXZ');
    this.body.position.copy(this.head.position).add(_v.set(0, -0.42, 0));
    this.body.rotation.set(0, _e.y, 0);
    const hp = [pose.l, pose.r];
    for (let i = 0; i < 2; i++) {
      const m = this.hands[i];
      if (hp[i]) { m.visible = true; m.position.lerp(_v.set(hp[i][0], hp[i][1], hp[i][2]), k); }
      else m.visible = false;
    }
    this.tag.position.copy(this.head.position).add(_v.set(0, 0.42, 0));
    this.mat.color.copy(it ? _c.set(IT_COLOR) : this.color);
    this.mat.emissive.set(it ? '#5a0d00' : '#000000');
    this.horns.visible = !!it;
    this.ready = true;
  }

  dispose() {
    this.scene.remove(this.root);
    this.mat.dispose();
    this.tag.material.map.dispose(); this.tag.material.dispose();
  }
}

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _c = new THREE.Color();

function makeNameTag(name) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  g.font = 'bold 40px system-ui, sans-serif';
  const w = Math.ceil(g.measureText(name).width) + 32;
  c.width = Math.max(64, w); c.height = 60;
  g.font = 'bold 40px system-ui, sans-serif';
  g.fillStyle = 'rgba(0,0,0,0.55)'; roundRect(g, 0, 0, c.width, c.height, 14); g.fill();
  g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.textAlign = 'center';
  g.fillText(name, c.width / 2, c.height / 2 + 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthWrite: false }));
  s.scale.set(c.width * 0.004, c.height * 0.004, 1);
  return s;
}
