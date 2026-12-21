import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Rng } from '../core/rng';
import type { ExtraProp } from './buildings';
import type { CityData } from './cityGen';
import { nodeRadius, ROAD_Y } from './roads';

/** Instanced static props: street lights, trees, palms, containers, benches, rooftop clutter, etc. */
export interface PropUniforms {
  uNight: { value: number };
}

export interface StreetLight {
  x: number;
  z: number;
  y: number;
  yaw: number;
}

function mergeAll(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const keepColor = parts.every((p) => p.attributes.color);
  const keepUv = parts.every((p) => p.attributes.uv);
  const list = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p;
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && !(keepColor && k === 'color') && !(keepUv && k === 'uv')) g.deleteAttribute(k);
    return g;
  });
  return mergeGeometries(list)!;
}

/**
 * Instanced props split into 600 m cells, each its own mesh with a bounding sphere, so the
 * renderer skips cells that are off screen (one mesh for the whole city was always drawn whole).
 */
const CELL = 600;
function makeChunked(geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[], colors?: THREE.Color[], shadow = false): THREE.Object3D {
  const cells = new Map<string, number[]>();
  for (let i = 0; i < mats.length; i++) {
    const e = mats[i]!.elements;
    const key = `${Math.floor(e[12]! / CELL)},${Math.floor(e[14]! / CELL)}`;
    let list = cells.get(key);
    if (!list) cells.set(key, (list = []));
    list.push(i);
  }
  const group = new THREE.Group();
  for (const list of cells.values()) {
    const m = makeInstanced(geo, mat, list.map((i) => mats[i]!), colors ? list.map((i) => colors[i]!) : undefined, shadow);
    m.frustumCulled = true;
    group.add(m);
  }
  return group;
}

function makeInstanced(geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[], colors?: THREE.Color[], shadow = false) {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length));
  m.count = mats.length;
  for (let i = 0; i < mats.length; i++) {
    m.setMatrixAt(i, mats[i]!);
    if (colors) m.setColorAt(i, colors[i]!);
  }
  m.instanceMatrix.needsUpdate = true;
  if (m.instanceColor) m.instanceColor.needsUpdate = true;
  m.castShadow = shadow;
  m.receiveShadow = false;
  m.computeBoundingSphere();
  m.frustumCulled = false;
  return m;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
function mat(x: number, y: number, z: number, yaw = 0, s = 1, sy = s): THREE.Matrix4 {
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromAxisAngle(UP, yaw), _s.set(s, sy, s));
}

function matS(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromAxisAngle(UP, yaw), _s.set(sx, sy, sz));
}

export class Props {
  group = new THREE.Group();
  lights: StreetLight[] = [];
  lampHeadMat: THREE.MeshStandardMaterial;
  poolMat: THREE.MeshBasicMaterial;
  neonMats: THREE.MeshStandardMaterial[] = [];
  trees: { x: number; z: number }[] = [];
  // street light instances (for breakable lamps)
  poleMesh!: THREE.InstancedMesh;
  headMesh!: THREE.InstancedMesh;
  poolMesh!: THREE.InstancedMesh;
  poleMats: THREE.Matrix4[] = [];
  poolMats: THREE.Matrix4[] = [];
  poleGeo!: THREE.BufferGeometry;
  poleMat!: THREE.Material;

  constructor(city: CityData, extras: ExtraProp[], heightAt: (x: number, z: number) => number) {
    const rng = new Rng(77);
    const metal = new THREE.MeshStandardMaterial({ color: 0x3a3f46, metalness: 0.7, roughness: 0.45 });
    this.lampHeadMat = new THREE.MeshStandardMaterial({ color: 0xfff4d8, emissive: 0xffc878, emissiveIntensity: 0.0 });
    this.poolMat = new THREE.MeshBasicMaterial({
      color: 0xffb860,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      map: radialTexture(),
    });

    // ---------- Street lights along every road ----------
    const poleMats: THREE.Matrix4[] = [];
    const poolMats: THREE.Matrix4[] = [];
    for (const e of city.edges) {
      if (e.removed) continue;
      const spacing = e.kind === 'highway' ? 40 : e.kind === 'canyon' ? 60 : 34;
      const pts = e.points;
      let acc = spacing * 0.5;
      const ra = nodeRadius(city, city.nodes[e.a]!) + 6;
      const rb = nodeRadius(city, city.nodes[e.b]!) + 6;
      let travelled = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const L = Math.hypot(b.x - a.x, b.z - a.z);
        while (acc < L) {
          const t = acc / L;
          const s = travelled + acc;
          if (s > ra && s < e.length - rb) {
            const x = a.x + (b.x - a.x) * t;
            const z = a.z + (b.z - a.z) * t;
            const y = a.y + (b.y - a.y) * t;
            const dx = (b.x - a.x) / L;
            const dz = (b.z - a.z) / L;
            const side = Math.floor(s / spacing) % 2 === 0 ? 1 : -1;
            if (e.kind === 'canyon' && side < 0) {
              acc += spacing;
              continue;
            }
            const off = e.width / 2 + 1.2;
            const px = x + -dz * off * side;
            const pz = z + dx * off * side;
            const yaw = Math.atan2(dz * side, -dx * side) + Math.PI / 2;
            const baseY = e.kind === 'canyon' ? y : 0.15;
            poleMats.push(mat(px, baseY, pz, Math.atan2(-(-dz * side), -(dx * side))));
            this.lights.push({ x: px, z: pz, y: baseY, yaw });
            const hx = px - -dz * side * 2.2;
            const hz = pz - dx * side * 2.2;
            poolMats.push(mat(hx, baseY + 0.06 - (e.kind === 'canyon' ? 0 : 0.1), hz, 0, 1));
          }
          acc += spacing;
        }
        acc -= L;
        travelled += L;
      }
    }
    // pole geometry: vertical pole + arm pointing +z (local), head at arm end
    const pole = new THREE.CylinderGeometry(0.09, 0.13, 8, 6);
    pole.translate(0, 4, 0);
    const arm = new THREE.BoxGeometry(0.08, 0.08, 2.4);
    arm.translate(0, 7.9, 1.1);
    const head = new THREE.BoxGeometry(0.35, 0.12, 0.7);
    head.translate(0, 7.8, 2.2);
    this.poleGeo = mergeAll([pole, arm]);
    this.poleMat = metal;
    this.poleMesh = makeInstanced(this.poleGeo, metal, poleMats, undefined, true);
    this.headMesh = makeInstanced(head, this.lampHeadMat, poleMats);
    this.poleMats = poleMats;
    this.poolMats = poolMats;
    this.group.add(this.poleMesh, this.headMesh);
    const pool = new THREE.PlaneGeometry(14, 14);
    pool.rotateX(-Math.PI / 2);
    const poolMesh = makeInstanced(pool, this.poolMat, poolMats);
    this.poolMesh = poolMesh;
    poolMesh.renderOrder = 2;
    this.group.add(poolMesh);

    // ---------- Road details: manhole covers and darker asphalt patches in the lanes ----------
    const holeMats: THREE.Matrix4[] = [];
    const patchMats: THREE.Matrix4[] = [];
    for (const e of city.edges) {
      if (e.removed || e.kind === 'highway' || e.kind === 'canyon') continue;
      const pts = e.points;
      const ra = nodeRadius(city, city.nodes[e.a]!) + 4;
      const rb = nodeRadius(city, city.nodes[e.b]!) + 4;
      let acc = rng.range(10, 30);
      let travelled = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const L = Math.hypot(b.x - a.x, b.z - a.z);
        while (acc < L) {
          const t = acc / L;
          const s2 = travelled + acc;
          if (s2 > ra && s2 < e.length - rb) {
            const dx = (b.x - a.x) / L;
            const dz = (b.z - a.z) / L;
            const lane = rng.int(0, Math.max(1, e.lanes * 2) - 1) - e.lanes + 0.5;
            const off = lane * e.laneWidth + rng.range(-0.4, 0.4);
            const x = a.x + (b.x - a.x) * t - dz * off;
            const z = a.z + (b.z - a.z) * t + dx * off;
            const y = a.y + (b.y - a.y) * t;
            const yaw = Math.atan2(dx, dz);
            if (rng.chance(0.6)) holeMats.push(mat(x, y + ROAD_Y + 0.012, z, rng.range(0, 6.28)));
            else patchMats.push(matS(x, y + ROAD_Y + 0.008, z, yaw + rng.range(-0.15, 0.15), rng.range(0.8, 2.0), 1, rng.range(1.0, 3.2)));
          }
          acc += rng.range(28, 60);
        }
        acc -= L;
        travelled += L;
      }
    }
    const holeGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.02, 16);
    this.group.add(makeChunked(holeGeo, new THREE.MeshStandardMaterial({ color: 0x5a5c60, roughness: 0.55, metalness: 0.6, map: manholeTexture(), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), holeMats));
    const patchGeo = new THREE.PlaneGeometry(1, 1);
    patchGeo.rotateX(-Math.PI / 2);
    this.group.add(makeChunked(patchGeo, new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.97, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), patchMats));

    // ---------- Vegetation ----------
    const treeMats: THREE.Matrix4[] = [];
    const treeCols: THREE.Color[] = [];
    const palmMats: THREE.Matrix4[] = [];
    for (const ex of extras) {
      if (ex.kind === 'tree') {
        treeMats.push(mat(ex.x, ex.y, ex.z, ex.yaw, ex.s));
        treeCols.push(new THREE.Color().setHSL(0.25 + rng.range(-0.04, 0.05), 0.42, 0.3 + rng.range(-0.05, 0.05), THREE.SRGBColorSpace));
        this.trees.push({ x: ex.x, z: ex.z });
      } else if (ex.kind === 'palm') {
        palmMats.push(mat(ex.x, ex.y, ex.z, ex.yaw, ex.s));
        this.trees.push({ x: ex.x, z: ex.z });
      }
    }
    // Palms along Sunset Boulevard and pine trees on the hills
    for (const e of city.edges) {
      if (e.removed || e.kind !== 'boulevard') continue;
      const a = e.points[0]!;
      const b = e.points[e.points.length - 1]!;
      const L = e.length;
      for (let s = 10; s < L - 10; s += 22) {
        const t = s / L;
        palmMats.push(mat(a.x + (b.x - a.x) * t, 0.15, a.z + (b.z - a.z) * t + e.width / 2 + 3.5, rng.range(0, 6), rng.range(0.9, 1.25)));
        palmMats.push(mat(a.x + (b.x - a.x) * t + 11, 0.15, a.z + (b.z - a.z) * t + 22, rng.range(0, 6), rng.range(0.9, 1.3)));
      }
    }
    const pineMats: THREE.Matrix4[] = [];
    for (let i = 0; i < 2600; i++) {
      const x = rng.range(-1500, 1500);
      const z = rng.range(-1580, -820);
      const y = heightAt(x, z);
      if (y < 3 || y > 230) continue;
      // keep off the canyon road
      let near = false;
      for (const e of city.edges) {
        if (e.kind !== 'canyon') continue;
        for (let k = 0; k < e.points.length; k += 3) {
          const p = e.points[k]!;
          if (Math.abs(p.x - x) < 14 && Math.abs(p.z - z) < 14) {
            near = true;
            break;
          }
        }
        if (near) break;
      }
      if (near) continue;
      pineMats.push(mat(x, y - 0.3, z, rng.range(0, 6), rng.range(0.8, 1.6)));
    }
    const trunk = new THREE.CylinderGeometry(0.18, 0.28, 3, 6);
    trunk.translate(0, 1.5, 0);
    // Crown: a cluster of four lumpy blobs, shaded darker underneath (vertex colours) so it
    // reads as foliage rather than one faceted ball.
    const crown = leafCluster(rng, [
      [0, 4.5, 0, 2.1],
      [1.2, 4.0, 0.5, 1.5],
      [-1.0, 4.1, -0.7, 1.6],
      [0.2, 5.6, -0.2, 1.4],
    ]);
    const barkMat = new THREE.MeshStandardMaterial({ color: 0x5a4130, roughness: 0.9 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true, vertexColors: true });
    this.group.add(makeChunked(trunk, barkMat, treeMats, undefined, true));
    this.group.add(makeChunked(crown, leafMat, treeMats, treeCols, true));

    // palm: curved trunk segments + fronds
    const palmTrunk: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 6; k++) {
      const seg = new THREE.CylinderGeometry(0.17 - k * 0.012, 0.2 - k * 0.012, 1.5, 6);
      seg.translate(k * k * 0.03, 0.75 + k * 1.45, 0);
      palmTrunk.push(seg);
    }
    const fronds: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 7; k++) {
      const f = new THREE.BoxGeometry(0.5, 0.05, 3.4);
      f.translate(0, 0, 1.7);
      f.rotateX(0.45);
      f.rotateY((k / 7) * Math.PI * 2);
      f.translate(0.75, 8.8, 0);
      fronds.push(f);
    }
    this.group.add(makeChunked(mergeAll(palmTrunk), new THREE.MeshStandardMaterial({ color: 0x7a6248, roughness: 0.9 }), palmMats, undefined, true));
    this.group.add(makeChunked(mergeAll(fronds), new THREE.MeshStandardMaterial({ color: 0x3f7a35, roughness: 0.8, side: THREE.DoubleSide }), palmMats, undefined, true));
    // pine
    // Pine: three stacked tiers, darker at the bottom of each
    const pine = mergeAll([
      shadeY(new THREE.ConeGeometry(2.4, 3.6, 8).translate(0, 3.4, 0), 0.6, 1.05),
      shadeY(new THREE.ConeGeometry(1.9, 3.2, 8).translate(0, 5.3, 0), 0.65, 1.1),
      shadeY(new THREE.ConeGeometry(1.3, 2.8, 8).translate(0, 7.2, 0), 0.7, 1.15),
    ]);
    const pineTrunk = new THREE.CylinderGeometry(0.2, 0.3, 2, 5);
    pineTrunk.translate(0, 1, 0);
    this.group.add(makeChunked(pine, new THREE.MeshStandardMaterial({ color: 0x2c4a2a, roughness: 0.9, flatShading: true, vertexColors: true }), pineMats, undefined, false));
    this.group.add(makeChunked(pineTrunk, barkMat, pineMats));

    // ---------- Containers / tanks / chimneys / rooftop clutter / benches ----------
    const contMats: THREE.Matrix4[] = [];
    const contCols: THREE.Color[] = [];
    const tankMats: THREE.Matrix4[] = [];
    const chimMats: THREE.Matrix4[] = [];
    const antMats: THREE.Matrix4[] = [];
    const acMats: THREE.Matrix4[] = [];
    const heliMats: THREE.Matrix4[] = [];
    const benchMats: THREE.Matrix4[] = [];
    const fountainMats: THREE.Matrix4[] = [];
    const awnMats: THREE.Matrix4[] = [];
    const awnCols: THREE.Color[] = [];
    const wtMats: THREE.Matrix4[] = [];
    const fenceMats: THREE.Matrix4[] = [];
    const fenceCols: THREE.Color[] = [];
    const mailMats: THREE.Matrix4[] = [];
    const planterMats: THREE.Matrix4[] = [];
    const binMats: THREE.Matrix4[] = [];
    const doorMats: THREE.Matrix4[] = [];
    const rchimMats: THREE.Matrix4[] = [];
    const stopMats: THREE.Matrix4[] = [];
    for (const ex of extras) {
      switch (ex.kind) {
        case 'container':
          contMats.push(mat(ex.x, ex.y, ex.z, ex.yaw));
          contCols.push(new THREE.Color(ex.color ?? 0x888888));
          break;
        case 'tank':
          tankMats.push(mat(ex.x, ex.y, ex.z, 0, ex.s));
          break;
        case 'chimney':
          chimMats.push(mat(ex.x, ex.y, ex.z, 0, 1, ex.s));
          break;
        case 'antenna':
          antMats.push(mat(ex.x, ex.y, ex.z, 0, 1, ex.s));
          break;
        case 'ac':
          acMats.push(mat(ex.x, ex.y, ex.z, rng.range(0, 3)));
          break;
        case 'helipad':
          heliMats.push(mat(ex.x, ex.y + 0.05, ex.z));
          break;
        case 'bench':
          benchMats.push(mat(ex.x, ex.y, ex.z, ex.yaw));
          break;
        case 'fountain':
          fountainMats.push(mat(ex.x, ex.y, ex.z));
          break;
        case 'awning':
          awnMats.push(matS(ex.x, ex.y, ex.z, ex.yaw, ex.w ?? 4, 1, 1));
          awnCols.push(new THREE.Color(ex.color ?? 0xb5342c));
          break;
        case 'watertower':
          wtMats.push(mat(ex.x, ex.y, ex.z, ex.yaw, ex.s));
          break;
        case 'fence':
          if (rng.chance(0.65)) {
            fenceMats.push(matS(ex.x, ex.y, ex.z, ex.yaw, 1, rng.range(0.9, 1.3), ex.w ?? 10));
            fenceCols.push(new THREE.Color().setHSL(0.27 + rng.range(-0.03, 0.03), 0.38, 0.26 + rng.range(-0.03, 0.04), THREE.SRGBColorSpace));
          } else {
            fenceMats.push(matS(ex.x, ex.y, ex.z, ex.yaw, 0.5, 0.7, ex.w ?? 10));
            fenceCols.push(new THREE.Color().setHSL(0.1, 0.15, 0.8, THREE.SRGBColorSpace));
          }
          break;
        case 'mailbox':
          mailMats.push(mat(ex.x, ex.y, ex.z, ex.yaw));
          break;
        case 'planter':
          planterMats.push(mat(ex.x, ex.y, ex.z, ex.yaw + rng.range(-0.05, 0.05), rng.range(0.9, 1.1)));
          break;
        case 'bin':
          binMats.push(mat(ex.x, ex.y, ex.z, ex.yaw));
          break;
        case 'rollerdoor':
          doorMats.push(mat(ex.x, ex.y, ex.z, ex.yaw));
          break;
        case 'busstop':
          stopMats.push(mat(ex.x, ex.y, ex.z, ex.yaw));
          break;
        case 'roofchimney':
          rchimMats.push(mat(ex.x, ex.y, ex.z, ex.yaw, ex.s));
          break;
      }
    }
    const containerGeo = new THREE.BoxGeometry(2.44, 2.59, 12.2);
    containerGeo.translate(0, 1.3, 0);
    this.group.add(makeChunked(containerGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.3, map: ribbedTexture() }), contMats, contCols, true));
    const tankGeo = new THREE.CylinderGeometry(6, 6, 9, 16);
    tankGeo.translate(0, 4.5, 0);
    this.group.add(makeChunked(tankGeo, new THREE.MeshStandardMaterial({ color: 0xd8d8d0, roughness: 0.4, metalness: 0.6 }), tankMats, undefined, true));
    const chimGeo = new THREE.CylinderGeometry(0.9, 1.3, 22, 10);
    chimGeo.translate(0, 11, 0);
    this.group.add(makeChunked(chimGeo, new THREE.MeshStandardMaterial({ color: 0x8a5a4a, roughness: 0.9 }), chimMats, undefined, true));
    const antGeo = mergeAll([new THREE.CylinderGeometry(0.15, 0.3, 26, 5).translate(0, 13, 0), new THREE.BoxGeometry(0.8, 0.8, 0.8).translate(0, 26, 0)]);
    this.group.add(makeChunked(antGeo, metal, antMats));
    const acGeo = new THREE.BoxGeometry(2.4, 1.4, 1.6);
    acGeo.translate(0, 0.7, 0);
    this.group.add(makeChunked(acGeo, new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.6, metalness: 0.4 }), acMats));
    const heliGeo = new THREE.CylinderGeometry(8, 8, 0.1, 24);
    this.group.add(makeChunked(heliGeo, new THREE.MeshStandardMaterial({ map: helipadTexture(), roughness: 0.7 }), heliMats));
    const bench = mergeAll([new THREE.BoxGeometry(1.8, 0.08, 0.5).translate(0, 0.45, 0), new THREE.BoxGeometry(1.8, 0.5, 0.06).translate(0, 0.75, -0.22), new THREE.BoxGeometry(0.08, 0.45, 0.45).translate(-0.8, 0.22, 0), new THREE.BoxGeometry(0.08, 0.45, 0.45).translate(0.8, 0.22, 0)]);
    this.group.add(makeChunked(bench, new THREE.MeshStandardMaterial({ color: 0x6a4a30, roughness: 0.8 }), benchMats));
    const fountain = mergeAll([new THREE.CylinderGeometry(4, 4.3, 0.7, 20).translate(0, 0.35, 0), new THREE.CylinderGeometry(0.5, 0.7, 2.4, 10).translate(0, 1.2, 0), new THREE.CylinderGeometry(1.5, 1.2, 0.3, 14).translate(0, 2.4, 0)]);
    this.group.add(makeChunked(fountain, new THREE.MeshStandardMaterial({ color: 0xcfc6b5, roughness: 0.7 }), fountainMats, undefined, true));
    // Shop awnings: unit width along x (scaled per shop), sloping out from the wall along +z,
    // with a valance hanging at the front edge.
    const awnTop = new THREE.BoxGeometry(1, 0.05, 1.6);
    awnTop.translate(0, 0, 0.8);
    awnTop.rotateX(0.32);
    const awn = mergeAll([awnTop, new THREE.BoxGeometry(1, 0.32, 0.04).translate(0, -0.66, 1.52)]);
    this.group.add(makeChunked(awn, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, map: stripeTexture(), side: THREE.DoubleSide }), awnMats, awnCols, true));
    // Rooftop water towers: a wooden tank with a conical cap on four steel legs
    const legs: THREE.BufferGeometry[] = [];
    for (const [lx, lz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) legs.push(new THREE.CylinderGeometry(0.09, 0.09, 2.6, 5).translate(lx * 1.05, 1.3, lz * 1.05));
    this.group.add(makeChunked(mergeAll([...legs, new THREE.CylinderGeometry(1.7, 1.7, 0.12, 10).translate(0, 2.6, 0)]), metal, wtMats, undefined, true));
    const tank = mergeAll([new THREE.CylinderGeometry(1.6, 1.6, 2.8, 14).translate(0, 4.05, 0), new THREE.ConeGeometry(1.75, 0.9, 14).translate(0, 5.9, 0)]);
    this.group.add(makeChunked(tank, new THREE.MeshStandardMaterial({ color: 0x7a5a3e, roughness: 0.9, map: ribbedTexture() }), wtMats, undefined, true));
    // Hedges and low garden walls round suburban lots: unit length along z, scaled per side
    // (a plain box, so the stretch along z doesn't distort anything)
    const fence = new THREE.BoxGeometry(0.6, 1.0, 1);
    fence.translate(0, 0.5, 0);
    this.group.add(makeChunked(fence, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 }), fenceMats, fenceCols));
    const planter = new THREE.BoxGeometry(1.0, 0.6, 1.0);
    planter.translate(0, 0.3, 0);
    this.group.add(makeChunked(planter, new THREE.MeshStandardMaterial({ color: 0x8c8880, roughness: 0.9 }), planterMats));
    const shrub = leafCluster(rng, [
      [0, 0.95, 0, 0.45],
      [0.22, 0.85, 0.15, 0.32],
      [-0.2, 0.88, -0.1, 0.34],
    ]);
    this.group.add(makeChunked(shrub, new THREE.MeshStandardMaterial({ color: 0x4f7a3a, roughness: 0.85, flatShading: true, vertexColors: true }), planterMats));
    const bin = mergeAll([new THREE.CylinderGeometry(0.28, 0.25, 0.85, 10).translate(0, 0.43, 0), new THREE.CylinderGeometry(0.31, 0.31, 0.06, 10).translate(0, 0.88, 0)]);
    this.group.add(makeChunked(bin, new THREE.MeshStandardMaterial({ color: 0x2f3a33, roughness: 0.6, metalness: 0.4 }), binMats));
    // Loading-bay roller door: ribbed shutter in a frame, a yellow bumper either side
    const shutterGeo = new THREE.BoxGeometry(4.2, 4.0, 0.12).translate(0, 2.0, 0.06);
    this.group.add(makeChunked(shutterGeo, new THREE.MeshStandardMaterial({ color: 0x9aa3a8, roughness: 0.55, metalness: 0.5, map: shutterTexture() }), doorMats));
    const frame = mergeAll([
      new THREE.BoxGeometry(0.25, 4.3, 0.2).translate(-2.22, 2.15, 0.1),
      new THREE.BoxGeometry(0.25, 4.3, 0.2).translate(2.22, 2.15, 0.1),
      new THREE.BoxGeometry(4.7, 0.3, 0.2).translate(0, 4.15, 0.1),
    ]);
    this.group.add(makeChunked(frame, new THREE.MeshStandardMaterial({ color: 0x3a3d40, roughness: 0.7 }), doorMats));
    const bumpers = mergeAll([new THREE.BoxGeometry(0.35, 1.0, 0.35).translate(-2.6, 0.5, 0.25), new THREE.BoxGeometry(0.35, 1.0, 0.35).translate(2.6, 0.5, 0.25)]);
    this.group.add(makeChunked(bumpers, new THREE.MeshStandardMaterial({ color: 0xe0b020, roughness: 0.6 }), doorMats));
    const rchim = mergeAll([new THREE.BoxGeometry(0.7, 1.6, 0.55).translate(0, 0.8, 0), new THREE.BoxGeometry(0.82, 0.14, 0.67).translate(0, 1.6, 0), new THREE.CylinderGeometry(0.1, 0.1, 0.3, 6).translate(0.15, 1.82, 0)]);
    this.group.add(makeChunked(rchim, new THREE.MeshStandardMaterial({ color: 0x8e4a3a, roughness: 0.9 }), rchimMats, undefined, true));
    // Bus shelter, open towards local +z (the road): posts, roof, bench, glass back and side panels
    const stopFrame = mergeAll([
      new THREE.BoxGeometry(3.4, 0.1, 1.6).translate(0, 2.45, 0.1),
      new THREE.BoxGeometry(0.08, 2.45, 0.08).translate(-1.65, 1.22, -0.6),
      new THREE.BoxGeometry(0.08, 2.45, 0.08).translate(1.65, 1.22, -0.6),
      new THREE.BoxGeometry(0.08, 2.45, 0.08).translate(-1.65, 1.22, 0.6),
      new THREE.BoxGeometry(0.08, 2.45, 0.08).translate(1.65, 1.22, 0.6),
      new THREE.BoxGeometry(2.4, 0.07, 0.4).translate(0, 0.48, -0.35),
    ]);
    this.group.add(makeChunked(stopFrame, new THREE.MeshStandardMaterial({ color: 0x40464e, roughness: 0.5, metalness: 0.6 }), stopMats, undefined, true));
    const stopGlass = mergeAll([
      new THREE.BoxGeometry(3.3, 1.9, 0.03).translate(0, 1.25, -0.62),
      new THREE.BoxGeometry(0.03, 1.9, 1.1).translate(-1.65, 1.25, -0.05),
    ]);
    this.group.add(makeChunked(stopGlass, new THREE.MeshStandardMaterial({ color: 0x9fc4d8, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.35, depthWrite: false }), stopMats));
    const mailbox = mergeAll([new THREE.BoxGeometry(0.08, 1.0, 0.08).translate(0, 0.5, 0), new THREE.BoxGeometry(0.28, 0.26, 0.5).translate(0, 1.1, 0)]);
    this.group.add(makeChunked(mailbox, new THREE.MeshStandardMaterial({ color: 0x2b4b7a, roughness: 0.5, metalness: 0.3 }), mailMats));
  }

  setNight(night: number): void {
    this.lampHeadMat.emissiveIntensity = night * 4;
    this.poolMat.opacity = night * 0.55;
  }
}

/** Lumpy foliage blobs merged into one crown, with darker undersides. */
function leafCluster(rng: Rng, blobs: [number, number, number, number][]): THREE.BufferGeometry {
  const parts = blobs.map(([x, y, z, r]) => {
    const ico = new THREE.IcosahedronGeometry(r, 0);
    const g = ico.index ? ico.toNonIndexed() : ico;
    const pos = g.attributes.position!;
    // jitter shared vertices identically so the blob stays closed
    const seen = new Map<string, number>();
    for (let i = 0; i < pos.count; i++) {
      const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
      let k = seen.get(key);
      if (k === undefined) {
        k = 0.82 + rng.next() * 0.3;
        seen.set(key, k);
      }
      pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k * 0.85, pos.getZ(i) * k);
    }
    g.translate(x, y, z);
    return shadeY(g, 0.55, 1.1);
  });
  return mergeAll(parts);
}

/** Vertex colours from lo (bottom) to hi (top) of a geometry, as a fake ambient occlusion. */
function shadeY(g: THREE.BufferGeometry, lo: number, hi: number): THREE.BufferGeometry {
  if (g.index) g = g.toNonIndexed();
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  const pos = g.attributes.position!;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = (pos.getY(i) - bb.min.y) / Math.max(1e-3, bb.max.y - bb.min.y);
    const v = lo + (hi - lo) * t;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** A cast-iron cover: rim, concentric rings and a cross grip pattern. */
function manholeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#b8b8b8';
  g.fillRect(0, 0, 64, 64);
  g.strokeStyle = '#6a6a6a';
  g.lineWidth = 3;
  for (const r of [29, 20, 11]) {
    g.beginPath();
    g.arc(32, 32, r, 0, Math.PI * 2);
    g.stroke();
  }
  g.lineWidth = 1.5;
  for (let k = -24; k <= 24; k += 6) {
    g.beginPath();
    g.moveTo(32 + k, 6);
    g.lineTo(32 + k, 58);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Horizontal slats of a roller shutter. */
function shutterTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 64;
  const g = c.getContext('2d')!;
  for (let y = 0; y < 64; y += 4) {
    g.fillStyle = '#f2f2f2';
    g.fillRect(0, y, 8, 3);
    g.fillStyle = '#8a8a8a';
    g.fillRect(0, y + 3, 8, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, 3);
  return t;
}

/** Canvas stripes for awnings (white and light grey, tinted per instance). */
function stripeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 8;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 8; i++) {
    g.fillStyle = i % 2 ? '#ffffff' : '#9a968e';
    g.fillRect(i * 8, 0, 8, 8);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.repeat.set(3, 1);
  return t;
}

function radialTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.4, 'rgba(255,255,255,0.45)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  return t;
}

function ribbedTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  for (let x = 0; x < 64; x += 4) {
    g.fillStyle = x % 8 === 0 ? '#e8e8e8' : '#b8b8b8';
    g.fillRect(x, 0, 4, 64);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function helipadTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3a3c40';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#f2c21b';
  g.lineWidth = 10;
  g.beginPath();
  g.arc(128, 128, 110, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#ffffff';
  g.font = 'bold 150px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('H', 128, 136);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
