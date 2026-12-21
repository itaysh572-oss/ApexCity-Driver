import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { Game } from '../game';
import type { Props } from '../world/props';

/**
 * Breakable street lights: drive into a lamp post and it snaps off and tumbles (a physics body),
 * the car loses a little speed. Broken lamps come back once the player is far away.
 */
interface Flying {
  body: RAPIER.RigidBody;
  mesh: THREE.Mesh;
  t: number;
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const CELL = 40;

export class Breakables {
  private grid = new Map<string, number[]>();
  private broken = new Map<number, number>(); // lamp index -> time broken
  private flying: Flying[] = [];
  private t = 0;
  count = 0;

  constructor(
    private game: Game,
    private props: Props,
  ) {
    props.lights.forEach((l, i) => {
      const k = `${Math.floor(l.x / CELL)},${Math.floor(l.z / CELL)}`;
      const a = this.grid.get(k);
      if (a) a.push(i);
      else this.grid.set(k, [i]);
    });
  }

  private near(x: number, z: number): number[] {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) out.push(...(this.grid.get(`${cx + dx},${cz + dz}`) ?? []));
    return out;
  }

  /** Check every car the player could hit lamps with (the player, mainly). Runs after the physics step. */
  postStep(dt: number): void {
    this.t += dt;
    const g = this.game;
    const v = g.player.vehicle;
    if (g.mode === 'car' && Math.abs(v.speed) > 5) {
      const t = v.body.translation();
      const r = v.spec.body.width * 0.5 + 0.35;
      const half = v.spec.body.length * 0.5;
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
      for (const i of this.near(t.x, t.z)) {
        if (this.broken.has(i)) continue;
        const l = this.props.lights[i]!;
        // distance from the lamp to the car's centre line segment
        const dx = l.x - t.x;
        const dz = l.z - t.z;
        const along = Math.max(-half, Math.min(half, dx * f.x + dz * f.z));
        const d = Math.hypot(dx - f.x * along, dz - f.z * along);
        if (d < r && Math.abs(l.y - t.y) < 3) this.breakLamp(i, v.body.linvel());
      }
    }
    for (const fl of this.flying) {
      fl.t += dt;
      const p = fl.body.translation();
      const q = fl.body.rotation();
      fl.mesh.position.set(p.x, p.y, p.z);
      fl.mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
    // clean up old debris, restore lamps far away from the player
    const pp = g.playerFocus();
    this.flying = this.flying.filter((fl) => {
      if (fl.t < 20) return true;
      g.physics.removeRigidBody(fl.body);
      g.scene.remove(fl.mesh);
      return false;
    });
    if (Math.floor(this.t) !== Math.floor(this.t - dt)) {
      for (const [i, when] of this.broken) {
        const l = this.props.lights[i]!;
        if (this.t - when > 45 && Math.hypot(l.x - pp.x, l.z - pp.z) > 250) {
          this.broken.delete(i);
          this.props.poleMesh.setMatrixAt(i, this.props.poleMats[i]!);
          this.props.headMesh.setMatrixAt(i, this.props.poleMats[i]!);
          this.props.poolMesh.setMatrixAt(i, this.props.poolMats[i]!);
          this.flag();
        }
      }
    }
  }

  private flag(): void {
    this.props.poleMesh.instanceMatrix.needsUpdate = true;
    this.props.headMesh.instanceMatrix.needsUpdate = true;
    this.props.poolMesh.instanceMatrix.needsUpdate = true;
  }

  breakLamp(i: number, vel: { x: number; y: number; z: number }): void {
    const g = this.game;
    this.broken.set(i, this.t);
    this.count++;
    const l = this.props.lights[i]!;
    const m = this.props.poleMats[i]!;
    this.props.poleMesh.setMatrixAt(i, ZERO);
    this.props.headMesh.setMatrixAt(i, ZERO);
    this.props.poolMesh.setMatrixAt(i, ZERO);
    this.flag();
    // debris: the pole as a dynamic body, pushed along with the car
    const q = new THREE.Quaternion();
    m.decompose(new THREE.Vector3(), q, new THREE.Vector3());
    const body = g.physics.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(l.x, l.y + 4, l.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinvel(vel.x * 0.7, 2.5, vel.z * 0.7)
        .setAngvel({ x: (Math.random() - 0.5) * 4, y: 0, z: (Math.random() - 0.5) * 4 })
        .setLinearDamping(0.1)
        .setAngularDamping(0.3),
    );
    g.physics.createCollider(RAPIER.ColliderDesc.cuboid(0.15, 4, 0.15).setDensity(120).setFriction(0.8), body);
    const geo = this.props.poleGeo.clone();
    geo.translate(0, -4, 0);
    const mesh = new THREE.Mesh(geo, this.props.poleMat);
    mesh.castShadow = true;
    g.scene.add(mesh);
    this.flying.push({ body, mesh, t: 0 });
    // the car loses some speed
    const v = g.player.vehicle;
    const mass = v.body.mass();
    v.body.applyImpulse({ x: -vel.x * mass * 0.12, y: 0, z: -vel.z * mass * 0.12 }, true);
    g.rig.shake = Math.min(0.6, g.rig.shake + 0.2);
    g.audio.impact(0.35);
    g.freeRoam?.crash();
  }
}
