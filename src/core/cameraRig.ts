import * as THREE from 'three';
import { clamp, damp, lerp } from './math';

export type CamMode = 'chase' | 'far' | 'hood' | 'bumper' | 'cinematic';
export const CAM_MODES: CamMode[] = ['chase', 'far', 'hood', 'bumper', 'cinematic'];

const _target = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _look = new THREE.Vector3();

/**
 * Car / on-foot camera. Chase cam smooths position and heading, widens FOV with speed,
 * adds subtle shake, and swings to follow the direction of travel while drifting.
 */
export class CameraRig {
  mode: CamMode = 'chase';
  baseFov = 62;
  heading = 0;
  private pos = new THREE.Vector3();
  private initialized = false;
  shake = 0;
  private cineTimer = 0;
  private cinePos = new THREE.Vector3();
  orbitYaw = 0;
  orbitPitch = 0.25;
  constructor(public camera: THREE.PerspectiveCamera) {}

  next(): void {
    this.mode = CAM_MODES[(CAM_MODES.indexOf(this.mode) + 1) % CAM_MODES.length]!;
    this.initialized = false;
  }

  snap(): void {
    this.initialized = false;
  }

  updateCar(
    dt: number,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    velocity: THREE.Vector3,
    size: { length: number; height: number },
    lookBack: boolean,
    boosting: boolean,
  ): void {
    const cam = this.camera;
    _fwd.set(0, 0, 1).applyQuaternion(quat);
    const carHeading = Math.atan2(_fwd.x, _fwd.z);
    const speed = velocity.length();
    _vel.copy(velocity).setY(0);
    // Heading follows a blend of car facing and velocity direction (feels great in drifts)
    let targetHeading = carHeading;
    if (speed > 6) {
      const velHeading = Math.atan2(_vel.x, _vel.z);
      let diff = velHeading - carHeading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) < 1.6) targetHeading = carHeading + diff * 0.45;
    }
    if (lookBack) targetHeading += Math.PI;
    if (!this.initialized) this.heading = targetHeading;
    let dh = targetHeading - this.heading;
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    this.heading += dh * (lookBack ? 1 : damp(4.5, dt));

    const sp = clamp(speed / 70, 0, 1);
    let fov = this.baseFov + sp * 16 + (boosting ? 6 : 0);
    if (this.mode === 'chase' || this.mode === 'far') {
      const far = this.mode === 'far';
      const dist = (far ? 9.5 : 6.2) + size.length * 0.35 + sp * 1.5;
      const height = (far ? 3.4 : 1.9) + size.height * 0.5;
      _desired.set(pos.x - Math.sin(this.heading) * dist, pos.y + height, pos.z - Math.cos(this.heading) * dist);
      if (!this.initialized) this.pos.copy(_desired);
      // Smooth: tighter horizontally, softer vertically (absorbs suspension bounce)
      const kH = damp(9, dt);
      const kV = damp(5, dt);
      this.pos.x = lerp(this.pos.x, _desired.x, kH);
      this.pos.z = lerp(this.pos.z, _desired.z, kH);
      this.pos.y = lerp(this.pos.y, _desired.y, kV);
      cam.position.copy(this.pos);
      _look.set(pos.x + Math.sin(this.heading) * 4, pos.y + size.height * 0.45 + 0.4, pos.z + Math.cos(this.heading) * 4);
      cam.lookAt(_look);
    } else if (this.mode === 'hood' || this.mode === 'bumper') {
      const hood = this.mode === 'hood';
      _target.set(0, hood ? size.height * 0.62 : 0.05, hood ? size.length * 0.1 : size.length * 0.5 + 0.1).applyQuaternion(quat).add(pos);
      cam.position.copy(_target);
      _look.set(0, hood ? size.height * 0.55 : 0.05, lookBack ? -40 : 40).applyQuaternion(quat).add(pos);
      cam.lookAt(_look);
      fov += 6;
    } else {
      // Cinematic: roadside cameras that cut when the car gets too far away
      this.cineTimer -= dt;
      if (!this.initialized || this.cineTimer <= 0 || this.cinePos.distanceTo(pos) > 45) {
        const side = Math.random() > 0.5 ? 1 : -1;
        _target.set(side * (6 + Math.random() * 6), 1 + Math.random() * 4, 20 + speed * 1.2);
        _target.applyQuaternion(quat).add(pos);
        this.cinePos.copy(_target);
        this.cineTimer = 4 + Math.random() * 3;
      }
      cam.position.copy(this.cinePos);
      cam.lookAt(pos);
      fov = 40 + (this.cinePos.distanceTo(pos) < 15 ? 15 : 0);
    }
    this.initialized = true;
    // Shake: speed rumble + impacts
    const s = this.shake + (sp > 0.6 ? (sp - 0.6) * 0.06 : 0) + (boosting ? 0.04 : 0);
    if (s > 0.001) {
      cam.position.x += (Math.random() - 0.5) * s;
      cam.position.y += (Math.random() - 0.5) * s;
    }
    this.shake = Math.max(0, this.shake - dt * 2);
    cam.fov = lerp(cam.fov, fov, damp(4, dt));
    cam.updateProjectionMatrix();
  }

  /** Third-person on-foot orbit camera. */
  updateFoot(dt: number, pos: THREE.Vector3, mouseDX: number, mouseDY: number): void {
    const cam = this.camera;
    this.orbitYaw -= mouseDX * 0.003;
    this.orbitPitch = clamp(this.orbitPitch + mouseDY * 0.002, -0.2, 1.2);
    const dist = 4.5;
    _desired.set(
      pos.x - Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * dist,
      pos.y + 1.6 + Math.sin(this.orbitPitch) * dist,
      pos.z - Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * dist,
    );
    if (!this.initialized) this.pos.copy(_desired);
    this.pos.lerp(_desired, damp(12, dt));
    cam.position.copy(this.pos);
    cam.lookAt(pos.x, pos.y + 1.3, pos.z);
    cam.fov = lerp(cam.fov, 60, damp(4, dt));
    cam.updateProjectionMatrix();
    this.initialized = true;
  }
}
