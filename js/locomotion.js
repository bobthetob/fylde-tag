// Arm-swing locomotion: your hands collide with the world, and pushing against a
// surface moves your body the other way. Let go mid-swing to launch.
import * as THREE from 'three';

const HAND_R = 0.075;      // hand collision radius (m)
const HEAD_R = 0.22;       // head/body collision radius (m)
const GRAVITY = 9.8;
const MAX_SPEED = 8.5;     // launch speed cap (m/s)
const JUMP_BOOST = 1.12;   // multiplier on release
const MAX_ARM = 1.25;      // hand further than this from the head lets go
const SLIP_DIST = 0.45;    // stuck hand dragged further than this slips free
const HISTORY = 6;         // frames used to estimate velocity

export class HandLocomotion {
  constructor(world, rig) {
    this.world = world;
    this.rig = rig;                     // THREE.Group holding camera + controllers
    this.velocity = new THREE.Vector3();
    this.hands = [0, 1].map(() => ({
      actual: new THREE.Vector3(),      // where the hand really is (stops at surfaces)
      desired: new THREE.Vector3(),     // where the controller is
      touching: false,
      wasTouching: false,
      justTouched: false,
      normal: new THREE.Vector3(),
      init: false,
    }));
    this.history = [];
    this.anyTouching = false;
    this.headOnGround = false;
    this._v = new THREE.Vector3();
    this._p = new THREE.Vector3();
    this._n = new THREE.Vector3();
    this._off = new THREE.Vector3();
  }

  reset() {
    this.velocity.set(0, 0, 0);
    this.history.length = 0;
    for (const h of this.hands) { h.init = false; h.touching = h.wasTouching = false; }
  }

  /**
   * dt: seconds. headLocal / handLocal[i]: positions in rig space (from the XR camera & grips),
   * handLocal[i] may be null when that controller isn't tracked.
   */
  update(dt, headLocal, handLocal) {
    dt = Math.min(dt, 1 / 30);
    const rig = this.rig;

    // 1) free flight when no hand is planted
    if (!this.anyTouching) {
      this.velocity.y -= GRAVITY * dt;
      this.velocity.multiplyScalar(1 - 0.05 * dt);  // tiny air drag
      this._moveRigSwept(this._v.copy(this.velocity).multiplyScalar(dt), headLocal);
    }

    // 2) hands
    rig.updateMatrixWorld();
    const head = this._p.copy(headLocal).applyMatrix4(rig.matrixWorld);
    const headWorld = head.clone();
    this._off.set(0, 0, 0);
    let touchCount = 0;
    for (let i = 0; i < 2; i++) {
      const h = this.hands[i];
      h.wasTouching = h.touching;
      h.justTouched = false;
      if (!handLocal[i]) { h.touching = false; continue; }
      h.desired.copy(handLocal[i]).applyMatrix4(rig.matrixWorld);
      if (!h.init) { h.actual.copy(h.desired); h.init = true; this.world.collideSphere(h.actual, HAND_R); }

      const tooFar = h.desired.distanceTo(headWorld) > MAX_ARM;
      const probe = this._v.copy(h.desired);
      const penetrating = this.world.collideSphere(probe, HAND_R, null, true);

      if (h.wasTouching && penetrating && !tooFar && h.actual.distanceTo(h.desired) < SLIP_DIST) {
        // planted hand stays where it is (friction)
        h.touching = true;
      } else {
        // sweep from the last real position to the controller so fast swings can't pass through things
        const hit = this._sweepHand(h.actual, h.desired, h);
        h.touching = hit && !tooFar;
        if (h.touching && !h.wasTouching) h.justTouched = true;
      }
      if (h.touching) {
        this._off.add(this._v.copy(h.actual).sub(h.desired));
        touchCount++;
      }
    }

    // 3) move the body by however much the planted hands were pushed
    if (touchCount > 0) {
      this._off.divideScalar(touchCount);
      this._moveRigSwept(this._off, headLocal);
    }
    // keep un-planted hands glued to the controllers after the body moved
    rig.updateMatrixWorld();
    for (let i = 0; i < 2; i++) {
      const h = this.hands[i];
      if (!h.touching && handLocal[i]) {
        h.actual.copy(handLocal[i]).applyMatrix4(rig.matrixWorld);
        this.world.collideSphere(h.actual, HAND_R);
      }
    }

    // 4) velocity from recent body motion (used when you let go)
    this.time = (this.time || 0) + dt;
    this.history.push({ t: this.time, p: rig.position.clone() });
    if (this.history.length > HISTORY) this.history.shift();
    const wasAny = this.anyTouching;
    this.anyTouching = touchCount > 0;
    if (this.anyTouching) {
      const a = this.history[0], b = this.history[this.history.length - 1];
      const span = b.t - a.t;
      if (span > 0.001) this.velocity.copy(b.p).sub(a.p).divideScalar(span);
    } else if (wasAny) {
      this.velocity.multiplyScalar(JUMP_BOOST);
      if (this.velocity.length() > MAX_SPEED) this.velocity.setLength(MAX_SPEED);
    }
  }

  _sweepHand(from, to, h) {
    const dist = from.distanceTo(to);
    const steps = Math.max(1, Math.ceil(dist / (HAND_R * 0.6)));
    const p = this._p.copy(from);
    const step = this._n.copy(to).sub(from).divideScalar(steps);
    for (let s = 1; s <= steps; s++) {
      p.copy(from).addScaledVector(step, s);
      if (this.world.collideSphere(p, HAND_R, null, true)) {
        // back off to the last free spot, then resolve so the hand rests on the surface
        p.sub(step);
        const q = p.clone().addScaledVector(step, 1);
        this.world.collideSphere(q, HAND_R, h.normal);
        // stay on the near side of the surface: use the resolved point
        h.actual.copy(q);
        return true;
      }
    }
    h.actual.copy(to);
    return false;
  }

  // Move the rig by `delta`, colliding the head, in small steps so you can't tunnel through walls.
  _moveRigSwept(delta, headLocal) {
    const len = delta.length();
    if (len < 1e-6) return;
    const steps = Math.max(1, Math.ceil(len / 0.12));
    const step = delta.clone().divideScalar(steps);
    const rig = this.rig;
    this.headOnGround = false;
    for (let s = 0; s < steps; s++) {
      rig.position.add(step);
      rig.updateMatrixWorld();
      const head = this._p.copy(headLocal).applyMatrix4(rig.matrixWorld);
      const before = head.clone();
      if (this.world.collideSphere(head, HEAD_R, this._n)) {
        rig.position.add(head.sub(before));
        // cancel velocity into the surface, add a bit of friction
        const into = this.velocity.dot(this._n);
        if (into < 0) this.velocity.addScaledVector(this._n, -into);
        if (this._n.y > 0.5) { this.headOnGround = true; this.velocity.x *= 0.9; this.velocity.z *= 0.9; }
      }
    }
  }
}
