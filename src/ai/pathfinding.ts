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
  return densify(applyRoundabouts(city, path, out), 4);
}

/**
 * Path around a roundabout from lane end `a` to lane start `b`: merge onto the ring, circulate the
 * way right-hand traffic does (turn right on entry), leave toward `b`. `yaw` is the heading at `a`.
 */
export function roundaboutArc(a: P3, b: P3, c: { x: number; y: number; z: number }, ring: number, yaw: number): P3[] {
  const ta = Math.atan2(a.z - c.z, a.x - c.x);
  const tb = Math.atan2(b.z - c.z, b.x - c.x);
  // right of the heading (same convention as the route driver: + = right)
  const rx = -Math.cos(yaw);
  const rz = Math.sin(yaw);
  const d = -Math.sin(ta) * rx + Math.cos(ta) * rz >= 0 ? 1 : -1;
  const TAU = Math.PI * 2;
  let span = (((tb - ta) * d) % TAU + TAU) % TAU;
  const merge = 0.45;
  if (span < merge * 2 + 0.2) span += TAU; // U-turn or a near miss of the exit: go all the way round
  const out: P3[] = [];
  const n = Math.max(4, Math.ceil(((span - merge * 2) * ring) / 2.5));
  for (let i = 0; i <= n; i++) {
    const t = ta + d * (merge + ((span - merge * 2) * i) / n);
    out.push({ x: c.x + Math.cos(t) * ring, y: c.y, z: c.z + Math.sin(t) * ring });
  }
  return [a, ...out, b];
}

/** Replace the part of a route that crosses roundabout nodes with the way round the island. */
export function applyRoundabouts(city: CityData, path: number[], pts: P3[]): P3[] {
  let out = pts;
  for (let i = 1; i < path.length - 1; i++) {
    const n = city.nodes[path[i]!]!;
    if (!n.roundabout) continue;
    const cut = n.roundabout.ring + 3.5;
    let k0 = -1;
    let k1 = -1;
    for (let k = 0; k < out.length; k++) {
      if (Math.hypot(out[k]!.x - n.x, out[k]!.z - n.z) < cut) {
        if (k0 < 0) k0 = k;
        k1 = k;
      } else if (k0 >= 0) break;
    }
    if (k0 < 1 || k1 >= out.length - 1) continue;
    const a = out[k0 - 1]!;
    const pa = out[Math.max(0, k0 - 2)]!;
    const b = out[k1 + 1]!;
    const yaw = Math.atan2(a.x - pa.x, a.z - pa.z);
    const arc = roundaboutArc(a, b, n, n.roundabout.ring, yaw).slice(1, -1);
    out = [...out.slice(0, k0), ...arc, ...out.slice(k1 + 1)];
  }
  return out;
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
