import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { CarEntity, Game } from '../game';
import { RouteDriver, type DriverSkill } from './driver';
import { findPath, nearestNode, randomRoute, rightLane, routePoints } from './pathfinding';
import { Heat, unitsForStars } from '../gameplay/heat';
import { nearestRoadPoint, type P3 } from '../world/cityGen';
import { BALANCE } from '../data/balance';
import { Rng } from '../core/rng';

/**
 * Police: patrol cars at zero stars, pursuit units, roadblocks (3+ stars), spike strips (4+)
 * and a helicopter (5). Feeds the Heat model with line of sight and "cop alongside".
 */
type UnitKind = 'patrol' | 'chase' | 'block';

interface Unit {
  ent: CarEntity;
  driver: RouteDriver | null;
  kind: UnitKind;
  repathT: number;
  seesPlayer: boolean;
  age: number;
  hiddenT: number;
}

interface Spikes {
  a: THREE.Vector3;
  b: THREE.Vector3;
  mesh: THREE.Mesh;
}

const COP_SKILL: DriverSkill = { cornerFactor: 0.92, lookAhead: 0.5, maxSpeed: 68, reaction: 0.08, mistakeRate: 0, boostUse: 0, aggression: 1 };

/**
 * Where a pursuing unit steers when it is close. From 3 stars a unit beside the player's rear quarter
 * goes for a PIT (aims into the rear corner, across the player's line); from 4 stars every second
 * unit tries to get ahead and cut the player off. Otherwise it aims where the player is heading.
 */
export function pursuitAim(
  unit: { x: number; z: number },
  player: { x: number; z: number },
  vel: { x: number; z: number },
  fwd: { x: number; z: number },
  stars: number,
  blocker: boolean,
): { x: number; z: number; kind: 'chase' | 'pit' | 'block' } {
  const dx = unit.x - player.x;
  const dz = unit.z - player.z;
  const dist = Math.hypot(dx, dz);
  const along = dx * fwd.x + dz * fwd.z;
  const lat = -dx * fwd.z + dz * fwd.x; // + = to the player's right
  const speed = Math.hypot(vel.x, vel.z);
  const rx = -fwd.z;
  const rz = fwd.x;
  if (stars >= 3 && speed > 12 && along > -7 && along < 1.5 && Math.abs(lat) > 0.8 && Math.abs(lat) < 4.5) {
    const side = Math.sign(lat);
    return { x: player.x - fwd.x * 1.6 - rx * side * 1.2 + vel.x * 0.25, z: player.z - fwd.z * 1.6 - rz * side * 1.2 + vel.z * 0.25, kind: 'pit' };
  }
  if (stars >= 4 && blocker && dist < 30 && speed > 8) return { x: player.x + vel.x * 2.2, z: player.z + vel.z * 2.2, kind: 'block' };
  const lead = Math.min(1.2, dist / 25);
  return { x: player.x + vel.x * lead, z: player.z + vel.z * lead, kind: 'chase' };
}

export class PoliceSystem {
  pitAttempts = 0;
  heat = new Heat();
  units: Unit[] = [];
  spikes: Spikes[] = [];
  heli: THREE.Group | null = null;
  private heliRotor: THREE.Mesh | null = null;
  private heliVel = new THREE.Vector3();
  private rng = new Rng(777);
  private blockT = 0;
  private sirenT = 0;
  private spawnT = 0;
  private losT = 0;
  playerSeen = false;
  onBusted: (() => void) | null = null;
  onEvaded: (() => void) | null = null;
  patrolCount = 2;

  constructor(private game: Game) {}

  get stars(): number {
    return this.heat.stars;
  }

  private city() {
    return this.game.city!.data;
  }

  private playerPos(): THREE.Vector3 {
    return this.game.playerFocus();
  }

  // ---------- spawning ----------
  private spawnUnit(kind: UnitKind, pos: THREE.Vector3, yaw: number): Unit {
    const ent = this.game.spawnCar('police-interceptor', pos, yaw);
    ent.vehicle.assists = { abs: true, tc: true, stability: true, steerAssist: 0.25, autoGear: true };
    const u: Unit = { ent, driver: null, kind, repathT: 0, seesPlayer: false, age: 0, hiddenT: 0 };
    if (kind !== 'block') {
      u.driver = new RouteDriver([{ x: pos.x, y: pos.y, z: pos.z }, { x: pos.x + Math.sin(yaw) * 30, y: pos.y, z: pos.z + Math.cos(yaw) * 30 }], COP_SKILL);
      u.driver.obstacles = () => this.game.trafficObstacleList();
      u.driver.onHardStuck = (pt, nx) => {
        if (!this.game.isVisible(new THREE.Vector3(pt.x, pt.y, pt.z))) ent.vehicle.reset(new THREE.Vector3(pt.x, pt.y + 0.8, pt.z), Math.atan2(nx.x - pt.x, nx.z - pt.z));
      };
    }
    this.units.push(u);
    return u;
  }

  private removeUnit(u: Unit): void {
    this.game.removeCar(u.ent);
    this.units.splice(this.units.indexOf(u), 1);
  }

  /** A road point 140-260 m from the player that the camera can't see. */
  private findSpawn(minD = 140, maxD = 260): { pos: THREE.Vector3; yaw: number } | null {
    const city = this.city();
    // while searching, reinforcements arrive around the last known position, not around the player
    const p = this.heat.mode === 'search' ? new THREE.Vector3(this.heat.lastSeen.x, 0, this.heat.lastSeen.z) : this.playerPos();
    for (let tries = 0; tries < 20; tries++) {
      const a = this.rng.range(0, Math.PI * 2);
      const d = this.rng.range(minD, maxD);
      const r = nearestRoadPoint(city.nodes, city.edges, p.x + Math.cos(a) * d, p.z + Math.sin(a) * d);
      const pos = new THREE.Vector3(r.x, r.y + 0.8, r.z);
      const dist = Math.hypot(r.x - p.x, r.z - p.z);
      if (dist < minD * 0.7 || this.game.isVisible(pos)) continue;
      if (this.units.some((u) => Math.abs(u.ent.vehicle.body.translation().x - r.x) < 8 && Math.abs(u.ent.vehicle.body.translation().z - r.z) < 8)) continue;
      return { pos, yaw: r.yaw };
    }
    return null;
  }

  // ---------- routing ----------
  private straightLine(from: THREE.Vector3, to: { x: number; z: number }, extend: number): P3[] {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    const total = len + extend;
    const n = Math.max(4, Math.ceil(total / 3));
    const out: P3[] = [];
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * total;
      out.push({ x: from.x + (dx / len) * t, y: from.y, z: from.z + (dz / len) * t });
    }
    return out;
  }

  private repath(u: Unit): void {
    const city = this.city();
    const t = u.ent.vehicle.body.translation();
    const from = new THREE.Vector3(t.x, t.y, t.z);
    if (u.kind === 'patrol') {
      const route = randomRoute(city, this.nodeAhead(u), 500, () => this.rng.next());
      if (route.length > 1) u.driver!.setRoute(routePoints(city, route, (e) => rightLane(e)));
      u.driver!.speedLimit = 15;
      u.driver!.caution = 1;
      return;
    }
    const pv = this.game.player.vehicle.body.linvel();
    const pp = this.playerPos();
    const chasing = this.heat.mode === 'chase';
    let target = { x: pp.x, z: pp.z };
    if (!chasing) {
      // search: the first unit checks the last known position, the rest sweep the search circle
      const first = this.units.find((x) => x.kind === 'chase') === u;
      const a = this.rng.range(0, Math.PI * 2);
      const r = first ? this.rng.range(0, 15) : this.rng.range(0, this.heat.searchRadius);
      target = { x: this.heat.lastSeen.x + Math.cos(a) * r, z: this.heat.lastSeen.z + Math.sin(a) * r };
    }
    const dist = Math.hypot(target.x - t.x, target.z - t.z);
    u.driver!.speedLimit = chasing ? Infinity : 22;
    u.driver!.caution = chasing ? 0.35 : 0.8;
    if (chasing && dist < 55 && u.seesPlayer) {
      // close pursuit: aim at where the player will be, or try a PIT / cut the player off
      const pf = new THREE.Vector3(0, 0, 1).applyQuaternion(this.game.player.vehicle.currQuat);
      const chasers = this.units.filter((x) => x.kind === 'chase');
      const aim = pursuitAim({ x: t.x, z: t.z }, { x: pp.x, z: pp.z }, { x: pv.x, z: pv.z }, { x: pf.x, z: pf.z }, this.heat.stars, chasers.indexOf(u) % 2 === 1);
      if (aim.kind === 'pit') this.pitAttempts++;
      u.driver!.setRoute(this.straightLine(from, aim, 40));
      u.repathT = aim.kind === 'pit' ? 0.2 : 0.35;
      return;
    }
    const path = findPath(city, this.nodeAhead(u), nearestNode(city, target.x, target.z));
    const pts = path.length > 1 ? routePoints(city, path, (e) => rightLane(e)) : [];
    const end = pts.length ? pts[pts.length - 1]! : { x: t.x, y: t.y, z: t.z };
    const tail = this.straightLine(new THREE.Vector3(end.x, end.y, end.z), target, 30);
    u.driver!.setRoute([{ x: t.x, y: t.y, z: t.z }, ...pts, ...tail]);
    u.repathT = chasing ? 1.5 : 4;
  }

  /** The road node in front of the unit (so it doesn't try to U-turn on the spot). */
  private nodeAhead(u: Unit): number {
    const city = this.city();
    const v = u.ent.vehicle;
    const t = v.body.translation();
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
    const r = nearestRoadPoint(city.nodes, city.edges, t.x, t.z);
    const e = city.edges[r.edge];
    if (!e) return nearestNode(city, t.x, t.z);
    const na = city.nodes[e.a]!;
    const nb = city.nodes[e.b]!;
    const da = (na.x - t.x) * f.x + (na.z - t.z) * f.z;
    const db = (nb.x - t.x) * f.x + (nb.z - t.z) * f.z;
    return da > db ? e.a : e.b;
  }

  // ---------- line of sight ----------
  private canSee(from: THREE.Vector3, exclude: RAPIER.Collider): boolean {
    const p = this.playerPos();
    const dx = p.x - from.x;
    const dz = p.z - from.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 190) return false;
    if (dist < 25) return true;
    const dy = p.y + 1 - (from.y + 1.2);
    const len = Math.hypot(dx, dy, dz);
    const ray = new RAPIER.Ray({ x: from.x, y: from.y + 1.2, z: from.z }, { x: dx / len, y: dy / len, z: dz / len });
    // only fixed geometry (buildings, terrain) blocks the view; no predicate callback, because
    // touching the world from inside a query callback panics the physics engine
    const flags = RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
    const hit = this.game.physics.castRay(ray, len - 3, true, flags, undefined, exclude);
    return !hit;
  }

  // ---------- roadblocks and spikes ----------
  private placeRoadblock(): void {
    const city = this.city();
    const v = this.game.player.vehicle;
    const t = v.body.translation();
    const lv = v.body.linvel();
    const sp = Math.hypot(lv.x, lv.z);
    if (sp < 8) return;
    const fx = lv.x / sp;
    const fz = lv.z / sp;
    const r = nearestRoadPoint(city.nodes, city.edges, t.x + fx * 190, t.z + fz * 190);
    const pos = new THREE.Vector3(r.x, r.y, r.z);
    if (this.game.isVisible(pos) && pos.distanceTo(this.game.camera.position) < 160) return;
    const e = city.edges[r.edge];
    const half = e ? (e.lanes * e.laneWidth) / 2 + 0.5 : 5;
    const rx = Math.cos(r.yaw);
    const rz = -Math.sin(r.yaw);
    // two cars nose to nose across the road, a gap in the middle that the spikes cover at 4+ stars
    for (const side of [-1, 1]) {
      const off = side * Math.max(2.4, half * 0.55);
      this.spawnUnit('block', new THREE.Vector3(r.x + rx * off, r.y + 0.8, r.z + rz * off), r.yaw + Math.PI / 2 + (side > 0 ? Math.PI : 0) + this.rng.range(-0.25, 0.25));
    }
    if (this.heat.stars >= 4) {
      // spikes 14 m before the block, facing the player
      const dirSign = Math.sign(Math.sin(r.yaw) * fx + Math.cos(r.yaw) * fz) || 1;
      const sx = r.x - Math.sin(r.yaw) * 14 * dirSign;
      const sz = r.z - Math.cos(r.yaw) * 14 * dirSign;
      const a = new THREE.Vector3(sx - rx * half, r.y + 0.05, sz - rz * half);
      const b = new THREE.Vector3(sx + rx * half, r.y + 0.05, sz + rz * half);
      const geo = new THREE.BoxGeometry(half * 2, 0.08, 0.5);
      const mat = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.8, roughness: 0.4, emissive: 0x331100 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(sx, r.y + 0.05, sz);
      mesh.rotation.y = r.yaw;
      this.game.scene.add(mesh);
      this.spikes.push({ a, b, mesh });
    }
  }

  private checkSpikes(): void {
    const v = this.game.player.vehicle;
    if (this.game.mode !== 'car') return;
    for (const s of this.spikes) {
      v.wheels.forEach((w, i) => {
        if (!w.contact || v.tireGrip[i]! < 1) return;
        const p = w.hitPoint;
        const abx = s.b.x - s.a.x;
        const abz = s.b.z - s.a.z;
        const L2 = abx * abx + abz * abz;
        const k = Math.max(0, Math.min(1, ((p.x - s.a.x) * abx + (p.z - s.a.z) * abz) / L2));
        const d = Math.hypot(s.a.x + abx * k - p.x, s.a.z + abz * k - p.z);
        if (d < 0.6) {
          v.tireGrip[i] = 0.42;
          this.game.hud.center('TIRES BLOWN', 1.5, 'bad');
        }
      });
    }
  }

  // ---------- helicopter ----------
  private ensureHeli(on: boolean): void {
    if (on && !this.heli) {
      const g = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: 0x1a1e26, metalness: 0.5, roughness: 0.5 });
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(1.4, 3.2, 6, 12), mat);
      body.rotation.x = Math.PI / 2;
      g.add(body);
      const tail = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.5, 5), mat);
      tail.position.set(0, 0.3, -4.2);
      g.add(tail);
      const rotor = new THREE.Mesh(new THREE.BoxGeometry(11, 0.06, 0.4), new THREE.MeshStandardMaterial({ color: 0x111111 }));
      rotor.position.y = 1.6;
      g.add(rotor);
      this.heliRotor = rotor;
      const beam = new THREE.Mesh(
        new THREE.ConeGeometry(9, 70, 24, 1, true),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 1.4, 1.2), transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
      );
      beam.position.y = -35;
      g.add(beam);
      const p = this.playerPos();
      g.position.set(p.x - 200, 75, p.z - 200);
      this.game.scene.add(g);
      this.heli = g;
    } else if (!on && this.heli) {
      this.game.scene.remove(this.heli);
      this.heli = null;
    }
  }

  private updateHeli(dt: number): boolean {
    const h = this.heli;
    if (!h) return false;
    const p = this.playerPos();
    const lead = this.game.player.vehicle.body.linvel();
    const target = new THREE.Vector3(p.x + lead.x * 1.5, 70, p.z + lead.z * 1.5);
    const to = target.sub(h.position);
    const desired = to.clone().setLength(Math.min(48, to.length() * 0.6));
    this.heliVel.lerp(desired, Math.min(1, dt * 0.8));
    h.position.addScaledVector(this.heliVel, dt);
    h.rotation.y = Math.atan2(this.heliVel.x, this.heliVel.z);
    if (this.heliRotor) this.heliRotor.rotation.y += dt * 40;
    return Math.hypot(h.position.x - p.x, h.position.z - p.z) < 60;
  }

  // ---------- main loop ----------
  fixedUpdate(dt: number): void {
    for (const u of this.units) {
      const v = u.ent.vehicle;
      if (u.kind === 'block' || !u.driver) v.step(dt, { throttle: 0, brake: 0, steer: 0, handbrake: true, boost: false });
      else v.step(dt, u.driver.update(dt, v));
    }
  }

  postStep(dt: number): void {
    for (const u of this.units) u.ent.vehicle.postStep(dt);
    this.checkSpikes();
  }

  update(dt: number): void {
    if (!this.game.city) return;
    const p = this.playerPos();
    const stars = this.heat.stars;
    const racing = !!this.game.race;

    // line of sight (a few times per second)
    this.losT -= dt;
    if (this.losT <= 0) {
      this.losT = 0.25;
      let seen = false;
      for (const u of this.units) {
        const t = u.ent.vehicle.body.translation();
        u.seesPlayer = u.kind !== 'patrol' || stars > 0 ? this.canSee(new THREE.Vector3(t.x, t.y, t.z), u.ent.vehicle.collider) : false;
        if (u.seesPlayer && u.kind !== 'patrol') seen = true;
        if (u.kind === 'patrol' && stars === 0 && !racing) this.patrolWatch(u);
      }
      this.playerSeen = seen;
    }
    const heliSees = this.updateHeli(dt);
    if (stars > 0 && this.heat.update(dt, this.playerSeen || heliSees, p.x, p.z) === 'evaded') {
      this.onEvaded?.();
    } else if (stars === 0) this.heat.update(dt, false, p.x, p.z);

    // busted
    const pv = this.game.player.vehicle;
    const copNear = this.units.some((u) => {
      if (u.kind === 'patrol') return false;
      const t = u.ent.vehicle.body.translation();
      return Math.hypot(t.x - p.x, t.z - p.z) < 11;
    });
    const speed = this.game.mode === 'car' ? pv.speed : 0;
    if (this.heat.updateBust(dt, copNear, speed)) {
      this.heat.clear();
      this.onBusted?.();
      return;
    }

    // promote patrols to chasers when wanted; keep the right number of units
    if (stars > 0) for (const u of this.units) if (u.kind === 'patrol') u.kind = 'chase';
    const wantChase = stars > 0 ? unitsForStars(stars) : 0;
    const chasers = this.units.filter((u) => u.kind === 'chase');
    const patrols = this.units.filter((u) => u.kind === 'patrol');
    this.spawnT -= dt;
    if (this.spawnT <= 0) {
      this.spawnT = 1.2;
      if (chasers.length < wantChase) {
        const s = this.findSpawn(stars >= 3 ? 110 : 150, 260);
        if (s) this.spawnUnit('chase', s.pos, s.yaw).repathT = 0;
      } else if (stars === 0 && patrols.length < this.patrolCount && !racing) {
        const s = this.findSpawn(180, 340);
        if (s) this.spawnUnit('patrol', s.pos, s.yaw).repathT = 0;
      }
    }
    // roadblocks
    this.blockT -= dt;
    if (stars >= 3 && this.blockT <= 0 && this.heat.mode === 'chase') {
      this.blockT = 28;
      this.placeRoadblock();
    }
    this.ensureHeli(stars >= 5);

    // routing + cleanup
    for (const u of [...this.units]) {
      u.age += dt;
      const t = u.ent.vehicle.body.translation();
      const d = Math.hypot(t.x - p.x, t.z - p.z);
      const visible = this.game.isVisible(new THREE.Vector3(t.x, t.y, t.z));
      u.hiddenT = visible ? 0 : u.hiddenT + dt;
      const surplus = (u.kind === 'chase' && (stars === 0 || chasers.length > wantChase + 1)) || (u.kind === 'patrol' && racing);
      const tooFar = d > (u.kind === 'block' ? 320 : 520);
      if ((tooFar || surplus || (u.kind === 'block' && u.age > 70)) && u.hiddenT > 1.5) {
        this.removeUnit(u);
        continue;
      }
      if (u.driver) {
        u.repathT -= dt;
        if (u.repathT <= 0 || u.driver.finished) this.repath(u);
      }
    }
    if (stars === 0 && this.spikes.length) {
      for (const s of this.spikes) this.game.scene.remove(s.mesh);
      this.spikes = [];
    }
    this.spikes = this.spikes.filter((s) => {
      const far = s.a.distanceTo(p) > 400;
      if (far) this.game.scene.remove(s.mesh);
      return !far;
    });
  }

  /** Patrol cars notice crimes in front of them: speeding, reckless driving. */
  private patrolWatch(u: Unit): void {
    if (!u.seesPlayer || this.game.mode !== 'car') return;
    const t = u.ent.vehicle.body.translation();
    const p = this.playerPos();
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d < 45 && this.game.player.vehicle.kmh > 105) {
      this.game.addHeat(BALANCE.heat.speedingNearCop * 0.5, 'speeding past the police');
    }
  }

  syncVisuals(alpha: number, dt: number): void {
    this.sirenT += dt;
    const on = Math.floor(this.sirenT * 6) % 2 === 0;
    for (const u of this.units) {
      this.game.syncCarVisual(u.ent, alpha);
      const m = u.ent.visual.sirenMats;
      if (m) {
        const active = u.kind !== 'patrol';
        m[0].emissiveIntensity = active ? (on ? 6 : 0.2) : 0.3;
        m[1].emissiveIntensity = active ? (on ? 0.2 : 6) : 0.3;
      }
    }
  }

  /** Is any active (chasing) police unit within radius? Used by traffic to pull over. */
  sirenNear(x: number, z: number, radius = 60): boolean {
    for (const u of this.units) {
      if (u.kind === 'patrol') continue;
      const t = u.ent.vehicle.body.translation();
      if (Math.abs(t.x - x) < radius && Math.abs(t.z - z) < radius) return true;
    }
    return false;
  }

  isPoliceCollider(c: RAPIER.Collider): boolean {
    return this.units.some((u) => u.ent.vehicle.collider === c);
  }

  vehicles() {
    return this.units.map((u) => u.ent.vehicle);
  }

  obstacleList(): { x: number; z: number; r: number; vx: number; vz: number }[] {
    return this.units.map((u) => {
      const t = u.ent.vehicle.body.translation();
      const l = u.ent.vehicle.body.linvel();
      return { x: t.x, z: t.z, r: 2.4, vx: l.x, vz: l.z };
    });
  }

  /** Remove every unit (busted / evaded cleanup). */
  clearAll(): void {
    for (const u of [...this.units]) this.removeUnit(u);
    for (const s of this.spikes) this.game.scene.remove(s.mesh);
    this.spikes = [];
    this.ensureHeli(false);
  }
}
