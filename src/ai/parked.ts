import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Rng } from '../core/rng';
import { CARS, type CarDef } from '../data/cars';
import { createCarVisual, type CarVisual } from '../vehicles/carGenerator';
import type { CityData } from '../world/cityGen';

/**
 * Parked cars at fixed, seeded spots (parking strip along Sunset Boulevard, harbor lots, POI lots,
 * curbside in Old Town). They exist physically only near the player and can be stolen.
 */
export interface ParkedSpot {
  id: number;
  x: number;
  z: number;
  yaw: number;
  def: CarDef;
  color: string;
  taken: boolean;
}

export interface ParkedCar {
  spot: ParkedSpot;
  body: RAPIER.RigidBody;
  visual: CarVisual;
}

export class ParkedCars {
  spots: ParkedSpot[] = [];
  active = new Map<number, ParkedCar>();
  radius = 160;

  constructor(
    private world: () => RAPIER.World,
    private scene: THREE.Scene,
    city: CityData,
  ) {
    const rng = new Rng(808);
    const defs = CARS.filter((c) => !c.tags.includes('police') && !c.tags.includes('bus') && !c.tags.includes('hyper') && c.price < 300000);
    let id = 0;
    const add = (x: number, z: number, yaw: number) => this.spots.push({ id: id++, x, z, yaw, def: rng.pick(defs), color: '', taken: false });
    // Sunset Boulevard parking strip (south side)
    for (const e of city.edges) {
      if (e.removed || e.kind !== 'boulevard') continue;
      const a = e.points[0]!;
      const b = e.points[e.points.length - 1]!;
      for (let s = 15; s < e.length - 15; s += 7) {
        if (!rng.chance(0.45)) continue;
        const t = s / e.length;
        add(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t + e.width / 2 + 6.5, Math.PI / 2 + (rng.chance(0.5) ? 0 : Math.PI));
      }
    }
    // Lots: POI blocks, harbor lots
    for (const blk of city.blocks) {
      if (blk.kind !== 'poi' && blk.kind !== 'lot') continue;
      if (blk.poi === 'spire' || blk.poi === 'stadium') continue;
      const q = blk.poly;
      const ux = q[1]!.x - q[0]!.x;
      const uz = q[1]!.z - q[0]!.z;
      const yaw = Math.atan2(ux, uz) + Math.PI / 2;
      const n = blk.kind === 'poi' ? 6 : 4;
      for (let i = 0; i < n; i++) {
        if (!rng.chance(0.55)) continue;
        const t = (i + 0.5) / n;
        const px = q[0]!.x + ux * t + (q[3]!.x - q[0]!.x) * 0.15;
        const pz = q[0]!.z + uz * t + (q[3]!.z - q[0]!.z) * 0.15;
        add(px, pz, yaw);
      }
    }
    for (const s of this.spots) s.color = s.def.colors[Math.floor(rng.next() * s.def.colors.length)]!;
  }

  update(player: THREE.Vector3): void {
    for (const s of this.spots) {
      const d = Math.hypot(s.x - player.x, s.z - player.z);
      const act = this.active.get(s.id);
      if (!s.taken && d < this.radius && !act) this.activate(s);
      else if (act && (d > this.radius + 30 || s.taken)) this.deactivate(act);
    }
  }

  private activate(s: ParkedSpot): void {
    const B = s.def.body;
    const y = 0.15 + B.wheelRadius;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw);
    const body = this.world().createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(s.x, y, s.z).setRotation(q));
    this.world().createCollider(RAPIER.ColliderDesc.cuboid(B.width / 2, (B.height * 0.8) / 2, B.length / 2).setTranslation(0, B.height * 0.4 - B.wheelRadius + 0.1, 0), body);
    const visual = createCarVisual(s.def, { color: s.color, shadows: true });
    visual.root.position.set(s.x, y, s.z);
    visual.root.quaternion.copy(q);
    for (const w of visual.wheels) w.position.y = 0;
    this.scene.add(visual.root);
    this.active.set(s.id, { spot: s, body, visual });
  }

  deactivate(p: ParkedCar): void {
    this.world().removeRigidBody(p.body);
    this.scene.remove(p.visual.root);
    this.active.delete(p.spot.id);
  }

  nearest(x: number, z: number, maxD: number): ParkedCar | null {
    let best: ParkedCar | null = null;
    let bd = maxD;
    for (const p of this.active.values()) {
      const d = Math.hypot(p.spot.x - x, p.spot.z - z);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  }

  /** Remove a parked car permanently (stolen). Returns its transform. */
  take(p: ParkedCar): void {
    p.spot.taken = true;
    this.deactivate(p);
  }
}
