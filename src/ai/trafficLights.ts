import * as THREE from 'three';
import type { CityData, RoadNode } from '../world/cityGen';
import { nodeRadius } from '../world/roads';

/**
 * Traffic light controller + visuals. Each signalised node alternates between the north-south and
 * east-west approaches: green -> yellow -> all-red. Visuals are instanced (housings + 3 lamps per head).
 */
export type Signal = 'green' | 'yellow' | 'red';
const GREEN = 13;
const YELLOW = 3;
const ALLRED = 1.5;
const CYCLE = (GREEN + YELLOW + ALLRED) * 2;

export function approachAxis(node: RoadNode, toward: { x: number; z: number }): 'ns' | 'ew' {
  return Math.abs(toward.x - node.x) > Math.abs(toward.z - node.z) ? 'ew' : 'ns';
}

/** Pure signal state for a node at time t (exported for unit tests). */
export function signalAt(t: number, offset: number, axis: 'ns' | 'ew'): Signal {
  const c = (((t + offset) % CYCLE) + CYCLE) % CYCLE;
  const half = GREEN + YELLOW + ALLRED;
  const local = axis === 'ns' ? c : (c + half) % CYCLE;
  if (local < GREEN) return 'green';
  if (local < GREEN + YELLOW) return 'yellow';
  return 'red';
}

interface Head {
  node: number;
  axis: 'ns' | 'ew';
}

export class TrafficLights {
  offsets = new Map<number, number>();
  time = 0;
  group = new THREE.Group();
  private heads: Head[] = [];
  private lamps: THREE.InstancedMesh;
  private colors = {
    red: new THREE.Color(4, 0.15, 0.1),
    yellow: new THREE.Color(4, 2.4, 0.1),
    green: new THREE.Color(0.2, 4, 1.2),
    off: new THREE.Color(0.05, 0.05, 0.05),
  };

  constructor(public city: CityData) {
    const poleMats: THREE.Matrix4[] = [];
    const housingMats: THREE.Matrix4[] = [];
    const lampMats: THREE.Matrix4[] = [];
    for (const n of city.nodes) {
      if (!n.light) continue;
      this.offsets.set(n.id, (n.id * 7.31) % CYCLE);
      const r = nodeRadius(city, n);
      for (const eid of n.edges) {
        const e = city.edges[eid]!;
        if (e.removed) continue;
        const p1 = e.a === n.id ? e.points[1]! : e.points[e.points.length - 2]!;
        let dx = p1.x - n.x;
        let dz = p1.z - n.z;
        const L = Math.hypot(dx, dz) || 1;
        dx /= L;
        dz /= L;
        // Incoming traffic on this edge drives toward the node on its right-hand side, i.e. the side
        // that is to the LEFT of the outward direction (dx, dz). Pole stands at the far right corner.
        const outRightX = -dz;
        const outRightZ = dx;
        const px = n.x + dx * (r + 1.0) - outRightX * (e.width / 2 + 1.0);
        const pz = n.z + dz * (r + 1.0) - outRightZ * (e.width / 2 + 1.0);
        const yaw = Math.atan2(dx, dz); // housing faces outward, toward incoming cars
        poleMats.push(new THREE.Matrix4().compose(new THREE.Vector3(px, 0.15, pz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1)));
        const hm = new THREE.Matrix4().compose(new THREE.Vector3(px, 4.6, pz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));
        housingMats.push(hm);
        for (let k = 0; k < 3; k++) {
          const off = new THREE.Vector3(0, 0.36 - k * 0.36, 0.2).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
          lampMats.push(new THREE.Matrix4().makeTranslation(px + off.x, 4.6 + off.y, pz + off.z));
        }
        this.heads.push({ node: n.id, axis: approachAxis(n, p1) });
      }
    }
    const metal = new THREE.MeshStandardMaterial({ color: 0x2a2e33, metalness: 0.6, roughness: 0.5 });
    const pole = new THREE.CylinderGeometry(0.09, 0.11, 5.2, 6);
    pole.translate(0, 2.6, 0);
    const poles = new THREE.InstancedMesh(pole, metal, poleMats.length || 1);
    poleMats.forEach((m, i) => poles.setMatrixAt(i, m));
    poles.count = poleMats.length;
    const housing = new THREE.BoxGeometry(0.45, 1.2, 0.35);
    const housings = new THREE.InstancedMesh(housing, new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.7 }), housingMats.length || 1);
    housingMats.forEach((m, i) => housings.setMatrixAt(i, m));
    housings.count = housingMats.length;
    const lamp = new THREE.SphereGeometry(0.13, 8, 6);
    this.lamps = new THREE.InstancedMesh(lamp, new THREE.MeshBasicMaterial({ color: 0xffffff }), lampMats.length || 1);
    lampMats.forEach((m, i) => {
      this.lamps.setMatrixAt(i, m);
      this.lamps.setColorAt(i, this.colors.off);
    });
    this.lamps.count = lampMats.length;
    for (const m of [poles, housings, this.lamps]) {
      m.frustumCulled = false;
      this.group.add(m);
    }
  }

  signal(nodeId: number, axis: 'ns' | 'ew'): Signal {
    const off = this.offsets.get(nodeId);
    if (off === undefined) return 'green';
    return signalAt(this.time, off, axis);
  }

  update(dt: number): void {
    this.time += dt;
    let i = 0;
    for (const h of this.heads) {
      const s = this.signal(h.node, h.axis);
      this.lamps.setColorAt(i * 3, s === 'red' ? this.colors.red : this.colors.off);
      this.lamps.setColorAt(i * 3 + 1, s === 'yellow' ? this.colors.yellow : this.colors.off);
      this.lamps.setColorAt(i * 3 + 2, s === 'green' ? this.colors.green : this.colors.off);
      i++;
    }
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
  }
}
