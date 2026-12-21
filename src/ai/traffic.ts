import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { clamp, damp, lerp } from '../core/math';
import { Rng } from '../core/rng';
import { CARS, type CarDef } from '../data/cars';
import { DISTRICTS, districtAt } from '../data/districts';
import { createCarVisual, type CarVisual } from '../vehicles/carGenerator';
import type { CityData, P3, RoadEdge } from '../world/cityGen';
import { nodeRadius, trimPolyline } from '../world/roads';
import { densify, otherEnd, roundaboutArc } from './pathfinding';
import { approachAxis, type TrafficLights } from './trafficLights';

/**
 * Ambient traffic. Cars follow lane polylines on the shared road graph, obey traffic lights, keep their
 * distance (IDM car-following), yield at junctions, brake for pedestrians and the player, honk, pull
 * over for sirens, and turn into physics wrecks when hit hard. They spawn/despawn around the player.
 */
const LANE_CACHE = new Map<string, P3[]>();

export interface TrafficCar {
  id: number;
  def: CarDef;
  visual: CarVisual;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  // path state
  path: P3[]; // current polyline (lane or junction connector)
  pathIdx: number; // segment index
  segT: number; // distance along current segment
  onJunction: boolean;
  edge: RoadEdge;
  from: number; // node we came from
  to: number; // node we are heading to
  lane: number;
  nextEdge: RoadEdge | null;
  speed: number;
  desired: number;
  pos: THREE.Vector3;
  yaw: number;
  wrecked: boolean;
  wreckTime: number;
  waitTime: number;
  stoppedTime: number;
  honkTimer: number;
  lateral: number; // pull-over offset
  brakeLight: boolean;
  wheelSpin: number;
  panic: number; // fleeing time after a crash
  aggressive: boolean; // chases the player briefly after being hit
  chaseTime: number;
  angryAt?: THREE.Vector3;
  /** Apex rival rank whose crew this car belongs to (crew cruisers in free roam). */
  crew?: number;
  crewName?: string;
  /** The rival themselves, out cruising when their race is ready: flashing them points you to their spot. */
  rivalSelf?: boolean;
  color: string;
}

export interface TrafficHost {
  physics: RAPIER.World;
  scene: THREE.Scene;
  city: CityData;
  lights: TrafficLights;
  playerPos(): THREE.Vector3;
  playerVel(): THREE.Vector3;
  playerHeading(): number;
  /** obstacles other than traffic (player car, AI racers, police, pedestrians on the road) */
  obstacles(): { x: number; z: number; r: number; vx: number; vz: number; isPed?: boolean }[];
  sirensNear(x: number, z: number): boolean;
  onHonk?(car: TrafficCar): void;
  onWreck?(car: TrafficCar, impact: number): void;
  night(): number;
  camera: THREE.Camera;
}

function laneKey(e: RoadEdge, from: number, lane: number) {
  return `${e.id}:${from}:${lane}`;
}

/** Lane centre polyline for edge e travelling away from `from`, trimmed at both junctions. */
export function lanePolyline(city: CityData, e: RoadEdge, from: number, lane: number): P3[] {
  const key = laneKey(e, from, lane);
  const c = LANE_CACHE.get(key);
  if (c) return c;
  const pts = e.a === from ? e.points : [...e.points].reverse();
  const to = otherEnd(e, from);
  const { pts: trimmed } = trimPolyline(pts, nodeRadius(city, city.nodes[from]!) + 0.5, nodeRadius(city, city.nodes[to]!) + 0.5);
  const off = (e.lanes >= 2 ? 0.4 : 0) + e.laneWidth * (lane + 0.5);
  const out: P3[] = [];
  for (let i = 0; i < trimmed.length; i++) {
    const p = trimmed[i]!;
    const prev = trimmed[Math.max(0, i - 1)]!;
    const next = trimmed[Math.min(trimmed.length - 1, i + 1)]!;
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const L = Math.hypot(tx, tz) || 1;
    tx /= L;
    tz /= L;
    out.push({ x: p.x - tz * off, y: p.y, z: p.z + tx * off });
  }
  LANE_CACHE.set(key, out);
  return out;
}

function bezier(a: P3, c: P3, b: P3, n: number): P3[] {
  const out: P3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push({ x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y, z: u * u * a.z + 2 * u * t * c.z + t * t * b.z });
  }
  return out;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

export class TrafficSystem {
  cars: TrafficCar[] = [];
  rng = new Rng(9001);
  density = 1;
  maxCars = 60;
  spawnRadius = 230;
  despawnRadius = 330;
  private nextId = 1;
  private pool = new Map<string, CarVisual[]>();
  private spawnTimer = 0;
  private trafficDefs: CarDef[];
  stats = { spawned: 0, despawned: 0, wrecks: 0, stuckRescues: 0 };
  junctionBusy = new Map<number, number>(); // node -> car id occupying

  constructor(public host: TrafficHost) {
    this.trafficDefs = CARS.filter((c) => c.tags.includes('traffic') || ['hot-hatch', 'muscle', 'jdm', 'suv', 'luxury', 'classic', 'ev'].some((t) => c.tags.includes(t)));
    this.trafficDefs = this.trafficDefs.filter((c) => !c.tags.includes('police') && !c.tags.includes('hyper'));
  }

  private pickDef(x: number, z: number): CarDef {
    const d = DISTRICTS[districtAt(x, z)];
    const tag = this.rng.pick(d.traffic);
    const opts = this.trafficDefs.filter((c) => c.tags.includes(tag));
    const list = opts.length ? opts : this.trafficDefs;
    // Expensive cars are rarer
    for (let i = 0; i < 4; i++) {
      const c = this.rng.pick(list);
      if (c.price < 80000 || this.rng.chance(0.25)) return c;
    }
    return this.rng.pick(list);
  }

  private acquireVisual(def: CarDef, color: string): CarVisual {
    const list = this.pool.get(def.id);
    const v = list?.pop() ?? createCarVisual(def, { color, shadows: false });
    v.root.visible = true;
    v.headMat.emissiveIntensity = 0.3;
    this.host.scene.add(v.root);
    return v;
  }

  private releaseVisual(v: CarVisual): void {
    this.host.scene.remove(v.root);
    let list = this.pool.get(v.def.id);
    if (!list) this.pool.set(v.def.id, (list = []));
    if (list.length < 4) list.push(v);
  }

  /** Fill up to the target count immediately (after teleports / at start). */
  populate(): void {
    const p = this.host.playerPos();
    const district = DISTRICTS[districtAt(p.x, p.z)];
    const target = Math.round(this.maxCars * this.density * district.trafficDensity);
    for (let i = 0; i < target * 3 && this.cars.length < target; i++) this.spawnNear(25, this.spawnRadius, false);
  }

  /** Try to spawn a car on a random lane at distance [minD, maxD] from the player. */
  spawnNear(minD: number, maxD: number, avoidView = true, def?: CarDef, color?: string, thorough = false): TrafficCar | null {
    const city = this.host.city;
    const p = this.host.playerPos();
    // thorough: pick only among edges in the distance ring (slower, used for rare special cars)
    const pool = thorough
      ? city.edges.filter((e) => {
          if (e.removed) return false;
          const m = e.points[Math.floor(e.points.length / 2)]!;
          const d = Math.hypot(m.x - p.x, m.z - p.z);
          return d >= minD && d <= maxD;
        })
      : city.edges;
    if (pool.length === 0) return null;
    for (let attempt = 0; attempt < (thorough ? 40 : 12); attempt++) {
      const e = pool[this.rng.int(0, pool.length - 1)]!;
      if (e.removed || e.kind === 'canyon' && this.rng.chance(0.6)) continue;
      const mid = e.points[Math.floor(e.points.length / 2)]!;
      const d = Math.hypot(mid.x - p.x, mid.z - p.z);
      if (d < minD || d > maxD) continue;
      const from = this.rng.chance(0.5) ? e.a : e.b;
      const lane = this.rng.int(0, e.lanes - 1);
      const path = lanePolyline(city, e, from, lane);
      if (path.length < 2) continue;
      const idx = this.rng.int(0, path.length - 2);
      const a = path[idx]!;
      // the ring test above uses the edge's midpoint; a long edge can still put the spawn point
      // right on the player (a kinematic car inside the player's car launches it into the air)
      const da = Math.hypot(a.x - p.x, a.z - p.z);
      if (da < Math.max(12, minD * 0.5)) continue;
      if (avoidView && this.inView(a.x, a.y, a.z) && d < 220) continue;
      // keep spacing
      if (this.cars.some((c) => (c.pos.x - a.x) ** 2 + (c.pos.z - a.z) ** 2 < 144)) continue;
      return this.createCar(e, from, lane, path, idx, def, color);
    }
    return null;
  }

  private inView(x: number, y: number, z: number): boolean {
    const cam = this.host.camera as THREE.PerspectiveCamera;
    const v = new THREE.Vector3(x, y + 1, z).project(cam);
    return v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
  }

  createCar(e: RoadEdge, from: number, lane: number, path: P3[], idx: number, def?: CarDef, paint?: string): TrafficCar {
    const d = def ?? this.pickDef(path[idx]!.x, path[idx]!.z);
    const color = paint ?? this.rng.pick(d.colors);
    const visual = this.acquireVisual(d, color);
    const a = path[idx]!;
    const b = path[idx + 1]!;
    const yaw = Math.atan2(b.x - a.x, b.z - a.z);
    const body = this.host.physics.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(a.x, a.y + d.body.wheelRadius, a.z).setRotation(_q.setFromAxisAngle(UP, yaw)),
    );
    const B = d.body;
    const collider = this.host.physics.createCollider(
      RAPIER.ColliderDesc.cuboid(B.width / 2 * 0.95, (B.height * 0.8) / 2, (B.length / 2) * 0.97)
        .setTranslation(0, B.height * 0.4 - B.wheelRadius + 0.1, 0)
        .setFriction(0.4)
        .setMass(d.mass)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(d.mass * 3),
      body,
    );
    const to = otherEnd(e, from);
    const car: TrafficCar = {
      id: this.nextId++,
      def: d,
      visual,
      body,
      collider,
      path,
      pathIdx: idx,
      segT: 0,
      onJunction: false,
      edge: e,
      from,
      to,
      lane,
      nextEdge: null,
      speed: e.speedLimit * 0.6,
      desired: e.speedLimit * (0.8 + this.rng.next() * 0.3),
      pos: new THREE.Vector3(a.x, a.y, a.z),
      yaw,
      wrecked: false,
      wreckTime: 0,
      waitTime: 0,
      stoppedTime: 0,
      honkTimer: 0,
      lateral: 0,
      brakeLight: false,
      wheelSpin: 0,
      panic: 0,
      aggressive: this.rng.chance(0.12),
      chaseTime: 0,
      color,
    };
    (collider as any).trafficCar = car;
    this.cars.push(car);
    this.stats.spawned++;
    return car;
  }

  removeCar(c: TrafficCar): void {
    const i = this.cars.indexOf(c);
    if (i < 0) return; // already removed: removing a physics body twice corrupts the engine
    this.host.physics.removeRigidBody(c.body);
    this.releaseVisual(c.visual);
    this.cars.splice(i, 1);
    for (const [k, v] of this.junctionBusy) if (v === c.id) this.junctionBusy.delete(k);
    this.stats.despawned++;
  }

  /** Called when the car reaches the end of its current lane: choose the next edge and build a connector. */
  private chooseNext(c: TrafficCar): void {
    const city = this.host.city;
    const node = city.nodes[c.to]!;
    const opts = node.edges.map((id) => city.edges[id]!).filter((e) => !e.removed && e.id !== c.edge.id);
    let next: RoadEdge;
    if (opts.length === 0) next = c.edge; // dead end: U-turn
    else {
      // prefer going straight-ish, avoid canyon unless already in hills
      const weights = opts.map((e) => {
        const p = e.a === node.id ? e.points[1]! : e.points[e.points.length - 2]!;
        const ang = Math.atan2(p.x - node.x, p.z - node.z);
        let diff = Math.abs(((ang - c.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        diff = Math.PI - diff; // 0 = straight
        let w = diff < 0.5 ? 2.2 : 1;
        if (e.kind === 'canyon' && c.edge.kind !== 'canyon') w *= 0.15;
        return w;
      });
      const sum = weights.reduce((s, w) => s + w, 0);
      let r = this.rng.next() * sum;
      next = opts[opts.length - 1]!;
      for (let i = 0; i < opts.length; i++) {
        r -= weights[i]!;
        if (r <= 0) {
          next = opts[i]!;
          break;
        }
      }
    }
    c.nextEdge = next;
  }

  private enterJunction(c: TrafficCar): void {
    const city = this.host.city;
    const next = c.nextEdge ?? c.edge;
    const node = city.nodes[c.to]!;
    const lane = Math.min(c.lane, next.lanes - 1);
    const nextPath = lanePolyline(city, next, node.id, lane);
    const a = c.path[c.path.length - 1]!;
    const b = nextPath[0]!;
    const ctrl = { x: node.x, y: node.y, z: node.z };
    // For straight crossings use the midpoint (avoid swinging through the centre)
    const straight = Math.abs((a.x - node.x) * (b.z - node.z) - (a.z - node.z) * (b.x - node.x)) < 4;
    const mid = straight ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 } : ctrl;
    c.path = node.roundabout ? densify(roundaboutArc(a, b, node, node.roundabout.ring, c.yaw), 2) : bezier(a, mid, b, 8);
    c.pathIdx = 0;
    c.segT = 0;
    c.onJunction = true;
    c.from = node.id;
    c.edge = next;
    c.to = otherEnd(next, node.id);
    c.lane = lane;
    c.nextEdge = null;
    this.junctionBusy.set(node.id, c.id);
  }

  private exitJunction(c: TrafficCar): void {
    const city = this.host.city;
    if (this.junctionBusy.get(c.from) === c.id) this.junctionBusy.delete(c.from);
    c.path = lanePolyline(city, c.edge, c.from, c.lane);
    c.pathIdx = 0;
    c.segT = 0;
    c.onJunction = false;
    c.desired = c.edge.speedLimit * (0.8 + this.rng.next() * 0.3);
  }

  /** Distance remaining on the current path. */
  private remaining(c: TrafficCar): number {
    let d = 0;
    const P = c.path;
    for (let i = c.pathIdx; i < P.length - 1; i++) d += Math.hypot(P[i + 1]!.x - P[i]!.x, P[i + 1]!.z - P[i]!.z);
    return d - c.segT;
  }

  update(dt: number): void {
    this.host.lights.update(dt);
    const p = this.host.playerPos();
    // Despawn far cars / wrecks
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i]!;
      const d = Math.hypot(c.pos.x - p.x, c.pos.z - p.z);
      if (d > this.despawnRadius || (c.wrecked && c.wreckTime > 25 && d > 60)) this.removeCar(c);
    }
    // Spawn to target count (density depends on district and time of day)
    const district = DISTRICTS[districtAt(p.x, p.z)];
    const hourFactor = 1; // set by game via density
    const target = Math.round(this.maxCars * this.density * district.trafficDensity * hourFactor);
    this.spawnTimer -= dt;
    if (this.cars.length < target && this.spawnTimer <= 0) {
      this.spawnNear(this.cars.length < target * 0.6 ? 60 : 110, this.spawnRadius);
      this.spawnTimer = 0.15;
    }
    const obstacles = this.host.obstacles();
    const night = this.host.night();
    // Spatial grid for car-following
    const grid = new Map<string, TrafficCar[]>();
    const cell = 30;
    const key = (x: number, z: number) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    for (const c of this.cars) {
      const k = key(c.pos.x, c.pos.z);
      let l = grid.get(k);
      if (!l) grid.set(k, (l = []));
      l.push(c);
    }
    for (const c of this.cars) {
      if (c.wrecked) {
        this.updateWreck(c, dt);
        continue;
      }
      this.drive(c, dt, grid, key, obstacles);
      // visuals
      c.visual.root.position.set(c.pos.x, c.pos.y + c.def.body.wheelRadius, c.pos.z);
      c.visual.root.rotation.set(0, c.yaw, 0);
      c.wheelSpin += (c.speed / c.def.body.wheelRadius) * dt;
      for (const w of c.visual.wheels) {
        w.position.y = 0;
        (w.children[0] as THREE.Group).rotation.x = c.wheelSpin;
      }
      c.visual.brakeMat.emissiveIntensity = c.brakeLight ? 3 : 0.3 + night * 0.8;
      c.visual.headMat.emissiveIntensity = 0.3 + night * 3;
    }
  }

  private drive(c: TrafficCar, dt: number, grid: Map<string, TrafficCar[]>, key: (x: number, z: number) => string, obstacles: ReturnType<TrafficHost['obstacles']>): void {
    const city = this.host.city;
    // ---------- Decide target speed ----------
    let accelTarget = c.desired;
    const remaining = this.remaining(c);
    if (!c.onJunction) {
      if (!c.nextEdge) this.chooseNext(c);
      const node = city.nodes[c.to]!;
      // Traffic light / yield at the end of the lane
      let mustStop = false;
      if (node.light) {
        const last = c.path[c.path.length - 1]!;
        const prev = c.path[Math.max(0, c.path.length - 3)]!;
        const axis = approachAxis(node, { x: node.x + (prev.x - last.x), z: node.z + (prev.z - last.z) });
        const sig = this.host.lights.signal(node.id, axis);
        const stopDist = remaining - 3.5;
        if (sig === 'red' && stopDist > -1) mustStop = true;
        if (sig === 'yellow' && stopDist > (c.speed * c.speed) / (2 * 4.5)) mustStop = true;
      } else {
        const busy = this.junctionBusy.get(node.id);
        if (busy !== undefined && busy !== c.id && remaining < 12) {
          mustStop = true;
          c.waitTime += dt;
          if (c.waitTime > 5) {
            // anti-deadlock: the occupant might be stuck; go anyway
            this.junctionBusy.delete(node.id);
            mustStop = false;
          }
        }
      }
      if (mustStop) {
        const stopDist = Math.max(0, remaining - 3.5);
        accelTarget = Math.min(accelTarget, Math.sqrt(2 * 4.0 * stopDist));
        if (stopDist < 0.6) accelTarget = 0;
      } else {
        c.waitTime = 0;
        // slow for turns at the junction
        if (remaining < 25 && c.nextEdge) {
          const turnSpeed = 7;
          accelTarget = Math.min(accelTarget, Math.sqrt(turnSpeed * turnSpeed + 2 * 3 * Math.max(0, remaining - 3)));
        }
      }
    } else {
      accelTarget = Math.min(accelTarget, 8);
    }
    // ---------- Car following (IDM) ----------
    const fx = Math.sin(c.yaw);
    const fz = Math.cos(c.yaw);
    let gap = Infinity;
    let leadSpeed = 0;
    const consider = (ox: number, oz: number, r: number, ovx: number, ovz: number, isPlayer: boolean, isPed = false, otherYaw?: number, otherOnJunction = false) => {
      const dx = ox - c.pos.x;
      const dz = oz - c.pos.z;
      const along = dx * fx + dz * fz;
      if (along <= 0 || along > 45) return;
      const lat = Math.abs(-dx * fz + dz * fx);
      if (lat > (isPed ? 2.2 : 1.9) + r * 0.3) return;
      const g = along - c.def.body.length / 2 - r;
      if (otherYaw !== undefined) {
        // Cross traffic is handled by lights / junction rules; only follow cars going our way,
        // except to avoid an imminent collision outside junctions.
        let dyaw = Math.abs(otherYaw - c.yaw) % (Math.PI * 2);
        if (dyaw > Math.PI) dyaw = Math.PI * 2 - dyaw;
        if (dyaw > 1.2 && (c.onJunction || otherOnJunction || g > 3)) return;
      }
      if (g < gap) {
        gap = g;
        leadSpeed = ovx * fx + ovz * fz;
        if (isPlayer && g < 6 && c.speed < 1) {
          c.honkTimer -= 1 / 60;
          if (c.honkTimer <= 0) {
            c.honkTimer = 2.5 + this.rng.next() * 3;
            this.host.onHonk?.(c);
          }
        }
      }
    };
    const cx = Math.floor(c.pos.x / 30);
    const cz = Math.floor(c.pos.z / 30);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const list = grid.get(`${cx + i},${cz + j}`);
        if (!list) continue;
        for (const o of list) {
          if (o === c) continue;
          consider(o.pos.x, o.pos.z, o.def.body.length / 2, Math.sin(o.yaw) * o.speed, Math.cos(o.yaw) * o.speed, false, false, o.yaw, o.onJunction);
        }
      }
    }
    for (const o of obstacles) consider(o.x, o.z, o.r, o.vx, o.vz, !o.isPed, o.isPed);
    void key;
    // IDM acceleration
    const a = 2.2;
    const b = 4.0;
    const s0 = 2.5;
    const T = 1.2;
    const v = c.speed;
    const sStar = s0 + Math.max(0, v * T + (v * (v - leadSpeed)) / (2 * Math.sqrt(a * b)));
    let acc = a * (1 - Math.pow(v / Math.max(0.1, accelTarget), 4));
    if (accelTarget < 0.1) acc = -b * 1.5;
    if (gap < 60) acc -= a * Math.pow(sStar / Math.max(0.5, gap), 2);
    acc = clamp(acc, -9, a);
    c.speed = Math.max(0, c.speed + acc * dt);
    if (gap < 1.2) c.speed = Math.min(c.speed, Math.max(0, leadSpeed));
    c.brakeLight = acc < -1 || c.speed < 0.5;
    // Pull over for sirens
    const siren = this.host.sirensNear(c.pos.x, c.pos.z);
    c.lateral = lerp(c.lateral, siren ? 1.4 : 0, damp(1.5, dt));
    if (siren) c.speed = Math.min(c.speed, 5);
    // ---------- Advance along the path ----------
    let move = c.speed * dt;
    let guard = 0;
    while (move > 0 && guard++ < 20) {
      const P = c.path;
      if (c.pathIdx >= P.length - 1) {
        if (c.onJunction) this.exitJunction(c);
        else this.enterJunction(c);
        continue;
      }
      const A = P[c.pathIdx]!;
      const B = P[c.pathIdx + 1]!;
      const segLen = Math.hypot(B.x - A.x, B.z - A.z);
      const left = segLen - c.segT;
      if (move < left) {
        c.segT += move;
        move = 0;
      } else {
        move -= left;
        c.pathIdx++;
        c.segT = 0;
      }
    }
    const P = c.path;
    const i = Math.min(c.pathIdx, P.length - 2);
    const A = P[i]!;
    const B = P[i + 1]!;
    const segLen = Math.hypot(B.x - A.x, B.z - A.z) || 1;
    const t = clamp(c.segT / segLen, 0, 1);
    const yaw = Math.atan2(B.x - A.x, B.z - A.z);
    let dy = yaw - c.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    c.yaw += dy * damp(10, dt);
    const rx = -Math.cos(c.yaw);
    const rz = Math.sin(c.yaw);
    // right of travel = (-fz, fx) => with fx=sin,fz=cos: (-cos, sin)
    c.pos.set(A.x + (B.x - A.x) * t + rx * c.lateral, A.y + (B.y - A.y) * t, A.z + (B.z - A.z) * t + rz * c.lateral);
    c.body.setNextKinematicTranslation({ x: c.pos.x, y: c.pos.y + c.def.body.wheelRadius, z: c.pos.z });
    c.body.setNextKinematicRotation(_q.setFromAxisAngle(UP, c.yaw));
    // ---------- Stuck detection ----------
    if (c.speed < 0.3) c.stoppedTime += dt;
    else c.stoppedTime = 0;
    if (c.stoppedTime > 30) {
      // teleport off-screen cars, otherwise just despawn later
      if (!this.inView(c.pos.x, c.pos.y, c.pos.z)) {
        this.stats.stuckRescues++;
        c.stoppedTime = 0;
        this.junctionBusy.forEach((v2, k) => v2 === c.id && this.junctionBusy.delete(k));
        c.wrecked = true;
        c.wreckTime = 100;
      }
    }
  }

  /** Turn a traffic car into a dynamic physics wreck (after a hard hit). */
  wreck(c: TrafficCar, impact: number): void {
    if (c.wrecked) return;
    c.wrecked = true;
    c.wreckTime = 0;
    for (const [k, v] of this.junctionBusy) if (v === c.id) this.junctionBusy.delete(k);
    c.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    const fx = Math.sin(c.yaw) * c.speed;
    const fz = Math.cos(c.yaw) * c.speed;
    c.body.setLinvel({ x: fx, y: 0, z: fz }, true);
    c.body.setLinearDamping(0.6);
    c.body.setAngularDamping(1.2);
    c.brakeLight = true;
    this.stats.wrecks++;
    this.host.onWreck?.(c, impact);
  }

  private updateWreck(c: TrafficCar, dt: number): void {
    c.wreckTime += dt;
    const t = c.body.translation();
    const r = c.body.rotation();
    c.pos.set(t.x, t.y - c.def.body.wheelRadius, t.z);
    c.visual.root.position.set(t.x, t.y, t.z);
    c.visual.root.quaternion.set(r.x, r.y, r.z, r.w);
    c.visual.brakeMat.emissiveIntensity = Math.floor(c.wreckTime * 2) % 2 ? 3 : 0.3; // hazard lights
    void _m;
  }

  /** Called from contact force events. */
  handleImpact(collider: RAPIER.Collider, force: number): TrafficCar | null {
    const car = (collider as any).trafficCar as TrafficCar | undefined;
    if (!car || !this.cars.includes(car)) return null;
    const impact = force / car.def.mass;
    if (impact > 6) this.wreck(car, impact);
    return car;
  }

  /** Count of cars that have been stuck for a long time (for tests). */
  stuckCount(): number {
    return this.cars.filter((c) => !c.wrecked && c.stoppedTime > 25).length;
  }

  clear(): void {
    while (this.cars.length) this.removeCar(this.cars[0]!);
  }
}
