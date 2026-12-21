import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { BuildingBuilder, createBuildingMaterial, createFacadeAtlas, fillBlock, type BuildingUniforms, type ExtraProp } from './buildings';
import { generateCity, type CityData } from './cityGen';
import { buildStructures, type Structures } from './structures';
import { Boats } from './boats';
import { buildLandmarks, type Landmarks } from './landmarks';
import { Props } from './props';
import { buildRoadGeometries, canyonTrimesh, createRoadMaterial, type RoadUniforms } from './roads';
import { Terrain } from './terrain';

export const CHUNK = 200;
const OFFSET = 1600;
export const chunkKey = (x: number, z: number) => `${Math.floor((x + OFFSET) / CHUNK)},${Math.floor((z + OFFSET) / CHUNK)}`;

interface Chunk {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
}

/** Builds and owns the whole city: terrain, roads, blocks, buildings, props, landmarks, colliders. */
export class City {
  data: CityData;
  terrain: Terrain;
  group = new THREE.Group();
  chunks = new Map<string, Chunk>();
  props!: Props;
  landmarks!: Landmarks;
  structures!: Structures;
  boats!: Boats;
  roadUniforms: RoadUniforms = { uWet: { value: 0 }, uTime: { value: 0 } };
  buildingUniforms: BuildingUniforms = { uNight: { value: 0 }, uTime: { value: 0 }, uLitScale: { value: 1 } };
  roadMat!: THREE.MeshStandardMaterial;
  buildingMat!: THREE.MeshStandardMaterial;
  terrainChunks: THREE.Mesh[] = [];
  buildingCount = 0;
  drawDistance = 900;

  constructor() {
    this.data = generateCity();
    this.terrain = new Terrain(this.data);
  }

  private chunk(x: number, z: number): Chunk {
    const key = chunkKey(x, z);
    let c = this.chunks.get(key);
    if (!c) {
      const [i, j] = key.split(',').map(Number) as [number, number];
      c = { key, cx: i * CHUNK - OFFSET + CHUNK / 2, cz: j * CHUNK - OFFSET + CHUNK / 2, group: new THREE.Group() };
      c.group.name = 'chunk ' + key;
      this.group.add(c.group);
      this.chunks.set(key, c);
    }
    return c;
  }

  build(world: RAPIER.World, onProgress?: (p: number, label: string) => void): void {
    const city = this.data;
    onProgress?.(0.1, 'Terrain');
    // ---------- Terrain ----------
    this.terrain.createCollider(world);
    const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, map: groundDetailTexture() });
    this.terrainChunks = this.terrain.buildMeshes(16, terrainMat);
    for (const m of this.terrainChunks) this.group.add(m);

    // ---------- Roads ----------
    onProgress?.(0.3, 'Roads');
    this.roadMat = createRoadMaterial(this.roadUniforms);
    this.roadMat.polygonOffset = true;
    this.roadMat.polygonOffsetFactor = -2;
    this.roadMat.polygonOffsetUnits = -4;
    const roadGeos = buildRoadGeometries(city, chunkKey);
    for (const [key, g] of roadGeos) {
      const [i, j] = key.split(',').map(Number) as [number, number];
      const c = this.chunk(i * CHUNK - OFFSET + 1, j * CHUNK - OFFSET + 1);
      const mesh = new THREE.Mesh(g, this.roadMat);
      mesh.receiveShadow = true;
      c.group.add(mesh);
    }
    const ct = canyonTrimesh(city);
    world.createCollider(RAPIER.ColliderDesc.trimesh(ct.vertices, ct.indices).setFriction(1));
    // Flat city road collider: the terrain heightfield covers y=0, road surface is at +0.03 (negligible)

    // ---------- Blocks: sidewalk slabs + buildings ----------
    onProgress?.(0.5, 'Buildings');
    const atlas = createFacadeAtlas();
    this.buildingMat = createBuildingMaterial(atlas, this.buildingUniforms);
    const slabTex = sidewalkTexture();
    const slabMat = new THREE.MeshStandardMaterial({ map: slabTex, vertexColors: true, roughness: 0.9 });
    const builders = new Map<string, BuildingBuilder>();
    const slabs = new Map<string, { pos: number[]; col: number[]; uv: number[]; idx: number[] }>();
    const extras: ExtraProp[] = [];
    for (const b of city.blocks) {
      const key = chunkKey(b.cx, b.cz);
      let bb = builders.get(key);
      if (!bb) builders.set(key, (bb = new BuildingBuilder()));
      let sl = slabs.get(key);
      if (!sl) slabs.set(key, (sl = { pos: [], col: [], uv: [], idx: [] }));
      const color = b.kind === 'park' ? [0.36, 0.55, 0.3] : b.kind === 'plaza' ? [0.85, 0.74, 0.6] : b.kind === 'lot' ? [0.45, 0.45, 0.46] : [0.68, 0.66, 0.63];
      pushSlab(sl, b.poly, 0.15, color);
      // slab collider (convex hull)
      const pts: number[] = [];
      for (const p of b.poly) pts.push(p.x, 0, p.z, p.x, 0.15, p.z);
      const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      if (hull) world.createCollider(hull.setFriction(0.9));
      if (b.kind !== 'poi') fillBlock(b, bb, extras);
    }
    for (const [key, bb] of builders) {
      const g = bb.build();
      if (!g) continue;
      const [i, j] = key.split(',').map(Number) as [number, number];
      const c = this.chunk(i * CHUNK - OFFSET + 1, j * CHUNK - OFFSET + 1);
      const mesh = new THREE.Mesh(g, this.buildingMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      c.group.add(mesh);
      for (const box of bb.boxes) {
        const pts: number[] = [];
        for (const p of box.poly) pts.push(p.x, box.y0, p.z, p.x, box.y1, p.z);
        const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
        if (hull) world.createCollider(hull);
        this.buildingCount++;
      }
    }
    for (const [key, sl] of slabs) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(sl.pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(sl.col, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(sl.uv, 2));
      g.setIndex(sl.idx);
      g.computeVertexNormals();
      const [i, j] = key.split(',').map(Number) as [number, number];
      const c = this.chunk(i * CHUNK - OFFSET + 1, j * CHUNK - OFFSET + 1);
      const mesh = new THREE.Mesh(g, slabMat);
      mesh.receiveShadow = true;
      c.group.add(mesh);
    }

    // ---------- Props & landmarks ----------
    onProgress?.(0.75, 'Props');
    this.props = new Props(city, extras, (x, z) => this.terrain.heightAt(x, z));
    this.group.add(this.props.group);
    this.landmarks = buildLandmarks(city, world, (x, z) => this.terrain.heightAt(x, z));
    this.structures = buildStructures(city, world, (x, z) => this.terrain.heightAt(x, z));
    this.group.add(this.structures.group);
    this.boats = new Boats();
    this.group.add(this.boats.group);
    this.group.add(this.landmarks.group);
    onProgress?.(0.9, 'Ocean');
  }

  /** Show only chunks within draw distance of the camera. */
  updateVisibility(camPos: THREE.Vector3): void {
    const d2 = (this.drawDistance + CHUNK) ** 2;
    for (const c of this.chunks.values()) {
      const dx = c.cx - camPos.x;
      const dz = c.cz - camPos.z;
      c.group.visible = dx * dx + dz * dz < d2;
    }
  }

  update(t: number, night: number, wet: number, hour = 20): void {
    // fewer lit windows late at night
    this.buildingUniforms.uLitScale.value = hour > 23 || hour < 5 ? 0.45 : hour < 7 ? 0.7 : 1;
    this.roadUniforms.uTime.value = t;
    this.roadUniforms.uWet.value = wet;
    this.buildingUniforms.uTime.value = t;
    this.buildingUniforms.uNight.value = night;
    this.props.setNight(night);
    this.landmarks.update(t, night);
    this.structures.update(night);
    this.boats.update(t);
  }
}

const _slabCol = new THREE.Color();
function pushSlab(sl: { pos: number[]; col: number[]; uv: number[]; idx: number[] }, poly: { x: number; z: number }[], h: number, srgb: number[]): void {
  // authored colours are sRGB; vertex colours are linear
  _slabCol.setRGB(srgb[0]!, srgb[1]!, srgb[2]!, THREE.SRGBColorSpace);
  const color = [_slabCol.r, _slabCol.g, _slabCol.b];
  // top
  let base = sl.pos.length / 3;
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  const P = area > 0 ? [...poly].reverse() : poly;
  for (const p of P) {
    sl.pos.push(p.x, h, p.z);
    sl.col.push(...color);
    sl.uv.push(p.x * 0.25, p.z * 0.25);
  }
  sl.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  // kerb stones: a lighter 35 cm band along the edge, just above the slab top
  {
    const cx = P.reduce((s2, p) => s2 + p.x, 0) / P.length;
    const cz = P.reduce((s2, p) => s2 + p.z, 0) / P.length;
    const inner = P.map((p) => {
      const dx = cx - p.x;
      const dz = cz - p.z;
      const d = Math.hypot(dx, dz) || 1;
      const k = Math.min(0.5, 0.35 * Math.SQRT2) / d;
      return { x: p.x + dx * k, z: p.z + dz * k };
    });
    _slabCol.setRGB(0.8, 0.79, 0.76, THREE.SRGBColorSpace);
    for (let i = 0; i < P.length; i++) {
      const a = P[i]!;
      const b = P[(i + 1) % P.length]!;
      const ia = inner[i]!;
      const ib = inner[(i + 1) % P.length]!;
      base = sl.pos.length / 3;
      sl.pos.push(a.x, h + 0.006, a.z, b.x, h + 0.006, b.z, ib.x, h + 0.006, ib.z, ia.x, h + 0.006, ia.z);
      for (let k = 0; k < 4; k++) sl.col.push(_slabCol.r, _slabCol.g, _slabCol.b);
      const L = Math.hypot(b.x - a.x, b.z - a.z);
      sl.uv.push(0, 0, L * 0.5, 0, L * 0.5, 0.08, 0, 0.08);
      sl.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  // curb sides
  for (let i = 0; i < P.length; i++) {
    const a = P[i]!;
    const b = P[(i + 1) % P.length]!;
    base = sl.pos.length / 3;
    sl.pos.push(a.x, 0, a.z, b.x, 0, b.z, b.x, h, b.z, a.x, h, a.z);
    for (let k = 0; k < 4; k++) sl.col.push(0.45, 0.45, 0.43);
    sl.uv.push(0, 0, 1, 0, 1, 0.05, 0, 0.05);
    sl.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/** Greyscale detail (tufts, speckles, soft patches) multiplied over the terrain's vertex colours,
 * tiled every 6 m, so grass and sand aren't flat colour up close. Averages close to white. */
function groundDetailTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#eeeeee';
  g.fillRect(0, 0, S, S);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // soft light and dark patches (wrap around the edges so the tile is seamless)
  for (let k = 0; k < 40; k++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 10 + rnd() * 40;
    const v = rnd() < 0.5 ? 200 : 255;
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const grd = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        grd.addColorStop(0, `rgba(${v},${v},${v},0.35)`);
        grd.addColorStop(1, `rgba(${v},${v},${v},0)`);
        g.fillStyle = grd;
        g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
  // tufts: short strokes, darker and lighter than the base
  for (let k = 0; k < 2600; k++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const v = rnd() < 0.55 ? 170 + rnd() * 40 : 245 + rnd() * 10;
    g.strokeStyle = `rgb(${v},${v},${v})`;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (rnd() - 0.5) * 3, y - 2 - rnd() * 3);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function sidewalkTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#aeaaa2';
  g.fillRect(0, 0, 256, 256);
  const img = g.getImageData(0, 0, 256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 18;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(80,80,80,0.35)';
  g.lineWidth = 2;
  for (let k = 0; k <= 256; k += 64) {
    g.beginPath();
    g.moveTo(k, 0);
    g.lineTo(k, 256);
    g.stroke();
    g.beginPath();
    g.moveTo(0, k);
    g.lineTo(256, k);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Physics-only city (no rendering, no DOM): used by headless tests of AI and traffic. */
export function buildPhysicsOnly(world: RAPIER.World): { data: CityData; terrain: Terrain } {
  const data = generateCity();
  const terrain = new Terrain(data);
  terrain.createCollider(world);
  const ct = canyonTrimesh(data);
  world.createCollider(RAPIER.ColliderDesc.trimesh(ct.vertices, ct.indices));
  const bb = new BuildingBuilder();
  const extras: ExtraProp[] = [];
  for (const b of data.blocks) {
    const pts: number[] = [];
    for (const p of b.poly) pts.push(p.x, 0, p.z, p.x, 0.15, p.z);
    const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
    if (hull) world.createCollider(hull);
    if (b.kind !== 'poi') fillBlock(b, bb, extras);
  }
  for (const box of bb.boxes) {
    const pts: number[] = [];
    for (const p of box.poly) pts.push(p.x, box.y0, p.z, p.x, box.y1, p.z);
    const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
    if (hull) world.createCollider(hull);
  }
  return { data, terrain };
}
