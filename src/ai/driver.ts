import * as THREE from 'three';
import { clamp, wrapAngle } from '../core/math';
import type { P3 } from '../world/cityGen';
import type { Vehicle, VehicleInput } from '../vehicles/vehicle';

/**
 * Drives a physics Vehicle along a polyline: pure-pursuit steering, speed planned from the curvature
 * ahead (v = sqrt(mu * g * R)), throttle/brake control and simple unstuck behaviour.
 * Used by the test bot, AI racers and police.
 */
export interface DriverSkill {
  cornerFactor: number; // fraction of the physical grip limit it dares to use (0.6 .. 1.05)
  lookAhead: number; // seconds of look-ahead for steering
  maxSpeed: number; // m/s cap
  reaction: number; // seconds of steering lag
  mistakeRate: number; // chance per second of a small error
  boostUse: number; // 0..1
  aggression: number; // 0..1, willingness to bump/block
}

export const DEFAULT_SKILL: DriverSkill = { cornerFactor: 0.82, lookAhead: 0.55, maxSpeed: 60, reaction: 0.1, mistakeRate: 0, boostUse: 0, aggression: 0 };

const _fwd = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class RouteDriver {
  idx = 0;
  stuckTime = 0;
  reverseTime = 0;
  finished = false;
  speedLimit = Infinity;
  private steerSmoothed = 0;
  private mistake = 0;
  private mistakeT = 0;
  /** target speed computed in the last update (debug) */
  targetSpeed = 0;
  loop = false;
  stuckEvents = 0;
  avoidOffset = 0;
  private progressIdx = -1;
  private noProgressTime = 0;
  /** Called after repeated failed unstuck attempts with a point further along the route. */
  onHardStuck: ((p: P3, next: P3) => void) | null = null;
  /** Optional obstacles to avoid running into (traffic, pedestrians). */
  obstacles: (() => { x: number; z: number; r: number; vx: number; vz: number }[]) | null = null;
  /** How much the driver respects obstacles (racers squeeze past, police ram). 1 = brake fully. */
  caution = 1;

  constructor(
    public points: P3[],
    public skill: DriverSkill = DEFAULT_SKILL,
  ) {}

  setRoute(points: P3[]): void {
    this.points = points;
    this.idx = 0;
    this.finished = false;
  }

  /** Index of the closest route point near the current progress. */
  private advance(x: number, z: number): void {
    const P = this.points;
    let best = this.idx;
    let bd = Infinity;
    const end = this.loop ? this.idx + 40 : Math.min(P.length, this.idx + 40);
    for (let i = this.idx; i < end; i++) {
      const p = P[i % P.length]!;
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    this.idx = this.loop ? best % P.length : best;
    if (!this.loop && this.idx >= P.length - 4) this.finished = true;
  }

  pointAhead(dist: number): P3 {
    const P = this.points;
    let acc = 0;
    let i = this.idx;
    const n = P.length;
    while (acc < dist) {
      const a = P[i % n]!;
      const ni = i + 1;
      if (!this.loop && ni >= n) return P[n - 1]!;
      const b = P[ni % n]!;
      acc += Math.hypot(b.x - a.x, b.z - a.z);
      i = ni;
      if (i - this.idx > n) break;
    }
    return P[i % n]!;
  }

  update(dt: number, v: Vehicle, rnd: () => number = Math.random): VehicleInput {
    const t = v.body.translation();
    const r = v.body.rotation();
    _q.set(r.x, r.y, r.z, r.w);
    _fwd.set(0, 0, 1).applyQuaternion(_q);
    const heading = Math.atan2(_fwd.x, _fwd.z);
    this.advance(t.x, t.z);
    const speed = v.speed;
    const sk = this.skill;
    if (this.finished) return { throttle: 0, brake: 1, steer: 0, handbrake: speed < 2, boost: false };

    // Steering: pure pursuit toward a look-ahead point
    const la = Math.max(5, Math.abs(speed) * sk.lookAhead + 3);
    const target0 = this.pointAhead(la);
    // lateral avoidance offset, applied perpendicular to the route direction at the target
    const tA = this.pointAhead(Math.max(2, la - 3));
    let tdx = target0.x - tA.x;
    let tdz = target0.z - tA.z;
    const tl = Math.hypot(tdx, tdz) || 1;
    tdx /= tl;
    tdz /= tl;
    const target = { x: target0.x - tdz * this.avoidOffset, z: target0.z + tdx * this.avoidOffset };
    const desired = Math.atan2(target.x - t.x, target.z - t.z);
    let err = wrapAngle(desired - heading);
    // Mistakes: occasional small steering offsets
    this.mistakeT -= dt;
    if (this.mistakeT <= 0) {
      this.mistake = rnd() < sk.mistakeRate ? (rnd() - 0.5) * 0.35 : 0;
      this.mistakeT = 1;
    }
    err += this.mistake;
    // Convert heading error to wheel angle (bicycle model): delta = atan(2 L sin(err) / la)
    const wb = v.spec.body.length * 0.6;
    const delta = Math.atan2(2 * wb * Math.sin(err), la);
    // steer input is a fraction of the current max steering angle (speed-sensitive in the vehicle)
    const maxSteer = v.spec.steerMax * (1 - 0.74 * clamp((Math.abs(speed) - 4) / 51, 0, 1));
    let steer = clamp(delta / Math.max(0.05, maxSteer), -1, 1);
    // Counter-steer when sliding
    steer = clamp(steer - v.driftAngle * 0.6, -1, 1);
    const k = clamp(dt / Math.max(0.016, sk.reaction), 0, 1);
    this.steerSmoothed += (steer - this.steerSmoothed) * k;
    // note: vehicle steer sign: +1 = right. err > 0 means target is to the left in our heading convention
    // heading = atan2(x, z); turning toward +x (right when looking along +z? no: +x is left in car frame)
    const steerOut = -this.steerSmoothed;

    // Speed planning from curvature ahead
    const grip = ((v.spec.gripFront + v.spec.gripRear) / 2) * v.weatherGrip;
    const g = 9.81;
    let vTarget = Math.min(sk.maxSpeed, this.speedLimit);
    const brakeDecel = Math.min(grip * g * 0.85, v.spec.brakeForce / v.spec.mass) * 0.9;
    const P = this.points;
    let dist = 0;
    for (let i = this.idx; i < this.idx + 60; i++) {
      if (!this.loop && i + 2 >= P.length) {
        // stop at the end
        vTarget = Math.min(vTarget, Math.sqrt(2 * brakeDecel * Math.max(0, dist - 4)));
        break;
      }
      const a = P[i % P.length]!;
      const b = P[(i + 1) % P.length]!;
      const c = P[(i + 2) % P.length]!;
      const seg = Math.hypot(b.x - a.x, b.z - a.z);
      dist += seg;
      const a1 = Math.atan2(b.x - a.x, b.z - a.z);
      const a2 = Math.atan2(c.x - b.x, c.z - b.z);
      const dAng = Math.abs(wrapAngle(a2 - a1));
      const seg2 = Math.hypot(c.x - b.x, c.z - b.z);
      if (dAng > 1e-3) {
        const R = ((seg + seg2) / 2) / dAng;
        const down = 1 + (v.spec.downforce * 30) / v.spec.mass;
        const vCorner = Math.sqrt(sk.cornerFactor * grip * g * R * down);
        // can we brake from our planned speed to vCorner within dist?
        const vAllowed = Math.sqrt(vCorner * vCorner + 2 * brakeDecel * Math.max(0, dist - seg));
        vTarget = Math.min(vTarget, vAllowed);
      }
      if (dist > 250) break;
    }
    // Obstacles ahead (traffic, pedestrians): steer around slower ones, brake if there is no room
    let wantOffset = 0;
    if (this.obstacles && this.caution > 0) {
      const fx = _fwd.x;
      const fz = _fwd.z;
      const len = Math.hypot(fx, fz) || 1;
      let nearest = Infinity;
      for (const o of this.obstacles()) {
        const dx = o.x - t.x;
        const dz = o.z - t.z;
        const along = (dx * fx + dz * fz) / len;
        if (along < 0 || along > 45) continue;
        const latS = (-dx * fz + dz * fx) / len; // + = right
        const ov = (o.vx * fx + o.vz * fz) / len;
        const width = 1.5 + o.r * 0.3;
        if (Math.abs(latS - this.avoidOffset) > width + 1.2) continue;
        // slower obstacle in our way: try to pass on the side away from it
        if (ov < Math.max(speed, 5) - 2 && along < 35 && along < nearest) {
          nearest = along;
          wantOffset = latS > 0 ? latS - (width + 1.6) : latS + (width + 1.6);
        }
        const conflict = Math.abs(latS - (wantOffset || this.avoidOffset)) < width;
        if (!conflict) continue;
        const gap = Math.max(0, along - v.spec.body.length / 2 - o.r - 2);
        const vSafe = Math.max(0, ov) + Math.sqrt(2 * brakeDecel * 0.7 * gap);
        vTarget = Math.min(vTarget, vSafe / this.caution);
      }
    }
    wantOffset = clamp(wantOffset, -4, 4);
    this.avoidOffset += (wantOffset - this.avoidOffset) * clamp(dt * (wantOffset === 0 ? 0.8 : 2.5), 0, 1);
    this.targetSpeed = vTarget;

    let throttle = 0;
    let brake = 0;
    const dv = vTarget - speed;
    if (dv > 0) throttle = clamp(dv * 0.5 + 0.3, 0, 1);
    else brake = clamp(-dv * 0.25, 0, 1);
    if (Math.abs(err) > 1.2 && speed > 8) {
      throttle = 0;
      brake = Math.max(brake, 0.5);
    }

    // Unstuck: if we are barely moving while trying to go, reverse for a moment
    if (this.reverseTime > 0) {
      this.reverseTime -= dt;
      return { throttle: 0, brake: 1, steer: -steerOut, handbrake: false, boost: false };
    }
    if (throttle > 0.3 && Math.abs(speed) < 1.0) this.stuckTime += dt;
    else this.stuckTime = Math.max(0, this.stuckTime - dt * 2);
    if (this.stuckTime > 2.5) {
      this.stuckTime = 0;
      this.reverseTime = 1.8;
      this.stuckEvents++;
      if (this.stuckEvents >= 3 && this.onHardStuck) {
        this.stuckEvents = 0;
        this.onHardStuck(this.pointAhead(25), this.pointAhead(30));
      }
    }
    if (Math.abs(speed) > 6) this.stuckEvents = 0;
    // No route progress for a long time (wedged, oscillating against a wall): hard recovery
    if (this.idx !== this.progressIdx) {
      this.progressIdx = this.idx;
      this.noProgressTime = 0;
    } else {
      // counts even while braking for an obstacle, so two cars blocking each other cannot wait forever
      this.noProgressTime += dt;
      if (this.noProgressTime > 9 && this.onHardStuck) {
        this.noProgressTime = 0;
        this.onHardStuck(this.pointAhead(20), this.pointAhead(25));
      }
    }
    const boost = sk.boostUse > 0 && Math.abs(err) < 0.1 && dv > 8 && rnd() < sk.boostUse;
    return { throttle, brake, steer: steerOut, handbrake: false, boost };
  }
}
