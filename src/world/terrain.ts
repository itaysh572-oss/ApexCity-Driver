import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { smoothstep } from '../core/math';
import { fbm } from '../core/rng';
import { BEACH_Z, WATER_Z, type CityData } from './cityGen';

/**
 * Terrain heightfield shared by rendering and physics. The city is flat (y = 0); the north rises into
 * mountains, the south slopes into the ocean, and the canyon road is carved into the hillside.
 */
export const TERRAIN_SIZE = 3200;
export const TERRAIN_RES = 8; // metres per cell
export const TERRAIN_N = TERRAIN_SIZE / TERRAIN_RES; // cells per side

export class Terrain {
  heights: Float32Array; // (N+1)*(N+1), index = i (z) + j (x) * (N+1)
  readonly N = TERRAIN_N;
  constructor(city: CityData) {
    const N = this.N;
    this.heights = new Float32Array((N + 1) * (N + 1));
    const canyon = city.edges.filter((e) => e.kind === 'canyon');
    for (let i = 0; i <= N; i++) {
      const z = -TERRAIN_SIZE / 2 + i * TERRAIN_RES;
      for (let j = 0; j <= N; j++) {
        const x = -TERRAIN_SIZE / 2 + j * TERRAIN_RES;
        let h = natural(x, z);
        // Carve the canyon road
        let best = Infinity;
        let roadY = 0;
        for (const e of canyon) {
          const pts = e.points;
          for (let k = 0; k < pts.length - 1; k += 1) {
            const a = pts[k]!;
            const b = pts[k + 1]!;
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const l2 = dx * dx + dz * dz;
            let t = l2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / l2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
            if (d < best) {
              best = d;
              roadY = a.y + (b.y - a.y) * t;
            }
          }
        }
        if (best < 40) {
          const k = smoothstep(7, 36, best);
          const carved = roadY - 0.6;
          h = carved + (h - carved) * k;
          if (best < 9) h = Math.min(h, carved);
        }
        // Viewpoint pad
        const vp = city.pois.find((p) => p.id === 'meet_view');
        if (vp) {
          const d = Math.hypot(x - vp.x, z - vp.z);
          if (d < 60) h = vp.y - 0.5 + (h - (vp.y - 0.5)) * smoothstep(30, 60, d);
        }
        this.heights[i + j * (N + 1)] = h;
      }
    }
  }

  /** Bilinear sample of the heightfield. */
  heightAt(x: number, z: number): number {
    const N = this.N;
    const fx = (x + TERRAIN_SIZE / 2) / TERRAIN_RES;
    const fz = (z + TERRAIN_SIZE / 2) / TERRAIN_RES;
    const j = Math.max(0, Math.min(N - 1, Math.floor(fx)));
    const i = Math.max(0, Math.min(N - 1, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - j));
    const tz = Math.max(0, Math.min(1, fz - i));
    const h = this.heights;
    const s = N + 1;
    const h00 = h[i + j * s]!;
    const h10 = h[i + (j + 1) * s]!;
    const h01 = h[i + 1 + j * s]!;
    const h11 = h[i + 1 + (j + 1) * s]!;
    return h00 * (1 - tx) * (1 - tz) + h10 * tx * (1 - tz) + h01 * (1 - tx) * tz + h11 * tx * tz;
  }

  createCollider(world: RAPIER.World): void {
    const desc = RAPIER.ColliderDesc.heightfield(this.N, this.N, this.heights, { x: TERRAIN_SIZE, y: 1, z: TERRAIN_SIZE }).setFriction(0.9);
    world.createCollider(desc);
  }

  /** Chunked terrain meshes with vertex colors (grass, sand, rock, snow-less peaks). Skips flat city cells. */
  buildMeshes(chunks: number, material: THREE.Material): THREE.Mesh[] {
    const N = this.N;
    const per = N / chunks;
    const out: THREE.Mesh[] = [];
    const col = new THREE.Color();
    for (let ci = 0; ci < chunks; ci++) {
      for (let cj = 0; cj < chunks; cj++) {
        const i0 = ci * per;
        const j0 = cj * per;
        const positions: number[] = [];
        const colors: number[] = [];
        const uvs: number[] = [];
        const indices: number[] = [];
        let flat = true;
        for (let i = 0; i <= per; i++) {
          for (let j = 0; j <= per; j++) {
            const gi = i0 + i;
            const gj = j0 + j;
            const x = -TERRAIN_SIZE / 2 + gj * TERRAIN_RES;
            const z = -TERRAIN_SIZE / 2 + gi * TERRAIN_RES;
            const h = this.heights[gi + gj * (N + 1)]!;
            if (Math.abs(h) > 0.01) flat = false;
            positions.push(x, h, z);
            uvs.push(x / 6, z / 6);
            terrainColor(x, z, h, col);
            colors.push(col.r, col.g, col.b);
          }
        }
        for (let i = 0; i < per; i++) {
          for (let j = 0; j < per; j++) {
            const a = i * (per + 1) + j;
            const b = a + 1;
            const c = a + per + 1;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
        g.setIndex(indices);
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, material);
        m.receiveShadow = true;
        m.userData.flat = flat;
        out.push(m);
      }
    }
    return out;
  }
}

/** Height before carving roads. */
export function natural(x: number, z: number): number {
  let h = 0;
  // Mountains to the north
  const north = smoothstep(-800, -1150, z);
  if (north > 0) h += north * (40 + fbm(x * 0.004, z * 0.004, 5, 3) * 170) + smoothstep(-1150, -1550, z) * 120;
  // Low hills on the far east/west edges
  const edge = Math.max(smoothstep(1270, 1450, Math.abs(x)), 0);
  if (edge > 0 && z < BEACH_Z) h += edge * (30 + fbm(x * 0.006, z * 0.006, 4, 11) * 70);
  // Beach slope into the ocean
  if (z > BEACH_Z) {
    const t = (z - BEACH_Z) / (WATER_Z - BEACH_Z);
    h += -Math.min(t, 1) * 1.6 - Math.max(0, (z - WATER_Z) * 0.04);
  }
  // Harbor water basin: deep water south of the docks
  if (x < -420 && z > 820) h = Math.min(h, -6);
  return h;
}

function terrainColor(x: number, z: number, h: number, c: THREE.Color): void {
  const n = fbm(x * 0.02, z * 0.02, 3, 5);
  if (z > BEACH_Z - 10 && h < 1) {
    c.setRGB(0.62 + n * 0.07, 0.54 + n * 0.05, 0.39 + n * 0.04, THREE.SRGBColorSpace); // sand (kept below white so it does not bloom in full sun)
    if (h < -1.5) c.multiplyScalar(0.7);
    return;
  }
  if (h > 4) {
    const rock = smoothstep(60, 160, h + n * 40);
    c.setRGB(0.25 + n * 0.1, 0.36 + n * 0.1, 0.18 + n * 0.05, THREE.SRGBColorSpace);
    c.lerp(new THREE.Color().setRGB(0.42, 0.38, 0.34, THREE.SRGBColorSpace), rock);
    return;
  }
  c.setRGB(0.27 + n * 0.08, 0.38 + n * 0.1, 0.2 + n * 0.05, THREE.SRGBColorSpace);
}
