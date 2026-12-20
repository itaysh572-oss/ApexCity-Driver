import type { CityData, P3, RoadEdge } from '../world/cityGen';

/** A* over the road graph plus helpers to turn node paths into lane-offset polylines. */
export function nearestNode(city: CityData, x: number, z: number, filter?: (id: number) => boolean): number {
  let best = 0;
  let bd = Infinity;
  for (const n of city.nodes) {
    if (!n.edges.some((id) => !city.edges[id]!.removed)) continue;
    if (filter && !filter(n.id)) continue;
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bd) {
      bd = d;
      best = n.id;
    }
  }
  return best;
}

export function otherEnd(e: RoadEdge, n: number): number {
  return e.a === n ? e.b : e.a;
}

/** Returns node ids from start to goal (inclusive), or [] if unreachable. */
export function findPath(city: CityData, start: number, goal: number, costFn?: (e: RoadEdge) => number): number[] {
  if (start === goal) return [start];
  const nodes = city.nodes;
  const g = new Map<number, number>([[start, 0]]);
  const came = new Map<number, number>();
  const open: [number, number][] = [[0, start]];
  const goalN = nodes[goal]!;
  const h = (id: number) => Math.hypot(nodes[id]!.x - goalN.x, nodes[id]!.z - goalN.z);
  const closed = new Set<number>();
  while (open.length) {
    // small binary-heap-free priority queue (graph is only a few hundred nodes)
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i]![0] < open[bi]![0]) bi = i;
    const [, cur] = open.splice(bi, 1)[0]!;
    if (cur === goal) {
      const path = [cur];
      let c = cur;
      while (came.has(c)) {
        c = came.get(c)!;
        path.push(c);
      }
      return path.reverse();
    }
    if (closed.has(cur)) continue;
    closed.add(cur);
    for (const eid of nodes[cur]!.edges) {
      const e = city.edges[eid]!;
      if (e.removed) continue;
      const nb = otherEnd(e, cur);
      const cost = (g.get(cur) ?? 0) + (costFn ? costFn(e) : e.length / (e.speedLimit / 15));
      if (cost < (g.get(nb) ?? Infinity)) {
        g.set(nb, cost);
        came.set(nb, cur);
        open.push([cost + h(nb), nb]);
      }
    }
  }
  return [];
}

export function edgeBetween(city: CityData, a: number, b: number): RoadEdge | undefined {
  for (const id of city.nodes[a]!.edges) {
    const e = city.edges[id]!;
    if (e.removed) continue;
    if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) return e;
  }
  return undefined;
}

/** Edge polyline oriented from node `from`. */
export function orientedPoints(e: RoadEdge, from: number): P3[] {
  return e.a === from ? e.points : [...e.points].reverse();
}

/**
 * Polyline that follows the node path. `lane` 0 = rightmost... offsets by lane centre to the right of
 * travel. `centre` = true keeps to the road centre (racing lines use the whole road).
 */
export function routePoints(city: CityData, path: number[], laneOffset: (e: RoadEdge) => number): P3[] {
  const out: P3[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const e = edgeBetween(city, path[i]!, path[i + 1]!);
    if (!e) continue;
    const pts = orientedPoints(e, path[i]!);
    const off = laneOffset(e);
    const L = pts.length;
    for (let k = 0; k < L; k++) {
      if (k === 0 && out.length) continue;
      const p = pts[k]!;
      const prev = pts[Math.max(0, k - 1)]!;
      const next = pts[Math.min(L - 1, k + 1)]!;
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      out.push({ x: p.x - tz * off, y: p.y, z: p.z + tx * off });
    }
  }
  return densify(out, 4);
}

/** Resample a polyline so consecutive points are at most `step` metres apart. */
export function densify(pts: P3[], step: number): P3[] {
  const out: P3[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  if (pts.length) out.push({ ...pts[pts.length - 1]! });
  return out;
}

/** Right-hand lane centre offset (positive = right of travel). */
export function rightLane(e: RoadEdge, lane = 0): number {
  const median = e.lanes >= 2 ? 0.4 : 0;
  return median + e.laneWidth * (lane + 0.5);
}

/** A random drivable route of roughly `minLen` metres starting at node `start` (no immediate U-turns). */
export function randomRoute(city: CityData, start: number, minLen: number, rnd: () => number): number[] {
  const path = [start];
  let len = 0;
  let prev = -1;
  let cur = start;
  for (let guard = 0; guard < 200 && len < minLen; guard++) {
    const opts = city.nodes[cur]!.edges.map((id) => city.edges[id]!).filter((e) => !e.removed && otherEnd(e, cur) !== prev);
    if (!opts.length) break;
    const e = opts[Math.floor(rnd() * opts.length)]!;
    prev = cur;
    cur = otherEnd(e, cur);
    path.push(cur);
    len += e.length;
  }
  return path;
}
