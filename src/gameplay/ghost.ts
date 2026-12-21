import * as THREE from 'three';
import { createCarVisual } from '../vehicles/carGenerator';
import { getCar } from '../data/cars';

/**
 * Ghost cars for time trials: the player's best run on each time-trial event is recorded at
 * 10 samples per second and replayed as a see-through car on the next attempt.
 * Stored in localStorage under its own key per event, so the main save stays small.
 */
export interface GhostRun {
  time: number; // finish time in seconds
  carId: string;
  color: string;
  hz: number;
  f: number[]; // x, y, z, yaw per sample
}

export const GHOST_HZ = 10;
const key = (eventId: string) => `apexcity.ghost.${eventId}`;

export const ghostStore = {
  load(eventId: string): GhostRun | null {
    try {
      const s = localStorage.getItem(key(eventId));
      if (!s) return null;
      const g = JSON.parse(s) as GhostRun;
      return Array.isArray(g.f) && g.f.length >= 8 && typeof g.time === 'number' ? g : null;
    } catch {
      return null;
    }
  },
  save(eventId: string, run: GhostRun): void {
    try {
      localStorage.setItem(key(eventId), JSON.stringify(run));
    } catch {
      /* storage full or unavailable: no ghost, no harm */
    }
  },
  clear(eventId: string): void {
    try {
      localStorage.removeItem(key(eventId));
    } catch {
      /* ignore */
    }
  },
};

export class GhostRecorder {
  private f: number[] = [];
  private nextT = 0;
  sample(t: number, x: number, y: number, z: number, yaw: number): void {
    if (t < this.nextT) return;
    this.nextT = t + 1 / GHOST_HZ;
    this.f.push(Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(z * 100) / 100, Math.round(yaw * 1000) / 1000);
  }
  finish(time: number, carId: string, color: string): GhostRun {
    return { time, carId, color, hz: GHOST_HZ, f: this.f };
  }
}

/** Pose of a recorded run at time t (clamped to the ends), interpolated between samples. */
export function ghostPose(run: GhostRun, t: number): { x: number; y: number; z: number; yaw: number } {
  const n = run.f.length / 4;
  const u = Math.max(0, Math.min(n - 1, t * run.hz));
  const i = Math.min(n - 2, Math.floor(u));
  const k = u - i;
  const a = i * 4;
  const b = a + 4;
  const f = run.f;
  let dy = f[b + 3]! - f[a + 3]!;
  if (dy > Math.PI) dy -= Math.PI * 2;
  if (dy < -Math.PI) dy += Math.PI * 2;
  return { x: f[a]! + (f[b]! - f[a]!) * k, y: f[a + 1]! + (f[b + 1]! - f[a + 1]!) * k, z: f[a + 2]! + (f[b + 2]! - f[a + 2]!) * k, yaw: f[a + 3]! + dy * k };
}

/** A see-through car that replays a GhostRun. */
export class GhostCar {
  root: THREE.Group;
  private mats: THREE.Material[] = [];
  constructor(
    scene: THREE.Scene,
    public run: GhostRun,
  ) {
    let def;
    try {
      def = getCar(run.carId);
    } catch {
      def = getCar('rapace-moineau');
    }
    const vis = createCarVisual(def, { color: run.color, shadows: false });
    this.root = vis.root;
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = false;
      const src = Array.isArray(m.material) ? m.material : [m.material];
      const out = src.map((mm) => {
        const c = new THREE.MeshBasicMaterial({ color: 0x9ff0ff, transparent: true, opacity: 0.42, depthWrite: false, blending: THREE.AdditiveBlending });
        this.mats.push(c);
        void mm;
        return c;
      });
      m.material = Array.isArray(m.material) ? out : out[0]!;
    });
    scene.add(this.root);
  }
  update(t: number): void {
    const p = ghostPose(this.run, t);
    this.root.position.set(p.x, p.y, p.z);
    this.root.rotation.set(0, p.yaw, 0);
  }
  dispose(scene: THREE.Scene): void {
    scene.remove(this.root);
    for (const m of this.mats) m.dispose();
  }
}
