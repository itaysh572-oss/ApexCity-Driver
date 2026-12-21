import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CityData, P3, RoadEdge } from './cityGen';

/**
 * Road structures on the canyon road: a tunnel through the high ground near the summit, and a
 * viaduct where the descent crosses a deep gully. Placed by arc length along the road, so they
 * follow the road exactly. Walls and railings have colliders; the road surface is the road's own.
 */
export interface Span {
  edge: number;
  s0: number;
  s1: number;
}

// Found by sampling the terrain beside the canyon road: high ground on both sides (tunnel) and a
// 15 to 30 m drop on both sides (bridge).
export const TUNNEL: Span = { edge: 559, s0: 846, s1: 985 };
export const BRIDGE: Span = { edge: 560, s0: 690, s1: 785 };

interface Frame {
  p: THREE.Vector3;
  dir: THREE.Vector3; // unit, along the road (with slope)
  yaw: number;
  pitch: number;
  s: number;
}

/** Points along an edge between two arc lengths, every `step` metres. */
export function framesAlong(points: P3[], s0: number, s1: number, step: number): Frame[] {
  const out: Frame[] = [];
  let acc = 0;
  let next = s0;
  for (let i = 0; i < points.length - 1 && next <= s1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    while (next <= acc + seg && next <= s1) {
      const t = seg > 0 ? (next - acc) / seg : 0;
      const p = new THREE.Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
      const dir = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize();
      out.push({ p, dir, yaw: Math.atan2(b.x - a.x, b.z - a.z), pitch: Math.atan2(b.y - a.y, seg), s: next });
      next += step;
    }
    acc += seg;
  }
  return out;
}

function placed(geo: THREE.BufferGeometry, pos: THREE.Vector3, yaw: number, pitch: number): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, yaw, 0, 'YXZ')), new THREE.Vector3(1, 1, 1));
  return geo.clone().applyMatrix4(m);
}

function wallCollider(world: RAPIER.World, center: THREE.Vector3, yaw: number, pitch: number, hx: number, hy: number, hz: number): void {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, yaw, 0, 'YXZ'));
  world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(center.x, center.y, center.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.3));
}

export interface Structures {
  group: THREE.Group;
  lightMat: THREE.MeshStandardMaterial;
  tunnelFrames: Frame[];
  bridgeFrames: Frame[];
  update(night: number): void;
}

export function buildStructures(city: CityData, world: RAPIER.World, heightAt: (x: number, z: number) => number): Structures {
  const group = new THREE.Group();
  group.name = 'structures';
  const concrete = new THREE.MeshStandardMaterial({ color: 0x8c8a86, roughness: 0.9 });
  const darkConcrete = new THREE.MeshStandardMaterial({ color: 0x55534f, roughness: 0.95, side: THREE.DoubleSide });
  const steel = new THREE.MeshStandardMaterial({ color: 0x9aa3ab, metalness: 0.7, roughness: 0.4 });
  const lightMat = new THREE.MeshStandardMaterial({ color: 0xffe8b0, emissive: 0xffd68a, emissiveIntensity: 2.5 });
  const edge = (id: number): RoadEdge | undefined => city.edges.find((e) => e.id === id && !e.removed);

  // ---------- Tunnel ----------
  let tunnelFrames: Frame[] = [];
  const te = edge(TUNNEL.edge);
  if (te) {
    const step = 4;
    tunnelFrames = framesAlong(te.points, TUNNEL.s0, TUNNEL.s1, step);
    const half = te.width / 2 + 1.2;
    const H = 6.2;
    const wallG = new THREE.BoxGeometry(0.6, H, step + 0.05);
    const roofG = new THREE.BoxGeometry(half * 2 + 1.2, 0.6, step + 0.05);
    const stripG = new THREE.BoxGeometry(0.5, 0.08, 2.2);
    const walls: THREE.BufferGeometry[] = [];
    const strips: THREE.BufferGeometry[] = [];
    for (const f of tunnelFrames) {
      const right = new THREE.Vector3(Math.cos(f.yaw), 0, -Math.sin(f.yaw));
      for (const side of [1, -1]) {
        const c = f.p.clone().addScaledVector(right, side * half).add(new THREE.Vector3(0, H / 2, 0));
        walls.push(placed(wallG, c, f.yaw, f.pitch));
        wallCollider(world, c, f.yaw, f.pitch, 0.3, H / 2, step / 2 + 0.05);
      }
      walls.push(placed(roofG, f.p.clone().add(new THREE.Vector3(0, H + 0.3, 0)), f.yaw, f.pitch));
      if (Math.round(f.s / step) % 3 === 0) strips.push(placed(stripG, f.p.clone().add(new THREE.Vector3(0, H - 0.05, 0)), f.yaw, f.pitch));
    }
    group.add(new THREE.Mesh(mergeGeometries(walls)!, darkConcrete));
    if (strips.length) group.add(new THREE.Mesh(mergeGeometries(strips)!, lightMat));
    // portals: a thick concrete frame with a sign band at each end
    for (const f of [tunnelFrames[0]!, tunnelFrames[tunnelFrames.length - 1]!]) {
      const parts: THREE.BufferGeometry[] = [];
      const right = new THREE.Vector3(Math.cos(f.yaw), 0, -Math.sin(f.yaw));
      for (const side of [1, -1]) parts.push(placed(new THREE.BoxGeometry(2.2, H + 2.5, 1.2), f.p.clone().addScaledVector(right, side * (half + 1.0)).add(new THREE.Vector3(0, (H + 2.5) / 2, 0)), f.yaw, 0));
      parts.push(placed(new THREE.BoxGeometry(half * 2 + 4.4, 2.6, 1.2), f.p.clone().add(new THREE.Vector3(0, H + 1.3, 0)), f.yaw, 0));
      group.add(new THREE.Mesh(mergeGeometries(parts)!, concrete));
    }
  }

  // ---------- Bridge (viaduct) ----------
  let bridgeFrames: Frame[] = [];
  const be = edge(BRIDGE.edge);
  if (be) {
    const step = 4;
    const frames = framesAlong(be.points, BRIDGE.s0, BRIDGE.s1, step);
    bridgeFrames = frames;
    const half = be.width / 2 + 0.9;
    const deck: THREE.BufferGeometry[] = [];
    const rails: THREE.BufferGeometry[] = [];
    const pillars: THREE.BufferGeometry[] = [];
    const beamG = new THREE.BoxGeometry(half * 2 + 0.6, 1.1, step + 0.05);
    const railG = new THREE.BoxGeometry(0.12, 0.12, step + 0.05);
    const postG = new THREE.BoxGeometry(0.12, 1.0, 0.12);
    const curbG = new THREE.BoxGeometry(0.5, 0.35, step + 0.05);
    for (const f of frames) {
      const right = new THREE.Vector3(Math.cos(f.yaw), 0, -Math.sin(f.yaw));
      deck.push(placed(beamG, f.p.clone().add(new THREE.Vector3(0, -0.62, 0)), f.yaw, f.pitch));
      for (const side of [1, -1]) {
        const edgeP = f.p.clone().addScaledVector(right, side * half);
        deck.push(placed(curbG, edgeP.clone().add(new THREE.Vector3(0, 0.12, 0)), f.yaw, f.pitch));
        rails.push(placed(railG, edgeP.clone().add(new THREE.Vector3(0, 1.05, 0)), f.yaw, f.pitch));
        rails.push(placed(railG, edgeP.clone().add(new THREE.Vector3(0, 0.65, 0)), f.yaw, f.pitch));
        rails.push(placed(postG, edgeP.clone().add(new THREE.Vector3(0, 0.6, 0)), f.yaw, 0));
        wallCollider(world, edgeP.clone().add(new THREE.Vector3(0, 0.6, 0)), f.yaw, f.pitch, 0.2, 0.65, step / 2 + 0.05);
      }
      if (Math.round(f.s / step) % 6 === 3) {
        const ground = Math.min(heightAt(f.p.x, f.p.z), f.p.y - 2);
        const top = f.p.y - 1.1;
        const h = top - ground + 2;
        if (h > 3) pillars.push(placed(new THREE.BoxGeometry(2.4, h, 1.8), new THREE.Vector3(f.p.x, ground - 2 + h / 2, f.p.z), f.yaw, 0));
      }
    }
    group.add(new THREE.Mesh(mergeGeometries(deck)!, concrete));
    group.add(new THREE.Mesh(mergeGeometries(rails)!, steel));
    if (pillars.length) group.add(new THREE.Mesh(mergeGeometries(pillars)!, concrete));
  }

  // ---------- Roundabouts: island with a curb, grass, palms and a sculpture ----------
  for (const n of city.nodes) {
    if (!n.roundabout) continue;
    const R = n.roundabout.island;
    const y = n.y;
    const curb = new THREE.Mesh(new THREE.CylinderGeometry(R, R + 0.15, 0.32, 40), new THREE.MeshStandardMaterial({ color: 0xd8d4cc, roughness: 0.8 }));
    curb.position.set(n.x, y + 0.16, n.z);
    const grass = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.35, R - 0.35, 0.36, 40), new THREE.MeshStandardMaterial({ color: 0x3f7a35, roughness: 1 }));
    grass.position.set(n.x, y + 0.18, n.z);
    // a twisting stack of tilted plates: the "Old Town Knot"
    const art = new THREE.Group();
    const plateMat = new THREE.MeshStandardMaterial({ color: 0xc9a25a, metalness: 0.85, roughness: 0.3 });
    for (let i = 0; i < 7; i++) {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(1.6 - i * 0.12, 0.5, 0.3), plateMat);
      plate.position.y = 0.8 + i * 0.55;
      plate.rotation.y = i * 0.45;
      plate.rotation.z = 0.15;
      art.add(plate);
    }
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.6, 1.4), new THREE.MeshStandardMaterial({ color: 0x8c8a86, roughness: 0.9 }));
    plinth.position.y = 0.3;
    art.add(plinth);
    art.position.set(n.x, y + 0.36, n.z);
    group.add(curb, grass, art);
    world.createCollider(RAPIER.ColliderDesc.cylinder(0.5, R).setTranslation(n.x, y + 0.5, n.z).setFriction(0.4));
  }

  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  return {
    group,
    lightMat,
    tunnelFrames,
    bridgeFrames,
    update(night: number) {
      lightMat.emissiveIntensity = 2.2 + night * 1.5;
    },
  };
}

/** True when (x, z) is inside the tunnel (used to dim the sky light and keep the GPS honest). */
export function inTunnel(frames: Frame[], x: number, z: number, halfWidth: number): boolean {
  for (const f of frames) if (Math.hypot(f.p.x - x, f.p.z - z) < Math.max(3, halfWidth)) return true;
  return false;
}
