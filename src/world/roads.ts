import * as THREE from 'three';
import type { CityData, RoadEdge, RoadNode } from './cityGen';

/**
 * Road surface meshes. Each edge becomes a ribbon (trimmed at both ends), each intersection a patch.
 * Lane markings, crosswalks and stop lines are drawn procedurally in the fragment shader from per-vertex
 * attributes, so one material covers every road type.
 */
export const ROAD_Y = 0.03;

const FLAG_CROSS_START = 1;
const FLAG_CROSS_END = 2;
const FLAG_HIGHWAY = 4;
const FLAG_CANYON = 8;
const FLAG_NARROW = 16;

export interface RoadUniforms {
  uWet: { value: number };
  uTime: { value: number };
}

export function nodeRadius(city: CityData, n: RoadNode): number {
  let r = 0;
  let deg = 0;
  for (const id of n.edges) {
    const e = city.edges[id]!;
    if (e.removed) continue;
    deg++;
    r = Math.max(r, e.width / 2);
  }
  if (deg <= 1) return 0;
  if (n.roundabout) return r + 4.5; // a bigger paved circle around the island
  if (n.gx < 0) return deg > 2 ? r + 1 : 0;
  return deg === 2 && isStraight(city, n) ? 0 : r + 1.5;
}

function isStraight(city: CityData, n: RoadNode): boolean {
  const dirs = n.edges
    .map((id) => city.edges[id]!)
    .filter((e) => !e.removed)
    .map((e) => {
      const p = e.a === n.id ? e.points[1]! : e.points[e.points.length - 2]!;
      return Math.atan2(p.x - n.x, p.z - n.z);
    });
  if (dirs.length !== 2) return false;
  let d = Math.abs(dirs[0]! - dirs[1]!) % (Math.PI * 2);
  if (d > Math.PI) d = Math.PI * 2 - d;
  return Math.abs(d - Math.PI) < 0.2;
}

/** Trim a polyline by `startTrim` metres at the start and `endTrim` at the end. */
export function trimPolyline(pts: { x: number; y: number; z: number }[], startTrim: number, endTrim: number) {
  const out: { x: number; y: number; z: number; s: number }[] = [];
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z));
  const total = cum[cum.length - 1]!;
  const s0 = Math.min(startTrim, total * 0.45);
  const s1 = Math.max(total - endTrim, total * 0.55);
  const at = (s: number) => {
    let i = 1;
    while (i < cum.length - 1 && cum[i]! < s) i++;
    const t = (s - cum[i - 1]!) / Math.max(1e-6, cum[i]! - cum[i - 1]!);
    const a = pts[i - 1]!;
    const b = pts[i]!;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, s };
  };
  out.push(at(s0));
  for (let i = 1; i < pts.length - 1; i++) if (cum[i]! > s0 && cum[i]! < s1) out.push({ ...pts[i]!, s: cum[i]! });
  out.push(at(s1));
  return { pts: out, total, s0, s1 };
}

interface Buf {
  pos: number[];
  uv: number[];
  road: number[];
  idx: number[];
}

function pushRibbon(buf: Buf, e: RoadEdge, city: CityData, ra: number, rb: number) {
  const { pts, s0 } = trimPolyline(e.points, ra, rb);
  const hw = e.width / 2;
  const na = city.nodes[e.a]!;
  const nb = city.nodes[e.b]!;
  let flags = 0;
  if (ra > 0 && (na.light || na.district === 'downtown')) flags |= FLAG_CROSS_START;
  if (rb > 0 && (nb.light || nb.district === 'downtown')) flags |= FLAG_CROSS_END;
  if (e.kind === 'highway') flags |= FLAG_HIGHWAY;
  if (e.kind === 'canyon') flags |= FLAG_CANYON;
  if (e.laneWidth < 3.5) flags |= FLAG_NARROW;
  const len = pts[pts.length - 1]!.s - pts[0]!.s;
  const base = buf.pos.length / 3;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const prev = pts[Math.max(0, i - 1)]!;
    const next = pts[Math.min(pts.length - 1, i + 1)]!;
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const L = Math.hypot(tx, tz) || 1;
    tx /= L;
    tz /= L;
    // right = (-tz, tx)
    const rx = -tz;
    const rz = tx;
    const y = p.y + ROAD_Y;
    buf.pos.push(p.x - rx * hw, y, p.z - rz * hw, p.x + rx * hw, y, p.z + rz * hw);
    const v = p.s - s0;
    buf.uv.push(0, v, 1, v);
    buf.road.push(e.lanes, e.width, len, flags, e.lanes, e.width, len, flags);
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const a = base + i * 2;
    buf.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
}

function pushJunction(buf: Buf, n: RoadNode, city: CityData, r: number) {
  // Polygon from the trimmed edge ends, fan-triangulated around the node centre.
  const corners: { x: number; z: number; ang: number }[] = [];
  for (const id of n.edges) {
    const e = city.edges[id]!;
    if (e.removed) continue;
    const fromA = e.a === n.id;
    const p1 = fromA ? e.points[1]! : e.points[e.points.length - 2]!;
    let dx = p1.x - n.x;
    let dz = p1.z - n.z;
    const L = Math.hypot(dx, dz) || 1;
    dx /= L;
    dz /= L;
    const cx = n.x + dx * r;
    const cz = n.z + dz * r;
    const hw = e.width / 2;
    for (const s of [-1, 1]) {
      const x = cx + -dz * hw * s;
      const z = cz + dx * hw * s;
      corners.push({ x, z, ang: Math.atan2(x - n.x, z - n.z) });
    }
  }
  if (corners.length < 3) return;
  corners.sort((a, b) => a.ang - b.ang);
  const base = buf.pos.length / 3;
  const y = n.y + ROAD_Y + 0.004;
  buf.pos.push(n.x, y, n.z);
  buf.uv.push(0.5, 0);
  buf.road.push(0, 1, 1, 0);
  for (const c of corners) {
    buf.pos.push(c.x, y, c.z);
    buf.uv.push(0.5, 0);
    buf.road.push(0, 1, 1, 0);
  }
  for (let i = 0; i < corners.length; i++) {
    const a = base + 1 + i;
    const b = base + 1 + ((i + 1) % corners.length);
    buf.idx.push(base, a, b);
  }
}

export function asphaltTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3b3d40';
  g.fillRect(0, 0, 512, 512);
  const img = g.getImageData(0, 0, 512, 512);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 26;
    img.data[i] = Math.max(0, img.data[i]! + n);
    img.data[i + 1] = Math.max(0, img.data[i + 1]! + n);
    img.data[i + 2] = Math.max(0, img.data[i + 2]! + n);
  }
  g.putImageData(img, 0, 0);
  // Patches and cracks
  for (let i = 0; i < 18; i++) {
    g.fillStyle = `rgba(${Math.random() > 0.5 ? '20,20,22' : '80,80,84'},0.12)`;
    g.beginPath();
    g.ellipse(Math.random() * 512, Math.random() * 512, 20 + Math.random() * 60, 10 + Math.random() * 30, Math.random() * 3, 0, Math.PI * 2);
    g.fill();
  }
  g.strokeStyle = 'rgba(15,15,15,0.35)';
  for (let i = 0; i < 12; i++) {
    g.lineWidth = 1 + Math.random();
    g.beginPath();
    let x = Math.random() * 512;
    let y = Math.random() * 512;
    g.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      x += (Math.random() - 0.5) * 50;
      y += (Math.random() - 0.5) * 50;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function createRoadMaterial(uniforms: RoadUniforms): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ map: asphaltTexture(), roughness: 0.88, metalness: 0.0 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWet = uniforms.uWet;
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         attribute vec4 aRoad;
         varying vec4 vRoad;
         varying vec2 vRoadUv;
         varying vec3 vWorldP;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
         vRoad = aRoad;
         vRoadUv = uv;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uWet;
         uniform float uTime;
         varying vec4 vRoad;
         varying vec2 vRoadUv;
         varying vec3 vWorldP;
         float rHash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
         float rNoise(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
           return mix(mix(rHash(i),rHash(i+vec2(1,0)),f.x), mix(rHash(i+vec2(0,1)),rHash(i+vec2(1,1)),f.x), f.y); }
         float lineMask(float x, float c, float w){ float aa = fwidth(x) * 1.2; return 1.0 - smoothstep(w*0.5 - aa, w*0.5 + aa, abs(x - c)); }
         float gMark = 0.0;
         float gPuddle = 0.0;`,
      )
      .replace(
        '#include <map_fragment>',
        `vec4 sampledDiffuseColor = texture2D(map, vWorldP.xz * 0.11);
         // integer attributes wobble slightly when interpolated: snap them
         float lanes = floor(vRoad.x + 0.5); float width = vRoad.y; float len = vRoad.z; float flags = floor(vRoad.w + 0.5);
         float xm = (vRoadUv.x - 0.5) * width; // metres across, + = right of travel
         float v = vRoadUv.y;
         vec3 markWhite = vec3(0.92); vec3 markYellow = vec3(0.95, 0.72, 0.12);
         vec3 col = sampledDiffuseColor.rgb;
         if (lanes > 0.5) {
           bool highway = mod(floor(flags / 4.0), 2.0) > 0.5;
           bool canyon = mod(floor(flags / 8.0), 2.0) > 0.5;
           bool narrow = mod(floor(flags / 16.0), 2.0) > 0.5;
           float median = lanes >= 2.0 ? 0.8 : 0.0;
           float laneW = (width - median) / (2.0 * lanes);
           // tyre wear in lane centres
           float lanePos = fract((abs(xm) - median * 0.5) / laneW);
           col *= 1.0 - 0.07 * (1.0 - smoothstep(0.08, 0.2, abs(lanePos - 0.3))) - 0.07 * (1.0 - smoothstep(0.08, 0.2, abs(lanePos - 0.7)));
           float dash = step(fract(v / 9.0), 0.36);
           float m = 0.0; vec3 mc = markWhite;
           // centre line
           if (lanes >= 2.0 || canyon) {
             float y = lineMask(xm, -0.2, 0.12) + lineMask(xm, 0.2, 0.12);
             if (y > 0.0) { m = y; mc = markYellow; }
           } else if (!narrow) {
             float y = lineMask(xm, 0.0, 0.12) * step(fract(v / 6.0), 0.5);
             if (y > 0.0) { m = y; mc = markYellow; }
           } else {
             m = max(m, lineMask(xm, 0.0, 0.1) * step(fract(v / 4.0), 0.4) * 0.8);
           }
           // lane dividers
           for (float k = 1.0; k < 3.0; k += 1.0) {
             if (k < lanes) {
               float off = median * 0.5 + k * laneW;
               m = max(m, (lineMask(xm, off, 0.13) + lineMask(xm, -off, 0.13)) * dash);
             }
           }
           // edge lines
           if (!narrow) m = max(m, lineMask(abs(xm), width * 0.5 - 0.3, highway ? 0.2 : 0.14));
           // crosswalks + stop lines
           float dStart = v; float dEnd = len - v;
           bool cs = mod(flags, 2.0) > 0.5; bool ce = mod(floor(flags / 2.0), 2.0) > 0.5;
           if ((cs && dStart < 3.6 && dStart > 0.5) || (ce && dEnd < 3.6 && dEnd > 0.5)) {
             float stripe = step(fract(xm / 1.1), 0.55) * step(abs(xm), width * 0.5 - 0.4);
             m = max(m, stripe); mc = markWhite;
           }
           if (ce && dEnd > 4.2 && dEnd < 4.75 && xm > 0.0) { m = max(m, 1.0); mc = markWhite; }
           if (cs && dStart > 4.2 && dStart < 4.75 && xm < 0.0) { m = max(m, 1.0); mc = markWhite; }
           m *= 0.75 + 0.25 * rNoise(vWorldP.xz * 3.0); // worn paint
           col = mix(col, mc, clamp(m, 0.0, 1.0));
           gMark = m;
         }
         // Wet look: darker, puddles
         float puddle = smoothstep(0.55, 0.75, rNoise(vWorldP.xz * 0.08) * 0.7 + rNoise(vWorldP.xz * 0.5) * 0.3);
         gPuddle = puddle * uWet;
         col *= 1.0 - uWet * 0.35 - gPuddle * 0.25;
         diffuseColor.rgb *= col;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         roughnessFactor = mix(roughnessFactor, 0.6, gMark * 0.5);
         roughnessFactor = mix(roughnessFactor, 0.28, uWet);
         roughnessFactor = mix(roughnessFactor, 0.03, gPuddle);`,
      );
  };
  return mat;
}

/**
 * Build road meshes grouped into chunks. Returns geometries keyed by chunk id.
 */
export function buildRoadGeometries(city: CityData, chunkOf: (x: number, z: number) => string): Map<string, THREE.BufferGeometry> {
  const radii = city.nodes.map((n) => nodeRadius(city, n));
  const bufs = new Map<string, Buf>();
  const get = (k: string) => {
    let b = bufs.get(k);
    if (!b) bufs.set(k, (b = { pos: [], uv: [], road: [], idx: [] }));
    return b;
  };
  for (const e of city.edges) {
    if (e.removed) continue;
    const mid = e.points[Math.floor(e.points.length / 2)]!;
    if (e.kind === 'canyon') {
      // Canyon edges are long: split into ~80 m pieces for culling
      const step = 14;
      for (let i = 0; i < e.points.length - 1; i += step) {
        const sub = e.points.slice(i, Math.min(e.points.length, i + step + 1));
        const fake: RoadEdge = { ...e, points: sub };
        const startR = i === 0 ? radii[e.a]! : 0;
        const endR = i + step >= e.points.length - 1 ? radii[e.b]! : 0;
        const m = sub[Math.floor(sub.length / 2)]!;
        pushRibbon(get(chunkOf(m.x, m.z)), fake, city, startR, endR);
      }
      continue;
    }
    pushRibbon(get(chunkOf(mid.x, mid.z)), e, city, radii[e.a]!, radii[e.b]!);
  }
  for (const n of city.nodes) {
    const r = radii[n.id]!;
    if (r > 0) pushJunction(get(chunkOf(n.x, n.z)), n, city, r);
  }
  const out = new Map<string, THREE.BufferGeometry>();
  for (const [k, b] of bufs) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    g.setAttribute('aRoad', new THREE.Float32BufferAttribute(b.road, 4));
    g.setIndex(b.idx);
    g.computeVertexNormals();
    out.set(k, g);
  }
  return out;
}

/** Canyon road collider geometry (trimesh): road surface plus a little shoulder. */
export function canyonTrimesh(city: CityData): { vertices: Float32Array; indices: Uint32Array } {
  const verts: number[] = [];
  const idx: number[] = [];
  for (const e of city.edges) {
    if (e.kind !== 'canyon' || e.removed) continue;
    const hw = e.width / 2 + 2.5;
    const base = verts.length / 3;
    const pts = e.points;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)]!;
      const next = pts[Math.min(pts.length - 1, i + 1)]!;
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const L = Math.hypot(tx, tz) || 1;
      tx /= L;
      tz /= L;
      const p = pts[i]!;
      verts.push(p.x + tz * hw, p.y + ROAD_Y - 0.01, p.z - tx * hw, p.x - tz * hw, p.y + ROAD_Y - 0.01, p.z + tx * hw);
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = base + i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  return { vertices: new Float32Array(verts), indices: new Uint32Array(idx) };
}
