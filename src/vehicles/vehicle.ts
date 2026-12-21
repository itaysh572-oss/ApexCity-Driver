import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { clamp, damp, lerp, moveTowards, smoothstep } from '../core/math';
import { BALANCE } from '../data/balance';
import { torqueAt, type CarSpec } from './upgrades';

/**
 * Raycast vehicle on a Rapier rigid body.
 *
 * Model summary (realistic mode):
 * - 4 suspension rays, spring + damper + bump stop + anti-roll bars. Weight transfer emerges from the
 *   rigid body pitching/rolling on the springs.
 * - Each wheel has its own angular velocity. Longitudinal force comes from slip ratio, lateral force
 *   from slip angle, both through a simplified Pacejka "magic formula" with load sensitivity, combined
 *   through a friction circle (so wheelspin or locked brakes cost cornering grip).
 * - Engine torque curve, clutch slip at launch, gearbox (auto or manual), engine braking, rev limiter,
 *   differential with adjustable lock (LSD), drag and downforce.
 * - Optional assists: ABS, traction control, stability control, steering assist (counter-steer).
 */
export interface VehicleInput {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  boost: boolean;
}

export interface Assists {
  abs: boolean;
  tc: boolean;
  stability: boolean;
  /** 0..1 automatic counter-steer and drift help */
  steerAssist: number;
  autoGear: boolean;
}

export type AssistPreset = 'simulation' | 'realistic' | 'sport' | 'arcade';
export const ASSIST_PRESETS: Record<AssistPreset, Assists> = {
  simulation: { abs: false, tc: false, stability: false, steerAssist: 0.0, autoGear: true },
  realistic: { abs: true, tc: true, stability: false, steerAssist: 0.0, autoGear: true },
  sport: { abs: true, tc: true, stability: false, steerAssist: 0.25, autoGear: true },
  arcade: { abs: true, tc: true, stability: true, steerAssist: 0.6, autoGear: true },
};

interface Wheel {
  local: THREE.Vector3; // mount point (top of suspension travel) in chassis space
  radius: number;
  front: boolean;
  left: boolean;
  driven: boolean;
  driveShare: number;
  compression: number;
  prevCompression: number;
  contact: boolean;
  hitPoint: THREE.Vector3;
  hitNormal: THREE.Vector3;
  load: number;
  omega: number; // rad/s
  spin: number; // visual rotation angle
  slipRatio: number;
  slipAngle: number;
  skid: number; // 0..1 how much the tire is sliding (for smoke/marks/sound)
  surfaceGrip: number;
  steer: number;
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _com = new THREE.Vector3();
const _wfwd = new THREE.Vector3();
const _wright = new THREE.Vector3();
const _mount = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _ang = new THREE.Vector3();

// Combined-slip tire model. Slip is normalised by the peak slip ratio / peak slip angle, so a locked or
// spinning wheel (huge slip ratio) has almost no lateral grip left, exactly like a real tire.
// f(s) = sin(C * atan(B * s)) with B chosen so the peak is at s = 1.
const KAPPA_PEAK = 0.12;
const ALPHA_PEAK = 0.14; // ~8 degrees
const TIRE_C = 1.45; // large-slip grip falls to ~76% of peak
const TIRE_B = Math.tan(Math.PI / (2 * TIRE_C));
const tireCurve = (s: number) => Math.sin(TIRE_C * Math.atan(TIRE_B * s));

export class Vehicle {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  spec: CarSpec;
  assists: Assists = { ...ASSIST_PRESETS.realistic };
  wheels: Wheel[] = [];
  gear = 1; // -1 reverse, 0 neutral, 1..n
  rpm = 800;
  steerAngle = 0;
  boost = 0;
  boostCapacity = BALANCE.boost.capacity;
  boosting = false;
  shiftTimer = 0;
  revLimiterTimer = 0;
  reverseHoldTimer = 0;
  driftAngle = 0; // chassis slip angle (rad), signed
  drifting = false;
  grounded = false;
  /** Air drag multiplier: below 1 in another car's slipstream. */
  draftFactor = 1;
  wheelsOnGround = 0;
  speed = 0; // forward speed m/s (signed)
  /** extra lateral grip multiplier for weather (rain < 1) */
  weatherGrip = 1;
  /** per-wheel grip multiplier (FL, FR, RL, RR); spike strips drop it */
  tireGrip = [1, 1, 1, 1];
  brakeLight = 0;
  throttleOut = 0;
  /** last frame's control state for audio/fx */
  lastInput: VehicleInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false };
  damage = 0;
  justShifted = 0; // >0 right after an upshift (for exhaust pops)
  lastShiftDir = 0;
  private world: RAPIER.World;
  private wheelInertia: number;
  private tmpRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  readonly chassisHalf: THREE.Vector3;
  readonly comLocal: THREE.Vector3;

  // Interpolation state
  prevPos = new THREE.Vector3();
  prevQuat = new THREE.Quaternion();
  currPos = new THREE.Vector3();
  currQuat = new THREE.Quaternion();

  constructor(world: RAPIER.World, spec: CarSpec, position: THREE.Vector3, yaw = 0) {
    this.world = world;
    this.spec = spec;
    const B = spec.body;
    const r = B.wheelRadius;
    const travel = spec.suspTravel;
    const wheelbase = B.length * (B.style === 'bus' ? 0.62 : B.style === 'limo' ? 0.68 : 0.6);
    const track = B.width * 0.86;
    const bodyBottom = -r + 0.14 + spec.rideHeightOffset;
    const bodyTop = B.height - r;
    this.chassisHalf = new THREE.Vector3(B.width / 2, (bodyTop - bodyBottom) / 2, B.length / 2);
    const chassisCenterY = (bodyTop + bodyBottom) / 2;
    this.comLocal = new THREE.Vector3(0, spec.comHeight - 0.1, B.style === 'bus' ? 0 : -0.04 * B.length);

    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw))
      .setCcdEnabled(true)
      .setLinearDamping(0)
      .setAngularDamping(0.05);
    const m = spec.mass;
    const L = B.length;
    const W = B.width;
    const H = B.height;
    desc.setAdditionalMassProperties(
      m,
      this.comLocal,
      { x: (m / 12) * (H * H + L * L), y: (m / 12) * (W * W + L * L) * 1.1, z: (m / 12) * (W * W + H * H) * 1.2 },
      { x: 0, y: 0, z: 0, w: 1 },
    );
    this.body = world.createRigidBody(desc);
    const cdesc = RAPIER.ColliderDesc.cuboid(this.chassisHalf.x * 0.96, this.chassisHalf.y, this.chassisHalf.z * 0.98)
      .setTranslation(0, chassisCenterY, 0)
      .setDensity(0)
      .setFriction(0.25)
      .setRestitution(0.05)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(spec.mass * 4);
    this.collider = world.createCollider(cdesc, this.body);

    const three = B.style === 'threewheeler';
    const mounts: [number, number, boolean, boolean][] = three
      ? [
          [0, wheelbase / 2, true, true],
          [track / 2, -wheelbase / 2, false, true],
          [-track / 2, -wheelbase / 2, false, false],
        ]
      : [
          [track / 2, wheelbase / 2, true, true],
          [-track / 2, wheelbase / 2, true, false],
          [track / 2, -wheelbase / 2, false, true],
          [-track / 2, -wheelbase / 2, false, false],
        ];
    const drivenFront = spec.drive !== 'RWD';
    const drivenRear = spec.drive !== 'FWD';
    for (const [x, z, front, left] of mounts) {
      const driven = front ? drivenFront : drivenRear;
      let share = 0;
      if (driven) {
        const axleShare = spec.drive === 'AWD' ? (front ? 0.4 : 0.6) : 1;
        const nOnAxle = mounts.filter((mm) => mm[2] === front).length;
        share = axleShare / nOnAxle;
      }
      this.wheels.push({
        local: new THREE.Vector3(x, travel * 0.5, z),
        radius: r,
        front,
        left,
        driven,
        driveShare: share,
        compression: travel * 0.5,
        prevCompression: travel * 0.5,
        contact: false,
        hitPoint: new THREE.Vector3(),
        hitNormal: new THREE.Vector3(0, 1, 0),
        load: 0,
        omega: 0,
        spin: 0,
        slipRatio: 0,
        slipAngle: 0,
        skid: 0,
        surfaceGrip: 1,
        steer: 0,
      });
    }
    this.wheelInertia = 0.9 + r * r * 8;
    this.boostCapacity = BALANCE.boost.capacity * spec.boostCapacityMult;
    this.boost = this.boostCapacity * 0.5;
    this.snapshot();
    this.prevPos.copy(this.currPos);
    this.prevQuat.copy(this.currQuat);
  }

  get kmh(): number {
    return Math.abs(this.speed) * 3.6;
  }

  get numGears(): number {
    return this.spec.gears.length;
  }

  gearRatio(g = this.gear): number {
    if (g === 0) return 0;
    if (g < 0) return -this.spec.gears[0]! * 1.1 * this.spec.finalDrive;
    return this.spec.gears[Math.min(g, this.spec.gears.length) - 1]! * this.spec.finalDrive;
  }

  snapshot(): void {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.currPos.set(t.x, t.y, t.z);
    this.currQuat.set(r.x, r.y, r.z, r.w);
  }

  /** Teleport and zero velocities. */
  reset(pos: THREE.Vector3, yaw: number): void {
    this.body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setRotation(q, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) w.omega = 0;
    this.gear = 1;
    this.snapshot();
    this.prevPos.copy(this.currPos);
    this.prevQuat.copy(this.currQuat);
  }

  shiftUp(): void {
    if (this.gear < this.numGears && this.shiftTimer <= 0) {
      this.gear = this.gear === -1 ? 1 : this.gear + 1;
      this.shiftTimer = 0.18;
      this.justShifted = 0.25;
      this.lastShiftDir = 1;
    }
  }
  shiftDown(): void {
    if (this.gear > -1 && this.shiftTimer <= 0) {
      this.gear = this.gear === 1 ? -1 : this.gear - 1;
      this.shiftTimer = 0.15;
      this.lastShiftDir = -1;
    }
  }

  /** Fixed-step physics update. Call before world.step(). */
  step(dt: number, input: VehicleInput): void {
    this.lastInput = input;
    const spec = this.spec;
    const body = this.body;
    const tr = body.translation();
    const rot = body.rotation();
    _q.set(rot.x, rot.y, rot.z, rot.w);
    _up.set(0, 1, 0).applyQuaternion(_q);
    _fwd.set(0, 0, 1).applyQuaternion(_q);
    _right.crossVectors(_fwd, _up).normalize();
    const lv = body.linvel();
    const av = body.angvel();
    _vel.set(lv.x, lv.y, lv.z);
    _ang.set(av.x, av.y, av.z);
    const com = body.worldCom();
    _com.set(com.x, com.y, com.z);

    const vLongChassis = _vel.dot(_fwd);
    const vLatChassis = _vel.dot(_right);
    this.speed = vLongChassis;
    const speedAbs = _vel.length();
    this.driftAngle = speedAbs > 3 ? Math.atan2(vLatChassis, Math.abs(vLongChassis)) : 0;
    this.drifting = speedAbs > 8 && Math.abs(this.driftAngle) > 0.22 && this.wheelsOnGround >= 2;

    // ---------- Driver intent: forward / reverse handling for automatic gearbox ----------
    let throttle = clamp(input.throttle, 0, 1);
    let brake = clamp(input.brake, 0, 1);
    if (this.assists.autoGear) {
      if (this.gear === -1) {
        // In reverse, the "brake" key drives backwards and "throttle" brakes.
        const t = throttle;
        throttle = brake;
        brake = t;
        if (input.throttle > 0.1 && vLongChassis > -0.8) {
          this.gear = 1;
          throttle = input.throttle;
          brake = 0;
        }
      } else if (brake > 0.1 && throttle < 0.1 && vLongChassis < 0.8) {
        this.reverseHoldTimer += dt;
        if (this.reverseHoldTimer > 0.2) {
          this.gear = -1;
          throttle = brake;
          brake = 0;
        }
      } else {
        this.reverseHoldTimer = 0;
      }
    }

    // ---------- Steering ----------
    const speedFactor = smoothstep(4, 55, Math.abs(vLongChassis));
    const maxSteer = spec.steerMax * lerp(1, 0.26, speedFactor);
    let target = input.steer * maxSteer;
    if (this.assists.steerAssist > 0 && speedAbs > 6) {
      // Counter-steer toward the direction of travel when the rear steps out.
      target += clamp(this.driftAngle, -0.6, 0.6) * this.assists.steerAssist * 0.8;
    }
    target = clamp(target, -spec.steerMax, spec.steerMax);
    const steerRate = (Math.abs(target) < Math.abs(this.steerAngle) ? 5.5 : 3.2) * spec.steerMax;
    this.steerAngle = moveTowards(this.steerAngle, target, steerRate * dt);

    // ---------- Gearbox ----------
    if (this.shiftTimer > 0) this.shiftTimer -= dt;
    if (this.justShifted > 0) this.justShifted -= dt;
    const drivenWheels = this.wheels.filter((w) => w.driven);
    const drivenOmega = drivenWheels.reduce((s, w) => s + w.omega, 0) / Math.max(1, drivenWheels.length);
    const ratio = this.gearRatio();
    const ev = spec.sound === 'ev';
    if (this.assists.autoGear && this.gear >= 1 && this.shiftTimer <= 0 && !ev) {
      const rpmNow = Math.abs(drivenOmega * ratio) * (60 / (2 * Math.PI));
      const upAt = spec.redline * (throttle > 0.6 ? 0.94 : 0.75);
      if (rpmNow > upAt && this.gear < this.numGears && this.wheelsOnGround >= 2) this.shiftUp();
      else if (this.gear > 1) {
        const lower = this.gearRatio(this.gear - 1);
        const rpmLower = Math.abs(drivenOmega * lower) * (60 / (2 * Math.PI));
        const downAt = throttle > 0.6 ? 0.78 : 0.55;
        if (rpmLower < spec.redline * downAt && rpmNow < spec.redline * 0.5) this.shiftDown();
      }
    }

    // ---------- Engine ----------
    const clutchEngaged = this.shiftTimer <= 0 && this.gear !== 0;
    const wheelRpm = Math.abs(drivenOmega * ratio) * (60 / (2 * Math.PI));
    const launchRpm = ev ? 0 : Math.min(spec.torquePeakRpm * 0.75, spec.redline * 0.45);
    let engineRpm = Math.max(spec.idleRpm, wheelRpm);
    if (!clutchEngaged) {
      engineRpm = lerp(this.rpm, spec.idleRpm + throttle * (spec.redline - spec.idleRpm) * 0.7, damp(6, dt));
    } else if (wheelRpm < launchRpm) {
      // Clutch slipping: engine held near launch rpm by the throttle.
      engineRpm = Math.max(wheelRpm, spec.idleRpm + throttle * (launchRpm - spec.idleRpm));
    }
    if (engineRpm >= spec.redline) this.revLimiterTimer = 0.08;
    if (this.revLimiterTimer > 0) this.revLimiterTimer -= dt;
    const limiter = this.revLimiterTimer > 0;
    this.rpm = clamp(lerp(this.rpm, engineRpm, damp(20, dt)), ev ? 0 : spec.idleRpm * 0.9, spec.redline * 1.02);

    let tcCut = 1;
    if (this.assists.tc) {
      let maxSlip = 0;
      for (const w of drivenWheels) if (w.contact) maxSlip = Math.max(maxSlip, w.slipRatio * Math.sign(ratio || 1));
      tcCut = clamp(1 - (maxSlip - 0.1) * 6, 0.15, 1);
    }
    const effThrottle = limiter ? 0 : throttle * tcCut;
    this.throttleOut = effThrottle;
    let engineTorque = torqueAt(spec, engineRpm) * effThrottle;
    if (effThrottle < 0.05 && !ev) engineTorque -= spec.peakTorque * 0.14 * (engineRpm / spec.redline); // engine braking
    if (ev && effThrottle < 0.05) engineTorque -= spec.peakTorque * 0.08 * clamp(wheelRpm / 3000, 0, 1); // regen
    const axleTorque = clutchEngaged ? engineTorque * ratio * 0.86 : 0;
    const engineInertiaOnWheels = clutchEngaged ? (0.18 * ratio * ratio) / Math.max(1, drivenWheels.length) : 0;

    // Boost
    const boostCfg = BALANCE.boost;
    this.boosting = input.boost && this.boost > 0 && this.gear >= 1;
    if (this.boosting) this.boost = Math.max(0, this.boost - boostCfg.drainPerSec * dt);
    if (this.drifting) this.boost = Math.min(this.boostCapacity, this.boost + boostCfg.driftGainPerSec * dt);

    // ---------- Wheels: suspension raycasts ----------
    const travel = spec.suspTravel;
    const k = spec.suspStiffness;
    const c = spec.suspDamping;
    const staticLoad = (spec.mass * 9.81) / this.wheels.length;
    const preload = staticLoad / k - travel * 0.5;
    this.wheelsOnGround = 0;
    for (const w of this.wheels) {
      _mount.copy(w.local).applyQuaternion(_q).add(_v.set(tr.x, tr.y, tr.z));
      this.tmpRay.origin = { x: _mount.x, y: _mount.y, z: _mount.z };
      this.tmpRay.dir = { x: -_up.x, y: -_up.y, z: -_up.z };
      const maxLen = travel + w.radius;
      const hit = this.world.castRayAndGetNormal(
        this.tmpRay,
        maxLen,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        body,
      );
      w.prevCompression = w.compression;
      if (hit && hit.timeOfImpact <= maxLen) {
        w.contact = true;
        this.wheelsOnGround++;
        w.compression = clamp(maxLen - hit.timeOfImpact, 0, travel);
        w.hitPoint.set(
          _mount.x - _up.x * hit.timeOfImpact,
          _mount.y - _up.y * hit.timeOfImpact,
          _mount.z - _up.z * hit.timeOfImpact,
        );
        w.hitNormal.set(hit.normal.x, hit.normal.y, hit.normal.z);
        const surf = hit.collider.parent()?.userData as { grip?: number } | undefined;
        w.surfaceGrip = (hit.collider as any).userGrip ?? surf?.grip ?? 1;
        // Bottomed out beyond the travel: extra stiff bump stop
        const over = Math.max(0, maxLen - hit.timeOfImpact - travel);
        const compVel = (w.compression - w.prevCompression) / dt;
        let f = k * (w.compression + preload) + c * compVel + over * k * 8;
        if (w.compression > travel * 0.92) f += (w.compression - travel * 0.92) * k * 6;
        w.load = Math.max(0, f);
      } else {
        w.contact = false;
        w.compression = 0;
        w.load = 0;
      }
    }
    this.grounded = this.wheelsOnGround > 0;

    // Anti-roll bars
    const arb = k * 0.55;
    for (const front of [true, false]) {
      const L = this.wheels.find((w) => w.front === front && w.left);
      const R = this.wheels.find((w) => w.front === front && !w.left);
      if (L && R && L.contact && R.contact) {
        const d = (L.compression - R.compression) * arb;
        L.load = Math.max(0, L.load + d);
        R.load = Math.max(0, R.load - d);
      }
    }

    // ---------- Tire forces ----------
    const SUB = 4;
    const sdt = dt / SUB;
    const handbrake = input.handbrake;
    this.brakeLight = Math.max(brake, handbrake ? 0.6 : 0);
    // Differential coupling between the two driven wheels of the same axle
    for (const w of this.wheels) {
      w.steer = w.front ? this.steerAngle : 0;
      if (!w.contact) {
        // Free wheel: driven wheels spin up with the engine, others coast down
        const t = w.driven ? axleTorque * w.driveShare : 0;
        const I = this.wheelInertia + (w.driven ? engineInertiaOnWheels : 0);
        w.omega += (t / I) * dt;
        if (brake > 0 || (handbrake && !w.front)) w.omega = moveTowards(w.omega, 0, 60 * dt);
        w.omega *= 0.995;
        w.slipRatio = 0;
        w.slipAngle = 0;
        w.skid = 0;
        continue;
      }
      const n = w.hitNormal;
      // Wheel heading
      const cs = Math.cos(w.steer);
      const sn = Math.sin(w.steer);
      _wfwd.copy(_fwd).multiplyScalar(cs).addScaledVector(_right, sn);
      _wfwd.addScaledVector(n, -_wfwd.dot(n)).normalize();
      _wright.crossVectors(_wfwd, n).normalize();
      // Contact point velocity
      _v.copy(w.hitPoint).sub(_com);
      _v2.crossVectors(_ang, _v).add(_vel);
      const vLong = _v2.dot(_wfwd);
      const vLat = _v2.dot(_wright);
      const Fz = w.load;
      const nominal = staticLoad;
      const loadSens = clamp(1 - 0.1 * (Fz / nominal - 1), 0.75, 1.1);
      const baseMu = (w.front ? spec.gripFront : spec.gripRear) * w.surfaceGrip * this.weatherGrip * loadSens * (w.left ? this.tireGrip[w.front ? 0 : 2]! : this.tireGrip[w.front ? 1 : 3]!);
      const muMax = baseMu * Fz;
      // Slip angle (lateral) and low-speed handling
      const alphaPeak = ALPHA_PEAK * (spec.driftTires && !w.front ? 1.25 : 1);
      const alpha = Math.atan2(vLat, Math.max(Math.abs(vLong), 0.5));
      w.slipAngle = alpha;
      // Low speed: kill lateral velocity directly (prevents jitter when nearly stopped)
      const FyLow = clamp((-vLat * (spec.mass / this.wheels.length)) / dt, -muMax, muMax);
      const blend = smoothstep(1.0, 4.0, Math.abs(vLong) + Math.abs(vLat));

      // Longitudinal, sub-stepped wheel spin integration
      const I = this.wheelInertia + (w.driven ? engineInertiaOnWheels : 0);
      const driveT = w.driven ? axleTorque * w.driveShare : 0;
      let brakeT = brake * spec.brakeForce * w.radius * (w.front ? spec.brakeBias : 1 - spec.brakeBias) / (this.wheels.length / 2);
      if (handbrake && !w.front) brakeT += spec.brakeForce * w.radius * 0.9;
      if (this.assists.abs && brake > 0 && !handbrake && w.slipRatio < -KAPPA_PEAK * 1.2 && Math.abs(vLong) > 2) brakeT *= 0.35;
      // Parking hold
      const hold = Math.abs(vLong) < 0.6 && effThrottle < 0.05 && (brake > 0 || handbrake);
      let FxAcc = 0;
      let FyAcc = 0;
      const an = alpha / alphaPeak;
      for (let s = 0; s < SUB; s++) {
        const denom = Math.max(Math.abs(vLong), 0.8);
        const kappa = (w.omega * w.radius - vLong) / denom;
        const kn = kappa / KAPPA_PEAK;
        const sN = Math.hypot(kn, an);
        const F = sN > 1e-6 ? baseMu * Fz * tireCurve(sN) : 0;
        let Fx = sN > 1e-6 ? (F * kn) / sN : 0;
        const FyHigh = sN > 1e-6 ? (-F * an) / sN : 0;
        // Stability clamp: never push past zero slip within one sub-step
        const maxF = (Math.abs(w.omega * w.radius - vLong) * I) / (w.radius * w.radius * sdt) + 200;
        Fx = clamp(Fx, -maxF, maxF);
        FxAcc += Fx;
        FyAcc += lerp(FyLow, FyHigh, blend);
        // Rolling resistance
        const roll = 0.012 * Fz * w.radius * Math.sign(w.omega);
        const free = w.omega + ((driveT - Fx * w.radius - roll) / I) * sdt;
        const bd = (brakeT / I) * sdt;
        w.omega = Math.abs(free) <= bd ? 0 : free - Math.sign(free) * bd;
        if (hold) w.omega = 0;
        w.slipRatio = kappa;
      }
      let Fx = FxAcc / SUB;
      const Fy = FyAcc / SUB;
      if (hold) {
        // Static friction: cancel residual motion so the car does not creep
        Fx = clamp((-vLong * (spec.mass / this.wheels.length)) / dt, -muMax, muMax);
      }
      w.skid = clamp(Math.max(Math.abs(w.slipRatio) - 0.15, 0) * 2 + Math.max(Math.abs(alpha) - 0.16, 0) * 3, 0, 1);
      if (Math.abs(vLong) + Math.abs(vLat) < 2) w.skid *= 0.3;
      if (!isFinite(Fx) || !isFinite(Fy)) continue;
      // Apply at the contact point, lifted partway toward the COM height to tame roll-overs
      _v.copy(w.hitPoint).addScaledVector(_up, (this.comLocal.y + w.radius) * 0.45);
      const ix = (_wfwd.x * Fx + _wright.x * Fy) * dt;
      const iy = (_wfwd.y * Fx + _wright.y * Fy) * dt;
      const iz = (_wfwd.z * Fx + _wright.z * Fy) * dt;
      body.applyImpulseAtPoint({ x: ix, y: iy, z: iz }, { x: _v.x, y: _v.y, z: _v.z }, true);
      // Suspension along chassis up at the mount point
      _mount.copy(w.local).applyQuaternion(_q).add(_v2.set(tr.x, tr.y, tr.z));
      const sJ = w.load * dt;
      body.applyImpulseAtPoint({ x: _up.x * sJ, y: _up.y * sJ, z: _up.z * sJ }, { x: _mount.x, y: _mount.y, z: _mount.z }, true);
    }

    // Limited-slip differential: pull driven wheel speeds on each axle together
    for (const front of [true, false]) {
      const pair = this.wheels.filter((w) => w.driven && w.front === front);
      if (pair.length === 2) {
        const avg = (pair[0]!.omega + pair[1]!.omega) / 2;
        const lock = spec.lsd;
        for (const w of pair) w.omega = lerp(w.omega, avg, lock * 0.5);
      }
    }

    // ---------- Aero ----------
    const v2 = speedAbs * speedAbs;
    if (speedAbs > 0.1) {
      const dragF = spec.drag * this.draftFactor * v2 * dt;
      body.applyImpulse({ x: (-_vel.x / speedAbs) * dragF, y: (-_vel.y / speedAbs) * dragF, z: (-_vel.z / speedAbs) * dragF }, true);
    }
    if (this.wheelsOnGround > 0) {
      const df = spec.downforce * vLongChassis * vLongChassis * dt;
      body.applyImpulse({ x: -_up.x * df, y: -_up.y * df, z: -_up.z * df }, true);
    }
    if (this.boosting) {
      const f = boostCfg.force * spec.mass * 9.81 * dt;
      body.applyImpulse({ x: _fwd.x * f, y: _fwd.y * f, z: _fwd.z * f }, true);
    }

    // ---------- Assists and air control ----------
    if (this.assists.stability && this.wheelsOnGround >= 3 && speedAbs > 5) {
      // Yaw damping proportional to excess slip angle
      const yawRate = _ang.dot(_up);
      const excess = Math.max(0, Math.abs(this.driftAngle) - 0.12);
      const t = -yawRate * spec.mass * 0.9 * excess * dt * 4;
      body.applyTorqueImpulse({ x: _up.x * t, y: _up.y * t, z: _up.z * t }, true);
    }
    if (this.wheelsOnGround === 0) {
      const I = spec.mass;
      const yaw = input.steer * 0.9 * I * dt;
      const pitch = (input.throttle - input.brake) * 0.6 * I * dt;
      body.applyTorqueImpulse(
        { x: _up.x * -yaw + _right.x * pitch, y: _up.y * -yaw + _right.y * pitch, z: _up.z * -yaw + _right.z * pitch },
        true,
      );
    }
  }

  /** After world.step(): update interpolation targets and wheel spin. */
  postStep(dt: number): void {
    this.prevPos.copy(this.currPos);
    this.prevQuat.copy(this.currQuat);
    this.snapshot();
    for (const w of this.wheels) w.spin += w.omega * dt;
  }

  /** Interpolated transform for rendering. */
  interpolated(alpha: number, pos: THREE.Vector3, quat: THREE.Quaternion): void {
    pos.lerpVectors(this.prevPos, this.currPos, alpha);
    quat.slerpQuaternions(this.prevQuat, this.currQuat, alpha);
  }

  /** Wheel hub offset below its mount (chassis space) for visuals. */
  wheelDrop(w: Wheel): number {
    return w.contact ? this.spec.suspTravel - w.compression : this.spec.suspTravel;
  }

  isUpsideDown(): boolean {
    const r = this.body.rotation();
    _q.set(r.x, r.y, r.z, r.w);
    return _up.set(0, 1, 0).applyQuaternion(_q).y < 0.2;
  }

  /** NaN guard for tests: true if any physics value is invalid. */
  hasNaN(): boolean {
    const t = this.body.translation();
    const v = this.body.linvel();
    return ![t.x, t.y, t.z, v.x, v.y, v.z, this.rpm, this.steerAngle].every(Number.isFinite);
  }

  disposed = false;
  dispose(): void {
    if (this.disposed) return; // removing a body twice corrupts the physics engine
    this.disposed = true;
    this.world.removeRigidBody(this.body);
  }
}
