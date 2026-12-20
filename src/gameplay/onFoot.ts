import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { clamp } from '../core/math';
import type { Controls } from '../core/input';
import type { Ped } from '../ai/pedestrians';

/**
 * The player on foot: a capsule driven by Rapier's kinematic character controller, rendered with the
 * same procedural humanoid as pedestrians. Walk with WASD relative to the camera, Shift to sprint,
 * Space to jump.
 */
export class PlayerCharacter {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  controller: RAPIER.KinematicCharacterController;
  ped: Ped;
  vy = 0;
  grounded = false;
  speed = 0;
  active = false;

  constructor(
    private world: RAPIER.World,
    pos: THREE.Vector3,
  ) {
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(pos.x, pos.y + 1, pos.z));
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(0.55, 0.3), this.body);
    this.controller = world.createCharacterController(0.05);
    this.controller.enableAutostep(0.45, 0.2, true);
    this.controller.enableSnapToGround(0.5);
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.ped = {
      id: -1,
      pos: new THREE.Vector3(pos.x, pos.y, pos.z),
      vel: new THREE.Vector3(),
      yaw: 0,
      state: 'idle',
      stateTime: 0,
      speed: 0,
      phase: 0,
      loop: [],
      loopIdx: 0,
      dir: 1,
      height: 1.02,
      width: 1.05,
      skin: new THREE.Color('#d9a066'),
      shirt: new THREE.Color('#1a1d2c'),
      pants: new THREE.Color('#2a3a5a'),
      hat: false,
      bag: false,
      limp: 0,
      crossTarget: null,
      crossNode: -1,
      barkCooldown: 0,
      hotspot: false,
      anger: 0,
      tumbleSpin: 0,
    };
    this.setActive(false);
  }

  setActive(a: boolean): void {
    this.active = a;
    this.collider.setEnabled(a);
  }

  teleport(pos: THREE.Vector3, yaw: number): void {
    this.body.setTranslation({ x: pos.x, y: pos.y + 1, z: pos.z }, true);
    this.body.setNextKinematicTranslation({ x: pos.x, y: pos.y + 1, z: pos.z });
    this.ped.pos.set(pos.x, pos.y, pos.z);
    this.ped.yaw = yaw;
    this.vy = 0;
  }

  get position(): THREE.Vector3 {
    return this.ped.pos;
  }

  update(dt: number, c: Controls, cameraYaw: number, jump: boolean): void {
    if (!this.active) return;
    const sprint = c.boost;
    const target = sprint ? 6.2 : 2.4;
    const mx = c.moveX;
    const my = c.moveY;
    const mag = Math.min(1, Math.hypot(mx, my));
    // camera-relative movement: forward = camera yaw; right = (-cos, sin)
    const fx = Math.sin(cameraYaw);
    const fz = Math.cos(cameraYaw);
    const rx = -fz;
    const rz = fx;
    let dx = (fx * my + rx * mx) / (mag || 1);
    let dz = (fz * my + rz * mx) / (mag || 1);
    if (mag < 0.05) {
      dx = 0;
      dz = 0;
    }
    this.speed += (target * mag - this.speed) * clamp(dt * 8, 0, 1);
    if (this.grounded) {
      this.vy = -1;
      if (jump) this.vy = 4.6;
    } else this.vy -= 9.81 * dt;
    const desired = { x: dx * this.speed * dt, y: this.vy * dt, z: dz * this.speed * dt };
    this.controller.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const mv = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    const t = this.body.translation();
    const nx = t.x + mv.x;
    const ny = t.y + mv.y;
    const nz = t.z + mv.z;
    this.body.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
    this.ped.pos.set(nx, ny - 0.85, nz);
    if (mag > 0.05) {
      const want = Math.atan2(dx, dz);
      let d = want - this.ped.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.ped.yaw += d * clamp(dt * 12, 0, 1);
    }
    this.ped.state = this.speed > 0.3 ? (sprint ? 'flee' : 'walk') : 'idle';
    this.ped.phase += dt * this.speed * (sprint ? 2.6 : 3.8);
    if (ny < -30) this.teleport(new THREE.Vector3(nx, 2, nz), this.ped.yaw);
  }
}
