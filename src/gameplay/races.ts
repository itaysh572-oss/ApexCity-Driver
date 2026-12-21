import * as THREE from 'three';
import { escapeHtml } from '../ui/screens';
import { GhostCar, GhostRecorder, ghostStore, type GhostRun } from './ghost';
import { DEFAULT_SKILL, RouteDriver, type DriverSkill } from '../ai/driver';
import { densify, findPath, nearestNode, routePoints } from '../ai/pathfinding';
import { clamp, formatMoney, formatTime } from '../core/math';
import { Rng } from '../core/rng';
import { BALANCE, racePayout, raceRep } from '../data/balance';
import { CARS, type CarDef } from '../data/cars';
import { RACER_NAMES, type RaceEvent } from '../data/races';
import { computePI } from '../vehicles/upgrades';
import type { CarEntity, Game } from '../game';
import type { CityData, P3 } from '../world/cityGen';

/**
 * Race system: builds a route from a RaceEvent, spawns AI racers on a starting grid, runs the countdown,
 * tracks checkpoints/laps/positions, handles drift scoring, drag shift-light, highway gap battles,
 * and pays out at the finish.
 */
export interface Racer {
  name: string;
  ent: CarEntity | null; // null = the player
  driver: RouteDriver | null;
  progress: number; // metres along the whole route (all laps)
  finishTime: number | null;
  level: number;
  isPlayer: boolean;
  lastIdx: number;
  lap: number;
}

export type RaceState = 'countdown' | 'racing' | 'finished';

export interface RaceResult {
  event: RaceEvent;
  position: number; // 0-based
  time: number;
  cash: number;
  rep: number;
  won: boolean;
  table: { name: string; time: string; me: boolean }[];
  score?: number;
}

export function skillForLevel(level: number, rng: Rng): DriverSkill {
  const L = clamp(level, 1, 10);
  return {
    ...DEFAULT_SKILL,
    cornerFactor: 0.7 + L * 0.033 + rng.range(-0.02, 0.02),
    lookAhead: 0.5 + L * 0.01,
    maxSpeed: 95,
    reaction: 0.16 - L * 0.012,
    mistakeRate: Math.max(0, 0.12 - L * 0.012),
    boostUse: L * 0.02,
    aggression: L / 10,
  };
}

/** Pick an opponent car whose PI is close to the player's (rivals override this). */
export function pickOpponentCar(playerPi: number, rng: Rng, level: number): CarDef {
  const pool = CARS.filter((c) => !c.tags.includes('police') && !c.tags.includes('joke') && !c.tags.includes('bus') && !c.tags.includes('heavy'));
  const target = playerPi + (level - 5) * 12;
  const sorted = [...pool].sort((a, b) => Math.abs(computePI(a) - target) - Math.abs(computePI(b) - target));
  return sorted[rng.int(0, Math.min(4, sorted.length - 1))]!;
}

/** Build a drivable route through the event's waypoints. Returns points and checkpoint indices. */
export function buildRoute(city: CityData, ev: RaceEvent): { points: P3[]; checkpoints: number[]; lapLength: number } {
  const nodes = ev.via.map(([x, z]) => nearestNode(city, x, z));
  const loop = ev.type === 'circuit' || ev.type === 'drift' || ev.type === 'timetrial';
  const seq = loop ? [...nodes, nodes[0]!] : nodes;
  let path: number[] = [];
  for (let i = 0; i < seq.length - 1; i++) {
    const seg = findPath(city, seq[i]!, seq[i + 1]!);
    if (!seg.length) continue;
    path = path.length ? [...path, ...seg.slice(1)] : seg;
  }
  // racing line: slightly right of centre (a racer keeps to its side but cuts corners via the AI)
  let points = routePoints(city, path, (e) => (e.lanes >= 2 ? e.laneWidth * 0.5 + 0.4 : e.laneWidth * 0.35));
  points = smooth(points, 3);
  points = densify(points, 4);
  let lapLength = 0;
  for (let i = 1; i < points.length; i++) lapLength += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.z - points[i - 1]!.z);
  const checkpoints: number[] = [];
  let acc = 0;
  const spacing = ev.type === 'drag' ? 100 : 160;
  for (let i = 1; i < points.length; i++) {
    acc += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.z - points[i - 1]!.z);
    if (acc > spacing && points.length - i > 10) {
      checkpoints.push(i);
      acc = 0;
    }
  }
  checkpoints.push(points.length - 1);
  return { points, checkpoints, lapLength };
}

function smooth(pts: P3[], passes: number): P3[] {
  let p = pts;
  for (let k = 0; k < passes; k++) {
    const q: P3[] = [p[0]!];
    for (let i = 1; i < p.length - 1; i++) {
      q.push({ x: (p[i - 1]!.x + p[i]!.x * 2 + p[i + 1]!.x) / 4, y: (p[i - 1]!.y + p[i]!.y * 2 + p[i + 1]!.y) / 4, z: (p[i - 1]!.z + p[i]!.z * 2 + p[i + 1]!.z) / 4 });
    }
    q.push(p[p.length - 1]!);
    p = q;
  }
  return p;
}

/** Sort racers: finished first by time, then by progress. Exported for unit tests. */
export function rankRacers<T extends { finishTime: number | null; progress: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    if (a.finishTime !== null && b.finishTime !== null) return a.finishTime - b.finishTime;
    if (a.finishTime !== null) return -1;
    if (b.finishTime !== null) return 1;
    return b.progress - a.progress;
  });
}

/** Checkpoints must be passed in order; returns the new next-checkpoint index. Exported for tests. */
export function advanceCheckpoint(nextCp: number, routeIdx: number, checkpoints: number[]): number {
  let n = nextCp;
  while (n < checkpoints.length && routeIdx >= checkpoints[n]!) n++;
  return n;
}

export class RaceSession {
  state: RaceState = 'countdown';
  racers: Racer[] = [];
  points: P3[];
  checkpoints: number[];
  lapLength: number;
  laps: number;
  time = -4; // countdown runs from -4 to 0
  nextCp = 0;
  lap = 1;
  playerIdx = 0;
  driftScore = 0;
  driftChain = 0;
  driftChainTime = 0;
  driftMult = 1;
  result: RaceResult | null = null;
  group = new THREE.Group();
  private gates: THREE.Mesh[] = [];
  private gpsMat: THREE.ShaderMaterial;
  private rng = new Rng(Date.now() & 0xffff);
  private lastCountdown = 99;
  private finishedAt = 0;
  bet = 0;
  shiftLight = false;
  perfectShifts = 0;
  rival: { name: string; carId: string; color: string; level: number } | null = null;
  onFinish: ((r: RaceResult) => void) | null = null;
  ghost: GhostCar | null = null;
  private recorder: GhostRecorder | null = null;
  bestRun: GhostRun | null = null;
  newBest = false;

  constructor(
    public game: Game,
    public event: RaceEvent,
    opts: { rival?: { name: string; carId: string; color: string; level: number }; bet?: number; opponentCar?: { def: CarDef; color: string; level: number; name: string } } = {},
  ) {
    const city = game.city!.data;
    const r = buildRoute(city, event);
    this.points = r.points;
    this.checkpoints = r.checkpoints;
    this.lapLength = r.lapLength;
    this.laps = event.laps ?? 1;
    this.rival = opts.rival ?? null;
    this.bet = opts.bet ?? 0;
    game.scene.add(this.group);
    this.gpsMat = this.buildGps();
    this.buildGates();
    this.setupGrid(opts.opponentCar);
    if (event.type === 'timetrial') {
      this.recorder = new GhostRecorder();
      this.bestRun = ghostStore.load(event.id);
      if (this.bestRun) {
        this.ghost = new GhostCar(game.scene, this.bestRun);
        this.ghost.update(0);
      }
    }
  }

  /** Positions of all race cars except `self` (the player counts too). */
  racerObstacles(self: CarEntity | null): { x: number; z: number; r: number; vx: number; vz: number }[] {
    const out: { x: number; z: number; r: number; vx: number; vz: number }[] = [];
    const add = (v: { body: { translation(): { x: number; z: number }; linvel(): { x: number; z: number } }; spec: { body: { length: number } } }) => {
      const t = v.body.translation();
      const lv = v.body.linvel();
      out.push({ x: t.x, z: t.z, r: v.spec.body.length / 2, vx: lv.x, vz: lv.z });
    };
    if (self) add(this.game.player.vehicle);
    for (const r of this.racers) if (r.ent && r.ent !== self && !r.ent.vehicle.disposed) add(r.ent.vehicle);
    return out;
  }

  private routeTotal(): number {
    return this.lapLength * this.laps;
  }

  private setupGrid(opponentCar?: { def: CarDef; color: string; level: number; name: string }): void {
    const g = this.game;
    const P = this.points;
    const ev = this.event;
    // clear traffic near the start
    if (g.traffic) {
      for (const c of [...g.traffic.cars]) {
        const d = Math.hypot(c.pos.x - P[0]!.x, c.pos.z - P[0]!.z);
        if (d < 90) g.traffic.removeCar(c);
      }
    }
    const heading = (i: number) => Math.atan2(P[i + 1]!.x - P[i]!.x, P[i + 1]!.z - P[i]!.z);
    // Grid slots are laid out along the route itself (two columns, rows 9 m apart, back row at the
    // start line), so every car sits on the road even when the start is at a bend or a T-junction.
    // Extrapolating straight back from the start used to drop cars inside buildings now and then.
    const rows = Math.ceil((ev.opponents + 1) / 2);
    const along = (dist: number) => {
      let acc = 0;
      for (let i = 0; i < P.length - 1; i++) {
        const seg = Math.hypot(P[i + 1]!.x - P[i]!.x, P[i + 1]!.z - P[i]!.z);
        if (acc + seg >= dist) {
          const t = seg > 0 ? (dist - acc) / seg : 0;
          return { x: P[i]!.x + (P[i + 1]!.x - P[i]!.x) * t, y: P[i]!.y + (P[i + 1]!.y - P[i]!.y) * t, z: P[i]!.z + (P[i + 1]!.z - P[i]!.z) * t, yaw: heading(i) };
        }
        acc += seg;
      }
      return { x: P[0]!.x, y: P[0]!.y, z: P[0]!.z, yaw: heading(0) };
    };
    const slot = (k: number) => {
      const row = Math.floor(k / 2);
      const col = k % 2;
      const a = along(2 + (rows - 1 - row) * 9);
      const rx = -Math.cos(a.yaw);
      const rz = Math.sin(a.yaw);
      const lateral = (col === 0 ? 1 : -1) * 2.0;
      return { pos: new THREE.Vector3(a.x + rx * lateral, a.y + 0.7, a.z + rz * lateral), yaw: a.yaw };
    };
    const n = ev.opponents;
    const playerSlot = ev.type === 'drag' ? 0 : n; // player starts at the back (or side by side for drag)
    const ps = slot(playerSlot);
    if (g.mode === 'foot') g.boardCar(g.player);
    g.player.vehicle.reset(ps.pos, ps.yaw);
    g.rig.snap();
    this.racers.push({ name: 'You', ent: null, driver: null, progress: 0, finishTime: null, level: 0, isPlayer: true, lastIdx: 0, lap: 1 });
    const playerPi = computePI(g.player.vehicle.spec);
    const names = [...RACER_NAMES].sort(() => this.rng.next() - 0.5);
    for (let k = 0; k < n; k++) {
      const s = slot(k >= playerSlot ? k + 1 : k);
      const level = this.rival && k === 0 ? this.rival.level : opponentCar ? opponentCar.level : this.rng.int(ev.level[0], ev.level[1]);
      const def = this.rival && k === 0 ? CARS.find((c) => c.id === this.rival!.carId)! : opponentCar ? opponentCar.def : pickOpponentCar(playerPi, this.rng, level);
      const color = this.rival && k === 0 ? this.rival.color : opponentCar ? opponentCar.color : this.rng.pick(def.colors);
      const ent = g.spawnCar(def.id, s.pos, s.yaw, color);
      ent.vehicle.assists = { abs: true, tc: true, stability: true, steerAssist: 0.3, autoGear: true };
      const driver = new RouteDriver(this.points, skillForLevel(level, this.rng));
      driver.loop = this.laps > 1;
      driver.caution = 0.6;
      driver.obstacles = () => [...g.trafficObstacleList(), ...this.racerObstacles(ent), ...(g.police?.obstacleList() ?? [])];
      // Recover a wedged racer out of sight; if it stays wedged (second time within 30 s), recover it anyway
      let lastStuck = -1e9;
      driver.onHardStuck = (pt, nx) => {
        const again = this.time - lastStuck < 30;
        lastStuck = this.time;
        if (again || !g.isVisible(new THREE.Vector3(pt.x, pt.y, pt.z))) ent.vehicle.reset(new THREE.Vector3(pt.x, pt.y + 0.8, pt.z), Math.atan2(nx.x - pt.x, nx.z - pt.z));
      };
      const name = this.rival && k === 0 ? this.rival.name : opponentCar ? opponentCar.name : names[k % names.length]!;
      this.racers.push({ name, ent, driver, progress: 0, finishTime: null, level, isPlayer: false, lastIdx: 0, lap: 1 });
    }
    // Highway battle: rolling start
    if (ev.type === 'highway') {
      this.time = -0.01;
      for (const r of this.racers) {
        const v = r.ent ? r.ent.vehicle : g.player.vehicle;
        const yaw = heading(0);
        v.body.setLinvel({ x: Math.sin(yaw) * 22, y: 0, z: Math.cos(yaw) * 22 }, true);
        for (const w of v.wheels) w.omega = 22 / w.radius;
        v.gear = 3;
      }
    }
    if (g.peds && ev.type !== 'highway') {
      const p0 = P[0]!;
      const yaw = heading(0);
      g.peds.crowd(p0.x + Math.cos(yaw) * 15, p0.z - Math.sin(yaw) * 15, 10, 3.5);
      g.peds.crowd(p0.x - Math.cos(yaw) * 15, p0.z + Math.sin(yaw) * 15, 10, 3.5);
      g.raceCrowd = { x: p0.x, z: p0.z, r: 40 };
    }
    if (ev.type === 'drag') g.player.vehicle.assists.autoGear = false;
  }

  private buildGps(): THREE.ShaderMaterial {
    const P = this.points;
    const pos: number[] = [];
    const sAttr: number[] = [];
    const idx: number[] = [];
    let s = 0;
    const totalLaps = this.laps;
    for (let lap = 0; lap < Math.min(totalLaps, 1); lap++) {
      for (let i = 0; i < P.length; i++) {
        if (i > 0) s += Math.hypot(P[i]!.x - P[i - 1]!.x, P[i]!.z - P[i - 1]!.z);
        const a = P[Math.max(0, i - 1)]!;
        const b = P[Math.min(P.length - 1, i + 1)]!;
        let tx = b.x - a.x;
        let tz = b.z - a.z;
        const L = Math.hypot(tx, tz) || 1;
        tx /= L;
        tz /= L;
        const w = 0.55;
        const y = P[i]!.y + 0.12;
        pos.push(P[i]!.x + tz * w, y, P[i]!.z - tx * w, P[i]!.x - tz * w, y, P[i]!.z + tx * w);
        sAttr.push(s, s);
        if (i > 0) {
          const k = i * 2;
          idx.push(k - 2, k - 1, k, k - 1, k + 1, k);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aS', new THREE.Float32BufferAttribute(sAttr, 1));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uProgress: { value: 0 }, uTime: { value: 0 }, uColor: { value: new THREE.Color(2.2, 0.3, 1.8) } },
      vertexShader: `attribute float aS; varying float vS; void main(){ vS = aS; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform float uProgress; uniform float uTime; uniform vec3 uColor; varying float vS;
        void main(){ float d = vS - uProgress; if (d < 2.0 || d > 260.0) discard;
          float chev = step(0.5, fract(vS / 6.0 - uTime * 0.8));
          float a = (0.35 + chev * 0.5) * (1.0 - smoothstep(180.0, 260.0, d));
          gl_FragColor = vec4(uColor, a); }`,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    this.group.add(mesh);
    return mat;
  }

  private buildGates(): void {
    const geo = new THREE.TorusGeometry(7, 0.35, 8, 32, Math.PI);
    for (let i = 0; i < this.checkpoints.length; i++) {
      const idx = this.checkpoints[i]!;
      const p = this.points[idx]!;
      const q = this.points[Math.max(0, idx - 1)]!;
      const last = i === this.checkpoints.length - 1;
      const m = new THREE.MeshBasicMaterial({ color: last ? new THREE.Color(3, 3, 3) : new THREE.Color(0.2, 2.4, 3), transparent: true, opacity: 0.85, depthWrite: false });
      const gate = new THREE.Mesh(geo, m);
      gate.position.set(p.x, p.y, p.z);
      gate.rotation.y = Math.atan2(p.x - q.x, p.z - q.z) + Math.PI / 2;
      gate.visible = i < 2;
      this.group.add(gate);
      this.gates.push(gate);
    }
  }

  /** Player route progress tracking: nearest route index searched just ahead of the previous one. */
  private trackPlayer(): number {
    const t = this.game.player.vehicle.body.translation();
    const r = this.racers[0]!;
    const P = this.points;
    let best = r.lastIdx;
    let bd = Infinity;
    for (let i = r.lastIdx - 5; i < r.lastIdx + 60; i++) {
      const k = ((i % P.length) + P.length) % P.length;
      if (this.laps === 1 && (i < 0 || i >= P.length)) continue;
      if (i < 0 && r.lap === 1) continue; // on a loop, the end of the lap lies just behind the start line
      const p = P[k]!;
      const d = (p.x - t.x) ** 2 + (p.z - t.z) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (bd > 60 * 60) return r.lastIdx; // off route: keep last progress
    return best;
  }

  private idxDistance(i: number): number {
    // approximate: 4 m per point after densify
    return i * (this.lapLength / Math.max(1, this.points.length - 1));
  }

  fixedUpdate(dt: number): void {
    const g = this.game;
    for (const r of this.racers) {
      if (!r.ent) continue;
      const v = r.ent.vehicle;
      if (this.state === 'countdown') v.step(dt, { throttle: 0.0, brake: 0, steer: 0, handbrake: true, boost: false });
      else if (r.finishTime !== null) v.step(dt, { throttle: 0, brake: 0.6, steer: 0, handbrake: false, boost: false });
      else {
        const input = r.driver!.update(dt, v);
        // mild rubber-banding at low levels only
        if (r.level <= 4) {
          const gap = r.progress - this.racers[0]!.progress;
          if (gap > 150) input.throttle *= 0.75;
          if (gap < -200) input.boost = true;
        }
        v.step(dt, input);
      }
    }
    void g;
  }

  postStep(dt: number): void {
    for (const r of this.racers) r.ent?.vehicle.postStep(dt);
  }

  private introCam = false;
  /** Countdown intro: the camera swings round the grid from the front, then settles behind the player for "1". */
  private updateIntroCam(): void {
    const g = this.game;
    const P = this.points;
    if (this.event.type !== 'highway' && this.time < -1.4 && !g.photo && P.length > 1) {
      const p = g.player.vehicle.body.translation();
      const yaw = Math.atan2(P[1]!.x - P[0]!.x, P[1]!.z - P[0]!.z);
      const k = Math.min(1, Math.max(0, (this.time + 4) / 2.6));
      const e = k * k * (3 - 2 * k);
      const ang = yaw + Math.PI * 0.2 + e * Math.PI * 0.8; // from ahead-left round to behind
      const r = 11 - e * 3;
      g.freeCam = { pos: new THREE.Vector3(p.x + Math.sin(ang) * r, p.y + 1.6 + e * 1.4, p.z + Math.cos(ang) * r), look: new THREE.Vector3(p.x, p.y + 0.9, p.z) };
      this.introCam = true;
    } else if (this.introCam) this.endIntroCam();
  }
  private endIntroCam(): void {
    if (!this.introCam) return;
    this.introCam = false;
    this.game.freeCam = null;
    this.game.rig.snap();
  }

  /** Called every frame. */
  update(dt: number): void {
    const g = this.game;
    this.time += dt;
    this.gpsMat.uniforms.uTime!.value += dt;
    const hud = g.hud;
    const pv = g.player.vehicle;
    if (this.state === 'countdown') {
      // hold the player while revving is allowed
      const n = Math.ceil(-this.time);
      if (n !== this.lastCountdown && n === 4 && this.rival) hud.center(`YOU vs ${escapeHtml(this.rival.name.toUpperCase())}`, 0.95, 'good');
      if (n !== this.lastCountdown && n >= 1 && n <= 3) {
        hud.center(String(n), 0.9);
        g.sfxCountdown(false);
      }
      this.lastCountdown = n;
      pv.body.setLinvel({ x: 0, y: pv.body.linvel().y, z: 0 }, true);
      this.updateIntroCam();
      if (this.time >= 0) {
        this.state = 'racing';
        this.time = 0;
        hud.center('GO!', 1, 'good');
        g.sfxCountdown(true);
      }
    }
    // progress
    const total = this.routeTotal();
    const pr = this.racers[0]!;
    const idx = this.trackPlayer();
    if (this.laps > 1 && idx - pr.lastIdx < -this.points.length / 2) pr.lap++;
    pr.lastIdx = idx;
    const lapIdx = ((idx % this.points.length) + this.points.length) % this.points.length;
    pr.progress = this.idxDistance(lapIdx) + (pr.lap - 1) * this.lapLength;
    for (const r of this.racers) {
      if (!r.driver) continue;
      if (this.laps > 1 && r.driver.idx - r.lastIdx < -this.points.length / 2) r.lap++;
      r.lastIdx = r.driver.idx;
      r.progress = this.idxDistance(r.driver.idx) + (r.lap - 1) * this.lapLength;
      if (r.finishTime === null && this.state === 'racing' && r.progress >= total - 8) {
        r.finishTime = this.time;
        r.driver.finished = true;
      }
    }
    this.ghost?.update(Math.max(0, this.time));
    if (this.state === 'racing' && this.recorder && pr.finishTime === null) {
      const t = pv.body.translation();
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(pv.currQuat);
      this.recorder.sample(this.time, t.x, t.y, t.z, Math.atan2(f.x, f.z));
    }
    if (this.state === 'racing') {
      // checkpoints (current lap)
      const before = this.nextCp;
      this.nextCp = advanceCheckpoint(this.nextCp, lapIdx, this.checkpoints);
      if (this.nextCp !== before && this.nextCp < this.checkpoints.length) g.sfxCheckpoint();
      if (this.nextCp >= this.checkpoints.length) {
        if (this.lap < this.laps) {
          this.lap++;
          this.nextCp = 0;
          hud.center(this.lap === this.laps ? 'FINAL LAP' : `LAP ${this.lap}`, 1.5, 'small');
        } else if (pr.finishTime === null) {
          pr.finishTime = this.time;
          this.finishedAt = this.time;
        }
      }
      this.gates.forEach((gt, i) => (gt.visible = i >= this.nextCp && i < this.nextCp + 2));
      this.gpsMat.uniforms.uProgress!.value = this.idxDistance(lapIdx);
      // type-specific
      if (this.event.type === 'drift') this.updateDrift(dt);
      if (this.event.type === 'drag') this.updateDrag();
      if (this.event.type === 'highway') this.updateHighway();
      if (this.event.timeLimit && this.time > this.event.timeLimit && pr.finishTime === null) {
        pr.finishTime = Infinity;
        this.finishedAt = this.time;
      }
      if (pr.finishTime !== null && (this.time - this.finishedAt > 6 || this.racers.every((r) => r.finishTime !== null))) this.finish();
    }
    this.updateHud();
  }

  private updateDrift(dt: number): void {
    const v = this.game.player.vehicle;
    if (v.drifting) {
      const deg = (Math.abs(v.driftAngle) * 180) / Math.PI;
      this.driftChain += deg * Math.abs(v.speed) * dt * 2.2;
      this.driftChainTime += dt;
      this.driftMult = 1 + Math.min(4, Math.floor(this.driftChainTime / 2));
    } else if (this.driftChain > 0) {
      this.driftChainTime -= dt * 2;
      if (this.driftChainTime < -0.6) {
        this.driftScore += Math.round(this.driftChain * this.driftMult);
        this.game.hud.center(`+${Math.round(this.driftChain * this.driftMult)}`, 1, 'small good');
        this.driftChain = 0;
        this.driftChainTime = 0;
        this.driftMult = 1;
      }
    }
  }

  /** Called on a hard impact during drift events: the chain is lost. */
  crash(): void {
    if (this.event.type === 'drift' && this.driftChain > 0) {
      this.game.hud.center('CHAIN LOST', 1, 'small');
      this.driftChain = 0;
      this.driftChainTime = 0;
      this.driftMult = 1;
    }
  }

  private updateDrag(): void {
    const v = this.game.player.vehicle;
    const r = v.rpm / v.spec.redline;
    this.shiftLight = r > 0.88;
    if (v.justShifted > 0.2 && v.lastShiftDir > 0) {
      const at = this.lastShiftRpm;
      if (at > 0.88 && at < 0.98) {
        this.perfectShifts++;
        this.game.hud.center('PERFECT SHIFT', 0.8, 'small good');
        v.boost = Math.min(v.boostCapacity, v.boost + 15);
      } else if (at < 0.8) this.game.hud.center('EARLY SHIFT', 0.8, 'small');
      v.justShifted = 0.19;
    }
    this.lastShiftRpm = r;
  }
  private lastShiftRpm = 0;

  private updateHighway(): void {
    const me = this.racers[0]!;
    const opp = this.racers[1];
    if (!opp) return;
    const gap = me.progress - opp.progress;
    if (gap > 300 && me.finishTime === null) {
      me.finishTime = this.time;
      opp.finishTime = this.time + 10;
      this.finishedAt = this.time;
    } else if (gap < -300 && opp.finishTime === null) {
      opp.finishTime = this.time;
      me.finishTime = this.time + 10;
      this.finishedAt = this.time;
    }
  }

  private updateHud(): void {
    const g = this.game;
    if (this.state === 'finished') return;
    const ranked = rankRacers(this.racers);
    const pos = ranked.indexOf(this.racers[0]!) + 1;
    const n = this.racers.length;
    const ev = this.event;
    let html = `<div style="color:#ff2b6a;font-weight:700;letter-spacing:2px">${ev.name.toUpperCase()}</div>`;
    if (ev.type === 'drift') {
      html += `<b>${Math.round(this.driftScore)}</b> / ${ev.targetScore}<br>Chain ${Math.round(this.driftChain)} x${this.driftMult}<br>`;
    } else if (n > 1) {
      html += `<b>${pos}</b>/${n}<br>`;
    }
    if (this.laps > 1) html += `Lap ${Math.min(this.lap, this.laps)}/${this.laps}<br>`;
    html += `${formatTime(Math.max(0, this.time))}`;
    if (ev.timeLimit) html += ` / ${formatTime(ev.timeLimit)}`;
    if (ev.type === 'timetrial') html += `<br><span style="color:#8fe8ff">${this.bestRun ? `Ghost best ${formatTime(this.bestRun.time)}` : 'No ghost yet: set a time'}</span>`;
    if (n > 1 && ev.type !== 'drift') {
      const other = pos === 1 ? ranked[1] : ranked[0];
      if (other) {
        const gap = Math.round(this.racers[0]!.progress - other.progress);
        html += `<br>Gap ${gap >= 0 ? '+' : ''}${gap} m (${other.name})`;
      }
    }
    if (ev.type === 'drag') html += `<br><span style="color:${this.shiftLight ? '#7dff5a' : '#555'};font-size:28px">● SHIFT</span>`;
    g.hud.setRace(html);
  }

  private finish(): void {
    if (this.state === 'finished') return;
    this.state = 'finished';
    const g = this.game;
    const ev = this.event;
    const ranked = rankRacers(this.racers);
    let position = ranked.indexOf(this.racers[0]!);
    const me = this.racers[0]!;
    const time = me.finishTime ?? this.time;
    let won = position === 0;
    if (ev.type === 'drift') {
      this.driftScore += Math.round(this.driftChain * this.driftMult);
      won = this.driftScore >= (ev.targetScore ?? 0);
      position = won ? 0 : 1;
    }
    if (ev.type === 'timetrial') {
      won = time <= (ev.timeLimit ?? Infinity);
      position = won ? 0 : 1;
      if (this.recorder && me.finishTime !== null && isFinite(me.finishTime) && (!this.bestRun || time < this.bestRun.time)) {
        const o = g.player.owned;
        ghostStore.save(ev.id, this.recorder.finish(time, o?.id ?? 'rapace-moineau', o?.color ?? '#b8322c'));
        this.newBest = true;
        g.hud.toast(this.bestRun ? `New best time! ${formatTime(this.bestRun.time - time)} faster than your ghost.` : 'Time set. Your ghost will race you next time.', 5);
      }
    }
    const pi = computePI(g.player.vehicle.spec);
    const mult = ev.payoutMult * (this.rival ? 2.5 : 1);
    let cash = racePayout(position, pi, mult);
    const rep = raceRep(position, mult * 1.2);
    if (this.bet > 0) cash += won ? this.bet : -this.bet;
    const table = ranked.map((r) => ({ name: r.name, time: r.finishTime === null || !isFinite(r.finishTime) ? 'DNF' : formatTime(r.finishTime), me: r.isPlayer }));
    this.result = { event: ev, position, time, cash, rep, won, table, score: ev.type === 'drift' ? this.driftScore : undefined };
    g.hud.setRace('');
    g.hud.center(won ? 'YOU WIN!' : `P${position + 1}`, 2.5, won ? 'good' : '');
    void BALANCE;
    void formatMoney;
    this.onFinish?.(this.result);
  }

  /** Remove all race objects. */
  dispose(): void {
    this.endIntroCam();
    const g = this.game;
    for (const r of this.racers) if (r.ent) g.removeCar(r.ent);
    this.ghost?.dispose(g.scene);
    this.ghost = null;
    g.scene.remove(this.group);
    g.hud.setRace('');
    g.raceCrowd = null;
    g.applyAssists();
  }

  vehicles() {
    return this.racers.filter((r) => r.ent).map((r) => r.ent!.vehicle);
  }

  syncVisuals(alpha: number): void {
    for (const r of this.racers) if (r.ent) this.game.syncCarVisual(r.ent, alpha);
  }
}
