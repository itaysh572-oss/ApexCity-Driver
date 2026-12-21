import { Rng } from '../core/rng';
import { districtAt, type DistrictId } from '../data/districts';

/**
 * Seeded city generator. Produces the road graph and building blocks that every other system
 * (meshes, colliders, minimap, GPS, traffic, racers, police) shares.
 *
 * Coordinates: x = east, z = south (ocean side), y = up. The city spans roughly 2.6 km x 2.6 km.
 */
export const CITY_SEED = 20261220;
export const CITY_HALF = 1300;
export const BEACH_Z = 790; // sand starts here
export const WATER_Z = 880; // shoreline
export const CANYON_TOP = { x: 90, z: -1170 };

export type RoadKind = 'street' | 'avenue' | 'highway' | 'canyon' | 'alley' | 'boulevard';

export interface RoadNode {
  id: number;
  x: number;
  y: number;
  z: number;
  edges: number[];
  light: boolean; // has traffic lights
  /** Roundabout: island radius and the radius cars circulate at (metres). */
  roundabout?: { island: number; ring: number };
  district: DistrictId;
  gx: number; // grid indices (-1 for non-grid nodes)
  gz: number;
}

export interface P3 {
  x: number;
  y: number;
  z: number;
}

export interface RoadEdge {
  id: number;
  a: number;
  b: number;
  lanes: number; // per direction
  laneWidth: number;
  width: number; // total paved width
  kind: RoadKind;
  points: P3[]; // polyline from a to b
  length: number;
  speedLimit: number; // m/s
  name: string;
  removed?: boolean;
}

export interface Block {
  id: number;
  poly: { x: number; z: number }[]; // inset polygon (sidewalk outer edge), CCW-ish quad
  district: DistrictId;
  seed: number;
  kind: 'buildings' | 'park' | 'plaza' | 'poi' | 'lot';
  poi?: string;
  cx: number;
  cz: number;
}

export interface Poi {
  id: string;
  name: string;
  kind: 'safehouse' | 'dealer' | 'tuning' | 'spray' | 'chop' | 'meetup' | 'viewpoint' | 'landmark';
  x: number;
  z: number;
  y: number;
  yaw: number;
}

export interface CityData {
  nodes: RoadNode[];
  edges: RoadEdge[];
  blocks: Block[];
  pois: Poi[];
  xs: number[];
  zs: number[];
  airstrip: { x0: number; x1: number; z0: number; z1: number };
  spawn: { x: number; z: number; yaw: number };
}

const LANE_W = 3.6;

function stepX(x: number): number {
  if (Math.abs(x) < 380) return 105;
  if (x > 430) return 165;
  if (x < -400) return 92;
  return 120;
}
function stepZ(z: number): number {
  if (z > -380 && z < 300) return 105;
  return 125;
}

const STREET_NAMES = [
  'Neon', 'Harbor', 'Palm', 'Cedar', 'Vesper', 'Marlowe', 'Quarry', 'Signal', 'Juniper', 'Atlas', 'Copper', 'Lantern',
  'Mercer', 'Solace', 'Orchid', 'Granite', 'Ember', 'Halcyon', 'Pike', 'Rook', 'Sable', 'Tidal', 'Vale', 'Wren',
  'Ashby', 'Beacon', 'Cobalt', 'Delta', 'Elgin', 'Foundry', 'Gable', 'Hollis',
];

export function generateCity(seed = CITY_SEED): CityData {
  const rng = new Rng(seed);
  const xs: number[] = [];
  for (let x = -1240; x <= 1240; x += stepX(x)) xs.push(Math.round(x));
  const zs: number[] = [];
  for (let z = -760; z <= 640; z += stepZ(z)) zs.push(Math.round(z));
  zs.push(720); // Sunset Boulevard along the beach

  const airstrip = { x0: 830, x1: 1010, z0: -650, z1: 300 };
  const nodes: RoadNode[] = [];
  const grid = new Map<string, number>();
  const key = (i: number, j: number) => i + ',' + j;

  const nodeAllowed = (x: number, z: number) => {
    if (x > airstrip.x0 - 10 && x < airstrip.x1 + 10 && z > airstrip.z0 - 10 && z < airstrip.z1 + 10) return false;
    if (z >= 720 && x < -420) return false; // docks
    if (z >= 720 && x > 1150) return false;
    return true;
  };

  for (let j = 0; j < zs.length; j++) {
    for (let i = 0; i < xs.length; i++) {
      let x = xs[i]!;
      let z = zs[j]!;
      if (!nodeAllowed(x, z)) continue;
      const d = districtAt(x, z);
      const edge = i === 0 || j === 0 || i === xs.length - 1 || j === zs.length - 1;
      if (!edge && d === 'oldtown') {
        x += rng.range(-13, 13);
        z += rng.range(-13, 13);
      } else if (!edge && d === 'beach' && z < 700) {
        x += rng.range(-4, 4);
      }
      const id = nodes.length;
      nodes.push({ id, x, y: 0, z, edges: [], light: false, district: d, gx: i, gz: j });
      grid.set(key(i, j), id);
    }
  }

  // Ring expressway lines
  const nearest = (arr: number[], v: number) => arr.reduce((b, a, idx) => (Math.abs(a - v) < Math.abs(arr[b]! - v) ? idx : b), 0);
  const ringX0 = nearest(xs, -640);
  const ringX1 = nearest(xs, 640);
  const ringZ0 = nearest(zs, -600);
  const ringZ1 = nearest(zs, 450);
  const centralX = nearest(xs, 0);
  const centralZ = nearest(zs, 0);

  const edges: RoadEdge[] = [];
  const addEdge = (a: number, b: number, kind: RoadKind, lanes: number, laneWidth: number, name: string, points?: P3[]) => {
    const na = nodes[a]!;
    const nb = nodes[b]!;
    const pts = points ?? [
      { x: na.x, y: na.y, z: na.z },
      { x: nb.x, y: nb.y, z: nb.z },
    ];
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k]!.x - pts[k - 1]!.x, pts[k]!.y - pts[k - 1]!.y, pts[k]!.z - pts[k - 1]!.z);
    const width = lanes * 2 * laneWidth + (lanes >= 2 ? 0.8 : 0);
    const speed = { street: 14, avenue: 17, highway: 27, canyon: 22, alley: 9, boulevard: 16 }[kind];
    const e: RoadEdge = { id: edges.length, a, b, lanes, laneWidth, width, kind, points: pts, length: len, speedLimit: speed, name };
    edges.push(e);
    na.edges.push(e.id);
    nb.edges.push(e.id);
    return e;
  };

  const classify = (horizontal: boolean, line: number, i0: number): { kind: RoadKind; lanes: number; lw: number; name: string } => {
    const ax = horizontal ? xs[i0]! : xs[line]!;
    const az = horizontal ? zs[line]! : zs[i0]!;
    const d = districtAt(ax, az);
    const inRingSpan = (v: number, lo: number, hi: number) => v >= lo && v < hi;
    if (horizontal) {
      if ((line === ringZ0 || line === ringZ1) && inRingSpan(i0, ringX0, ringX1)) return { kind: 'highway', lanes: 3, lw: LANE_W, name: 'Ring Expressway' };
      if (zs[line] === 720) return { kind: 'boulevard', lanes: 2, lw: LANE_W, name: 'Sunset Boulevard' };
      if (line === centralZ) return { kind: 'avenue', lanes: 2, lw: LANE_W, name: 'Central Avenue' };
      if (d === 'downtown' && line % 2 === 0) return { kind: 'avenue', lanes: 2, lw: LANE_W, name: STREET_NAMES[line % STREET_NAMES.length] + ' Avenue' };
    } else {
      if ((line === ringX0 || line === ringX1) && inRingSpan(i0, ringZ0, ringZ1)) return { kind: 'highway', lanes: 3, lw: LANE_W, name: 'Ring Expressway' };
      if (line === centralX) return { kind: 'avenue', lanes: 2, lw: LANE_W, name: 'Apex Avenue' };
      if (d === 'downtown' && line % 2 === 1) return { kind: 'avenue', lanes: 2, lw: LANE_W, name: STREET_NAMES[(line + 7) % STREET_NAMES.length] + ' Avenue' };
    }
    if (d === 'oldtown') return { kind: 'street', lanes: 1, lw: 3.3, name: STREET_NAMES[(line * 3 + (horizontal ? 1 : 2)) % STREET_NAMES.length] + ' Lane' };
    return { kind: 'street', lanes: 1, lw: LANE_W, name: STREET_NAMES[(line * 5 + (horizontal ? 3 : 0)) % STREET_NAMES.length] + ' Street' };
  };

  // Grid edges
  for (let j = 0; j < zs.length; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      const a = grid.get(key(i, j));
      const b = grid.get(key(i + 1, j));
      if (a === undefined || b === undefined) continue;
      const c = classify(true, j, i);
      addEdge(a, b, c.kind, c.lanes, c.lw, c.name);
    }
  }
  for (let i = 0; i < xs.length; i++) {
    for (let j = 0; j < zs.length - 1; j++) {
      const a = grid.get(key(i, j));
      const b = grid.get(key(i, j + 1));
      if (a === undefined || b === undefined) continue;
      const c = classify(false, i, j);
      addEdge(a, b, c.kind, c.lanes, c.lw, c.name);
    }
  }

  // Remove some edges for variety (bigger blocks, twisty old town), keeping the graph connected.
  const removeChance: Partial<Record<DistrictId, number>> = { oldtown: 0.2, harbor: 0.28, industrial: 0.22, beach: 0.1 };
  for (const e of edges) {
    if (e.kind !== 'street') continue;
    const na = nodes[e.a]!;
    const nb = nodes[e.b]!;
    const d = districtAt((na.x + nb.x) / 2, (na.z + nb.z) / 2);
    const p = removeChance[d] ?? 0;
    if (!rng.chance(p)) continue;
    if (na.edges.length <= 2 || nb.edges.length <= 2) continue;
    e.removed = true;
    if (!isConnected(nodes, edges)) e.removed = false;
  }

  // Canyon road (touge) up into the hills, two edges meeting at the viewpoint.
  const north = 0;
  const startI = nearest(xs, -260);
  const endI = nearest(xs, 470);
  const sId = grid.get(key(startI, north))!;
  const eId = grid.get(key(endI, north))!;
  const topId = nodes.length;
  nodes.push({ id: topId, x: CANYON_TOP.x, y: 96, z: CANYON_TOP.z, edges: [], light: false, district: 'hills', gx: -1, gz: -1 });
  const s = nodes[sId]!;
  const en = nodes[eId]!;
  const up: P3[] = catmull([
    { x: s.x, y: 0, z: s.z },
    { x: s.x - 30, y: 4, z: s.z - 70 },
    { x: s.x - 10, y: 14, z: s.z - 150 },
    { x: s.x + 120, y: 26, z: s.z - 200 }, // sweeper
    { x: s.x + 60, y: 38, z: s.z - 250 },
    { x: s.x - 120, y: 50, z: s.z - 285 }, // hairpin
    { x: s.x - 60, y: 60, z: s.z - 330 },
    { x: s.x + 140, y: 72, z: s.z - 350 },
    { x: s.x + 200, y: 84, z: s.z - 390 },
    { x: CANYON_TOP.x - 30, y: 94, z: CANYON_TOP.z + 20 },
    { x: CANYON_TOP.x, y: 96, z: CANYON_TOP.z },
  ], 6);
  const down: P3[] = catmull([
    { x: CANYON_TOP.x, y: 96, z: CANYON_TOP.z },
    { x: CANYON_TOP.x + 60, y: 93, z: CANYON_TOP.z - 10 },
    { x: CANYON_TOP.x + 220, y: 82, z: CANYON_TOP.z + 20 },
    { x: CANYON_TOP.x + 300, y: 72, z: CANYON_TOP.z + 90 }, // hairpin
    { x: CANYON_TOP.x + 170, y: 62, z: CANYON_TOP.z + 140 },
    { x: CANYON_TOP.x + 150, y: 52, z: CANYON_TOP.z + 210 },
    { x: CANYON_TOP.x + 330, y: 40, z: CANYON_TOP.z + 250 }, // hairpin
    { x: en.x + 60, y: 26, z: en.z - 200 },
    { x: en.x - 40, y: 14, z: en.z - 140 },
    { x: en.x + 10, y: 4, z: en.z - 60 },
    { x: en.x, y: 0, z: en.z },
  ], 6);
  addEdge(sId, topId, 'canyon', 1, 3.8, 'Apex Canyon Road', up);
  addEdge(topId, eId, 'canyon', 1, 3.8, 'Apex Canyon Road', down);

  // Traffic lights at busy intersections
  for (const n of nodes) {
    const deg = n.edges.filter((id) => !edges[id]!.removed).length;
    if (deg < 3 || n.gx < 0) continue;
    const kinds = n.edges.map((id) => edges[id]!.kind);
    const major = kinds.some((k) => k === 'avenue' || k === 'boulevard' || k === 'highway');
    n.light = major || (n.district === 'downtown') || (deg === 4 && rng.chance(0.35));
  }

  // One roundabout: the four-way crossing on Central Avenue in Old Town (no traffic lights there)
  {
    let best: RoadNode | null = null;
    let bd = Infinity;
    for (const n of nodes) {
      const es = n.edges.map((id) => edges[id]!).filter((e) => !e.removed);
      if (es.length !== 4 || n.gx < 0 || n.district !== 'oldtown') continue;
      if (es.some((e) => e.kind === 'highway' || e.kind === 'canyon')) continue;
      if (es.filter((e) => e.kind === 'avenue').length < 2) continue;
      const d = Math.hypot(n.x + 956, n.z + 56);
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    if (best) {
      best.roundabout = { island: 4.6, ring: 7.8 };
      best.light = false;
    }
  }

  // Blocks
  const blocks: Block[] = [];
  const edgeBetween = (a: number, b: number) => {
    for (const id of nodes[a]!.edges) {
      const e = edges[id]!;
      if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) return e;
    }
    return undefined;
  };
  for (let j = 0; j < zs.length - 1; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      const ids = [grid.get(key(i, j)), grid.get(key(i + 1, j)), grid.get(key(i + 1, j + 1)), grid.get(key(i, j + 1))];
      if (ids.some((v) => v === undefined)) continue;
      const corners = ids.map((id) => nodes[id!]!);
      const halfW: number[] = [];
      for (let k = 0; k < 4; k++) {
        const e = edgeBetween(ids[k]!, ids[(k + 1) % 4]!);
        halfW.push(e && !e.removed ? e.width / 2 + 3.2 : 1.5);
      }
      const poly = insetQuad(corners.map((c) => ({ x: c.x, z: c.z })), halfW);
      if (!poly) continue;
      const cx = poly.reduce((s2, p) => s2 + p.x, 0) / 4;
      const cz = poly.reduce((s2, p) => s2 + p.z, 0) / 4;
      const d = districtAt(cx, cz);
      let kind: Block['kind'] = 'buildings';
      const r = rng.next();
      if (d === 'oldtown' && r < 0.12) kind = 'plaza';
      else if ((d === 'downtown' || d === 'beach') && r < 0.08) kind = 'park';
      else if (d === 'harbor' && r < 0.25) kind = 'lot';
      blocks.push({ id: blocks.length, poly, district: d, seed: Math.floor(rng.next() * 1e9), kind, cx, cz });
    }
  }

  // Points of interest, placed at blocks near chosen spots (block becomes a special lot)
  const pois: Poi[] = [];
  const claim = (id: string, name: string, kind: Poi['kind'], x: number, z: number) => {
    let best: Block | null = null;
    let bd = Infinity;
    for (const b of blocks) {
      if (b.kind === 'poi') continue;
      const dd = Math.hypot(b.cx - x, b.cz - z);
      if (dd < bd) {
        bd = dd;
        best = b;
      }
    }
    if (!best) return;
    best.kind = 'poi';
    best.poi = id;
    // Find the nearest road edge to face it
    let yaw = 0;
    let bestD = Infinity;
    for (const e of edges) {
      if (e.removed || e.kind === 'canyon') continue;
      const p0 = e.points[0]!;
      const p1 = e.points[e.points.length - 1]!;
      const mx = (p0.x + p1.x) / 2;
      const mz = (p0.z + p1.z) / 2;
      const dd = Math.hypot(mx - best.cx, mz - best.cz);
      if (dd < bestD) {
        bestD = dd;
        yaw = Math.atan2(mx - best.cx, mz - best.cz);
      }
    }
    pois.push({ id, name, kind, x: best.cx, z: best.cz, y: 0.15, yaw });
  };
  claim('safehouse_oldtown', 'Old Town Safehouse', 'safehouse', -560, -160);
  claim('dealer', 'Apex Motors', 'dealer', 120, 110);
  claim('tuning', "Dex's Garage", 'tuning', -760, 380);
  claim('spray', 'Spray-N-Go', 'spray', 560, -320);
  claim('chop', 'Harbor Chop Shop', 'chop', -1000, 560);
  claim('safehouse_beach', 'Beach Safehouse', 'safehouse', 820, 620);
  claim('meet_harbor', 'Harbor Meetup', 'meetup', -820, 650);
  claim('stadium', 'Apex Stadium', 'landmark', 650, 120);
  pois.push({ id: 'meet_view', name: 'Canyon Viewpoint', kind: 'viewpoint', x: CANYON_TOP.x, z: CANYON_TOP.z, y: 96, yaw: 0 });
  pois.push({ id: 'meet_airstrip', name: 'Airstrip Meetup', kind: 'meetup', x: (airstrip.x0 + airstrip.x1) / 2, z: -180, y: 0.05, yaw: Math.PI });
  // The Spire: tallest tower in the most central downtown block
  let spire: Block | null = null;
  let sd = Infinity;
  for (const b of blocks) {
    if (b.district !== 'downtown' || b.kind !== 'buildings') continue;
    const dd = Math.hypot(b.cx - 0, b.cz + 60);
    if (dd < sd) {
      sd = dd;
      spire = b;
    }
  }
  if (spire) {
    spire.kind = 'poi';
    spire.poi = 'spire';
    pois.push({ id: 'spire', name: 'The Spire', kind: 'landmark', x: spire.cx, z: spire.cz, y: 0, yaw: 0 });
  }

  const safe = pois.find((p) => p.id === 'safehouse_oldtown')!;
  // Spawn on the road in front of the safehouse
  const spawnPoint = nearestRoadPoint(nodes, edges, safe.x + Math.sin(safe.yaw) * 30, safe.z + Math.cos(safe.yaw) * 30);
  return { nodes, edges, blocks, pois, xs, zs, airstrip, spawn: spawnPoint };
}

export function activeEdges(city: CityData): RoadEdge[] {
  return city.edges.filter((e) => !e.removed);
}

function isConnected(nodes: RoadNode[], edges: RoadEdge[]): boolean {
  const seen = new Set<number>();
  const start = nodes.find((n) => n.edges.length > 0);
  if (!start) return true;
  const stack = [start.id];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const eid of nodes[id]!.edges) {
      const e = edges[eid]!;
      if (e.removed) continue;
      const o = e.a === id ? e.b : e.a;
      if (!seen.has(o)) stack.push(o);
    }
  }
  const withEdges = nodes.filter((n) => n.edges.some((id) => !edges[id]!.removed)).length;
  return seen.size >= withEdges;
}

/** Centripetal-ish Catmull-Rom resampled to roughly `step` metre spacing. */
export function catmull(ctrl: P3[], step: number): P3[] {
  const out: P3[] = [];
  const P = [ctrl[0]!, ...ctrl, ctrl[ctrl.length - 1]!];
  for (let i = 1; i < P.length - 2; i++) {
    const p0 = P[i - 1]!;
    const p1 = P[i]!;
    const p2 = P[i + 1]!;
    const p3 = P[i + 2]!;
    const segLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const n = Math.max(2, Math.ceil(segLen / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y), z: f(p0.z, p1.z, p2.z, p3.z) });
    }
  }
  out.push({ ...ctrl[ctrl.length - 1]! });
  return out;
}

/** Inset a quad (corners in order) by per-edge distances. Returns null if degenerate. */
export function insetQuad(c: { x: number; z: number }[], d: number[]): { x: number; z: number }[] | null {
  // Make sure orientation is counter-clockwise in x/z (signed area > 0)
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i]!;
    const b = c[(i + 1) % 4]!;
    area += a.x * b.z - b.x * a.z;
  }
  const sign = area > 0 ? 1 : -1;
  const lines: { px: number; pz: number; dx: number; dz: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const a = c[i]!;
    const b = c[(i + 1) % 4]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const L = Math.hypot(dx, dz);
    // inward normal
    const nx = (-dz / L) * sign;
    const nz = (dx / L) * sign;
    lines.push({ px: a.x + nx * d[i]!, pz: a.z + nz * d[i]!, dx: dx / L, dz: dz / L });
  }
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const l1 = lines[(i + 3) % 4]!;
    const l2 = lines[i]!;
    const den = l1.dx * l2.dz - l1.dz * l2.dx;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((l2.px - l1.px) * l2.dz - (l2.pz - l1.pz) * l2.dx) / den;
    out.push({ x: l1.px + l1.dx * t, z: l1.pz + l1.dz * t });
  }
  // Reject inverted results
  let a2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = out[i]!;
    const b = out[(i + 1) % 4]!;
    a2 += a.x * b.z - b.x * a.z;
  }
  if (Math.sign(a2) !== Math.sign(area) || Math.abs(a2) < 200) return null;
  return out;
}

/** Closest point on any active road (center line, right-hand lane) with heading along the road. */
export function nearestRoadPoint(nodes: RoadNode[], edges: RoadEdge[], x: number, z: number): { x: number; z: number; yaw: number; edge: number; y: number } {
  let best = { x, z, yaw: 0, edge: -1, y: 0 };
  let bd = Infinity;
  for (const e of edges) {
    if (e.removed) continue;
    for (let i = 0; i < e.points.length - 1; i++) {
      const a = e.points[i]!;
      const b = e.points[i + 1]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = a.x + dx * t;
      const pz = a.z + dz * t;
      const d = Math.hypot(px - x, pz - z);
      if (d < bd) {
        bd = d;
        const yaw = Math.atan2(dx, dz);
        // shift into the right-hand lane (right of travel = (-dz, dx))
        const L = Math.sqrt(l2) || 1;
        const rx = -dz / L;
        const rz = dx / L;
        const off = e.laneWidth * 0.5 + (e.lanes >= 2 ? 0.4 : 0);
        best = { x: px + rx * off, z: pz + rz * off, yaw, edge: e.id, y: a.y + (b.y - a.y) * t };
      }
    }
  }
  void nodes;
  return best;
}
