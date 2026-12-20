import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { RouteDriver } from './ai/driver';
import { findPath, nearestNode, rightLane, routePoints } from './ai/pathfinding';
import { TrafficSystem, type TrafficHost } from './ai/traffic';
import { TrafficLights } from './ai/trafficLights';
import { PedestrianSystem } from './ai/pedestrians';
import { ParkedCars, type ParkedCar } from './ai/parked';
import { PlayerCharacter } from './gameplay/onFoot';
import { Bubbles } from './ui/bubbles';
import { RaceSession, type RaceResult } from './gameplay/races';
import { RACES, type RaceEvent } from './data/races';
import { Screens, escapeHtml } from './ui/screens';
import { openChop, openDealer, openGarage, openSpray, openTuning } from './ui/shops';
import { openPhone } from './ui/phone';
import { ApexController } from './gameplay/apexController';
import { RIVALS } from './data/rivals';
import { formatMoney } from './core/math';
import type { TrafficCar } from './ai/traffic';
import { CameraRig } from './core/cameraRig';
import { autoPreset, Graphics, type QualityPreset } from './core/graphics';
import { Input } from './core/input';
import { clamp } from './core/math';
import { Rng } from './core/rng';
import { getCar, type CarDef } from './data/cars';
import { districtAt } from './data/districts';
import { makeCar, newProfile, repInfo, storage, type OwnedCar, type Profile } from './gameplay/state';
import { DebugMenu, type DebugHost } from './ui/debug';
import { Hud } from './ui/hud';
import { districtName, MapRenderer, type Blip } from './ui/minimap';
import { createCarVisual, syncWheels, type CarVisual } from './vehicles/carGenerator';
import { applyUpgrades } from './vehicles/upgrades';
import { ASSIST_PRESETS, Vehicle, type VehicleInput } from './vehicles/vehicle';
import { City } from './world/city';
import type { P3 } from './world/cityGen';
import { nearestRoadPoint } from './world/cityGen';
import { Environment, type WeatherKind } from './world/environment';
import { buildTestTrack, dynamicProps } from './world/testTrack';

export const FIXED_DT = 1 / 60;

export interface CarEntity {
  vehicle: Vehicle;
  visual: CarVisual;
  owned?: OwnedCar;
}

/** A per-frame system (traffic, pedestrians, races, police...). */
export interface GameSystem {
  fixedUpdate?(dt: number): void;
  update?(dt: number): void;
}

/** Top-level game object: owns renderer, physics, input and all systems. */
export class Game implements DebugHost {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  rig: CameraRig;
  input: Input;
  physics!: RAPIER.World;
  hud: Hud;
  gfx!: Graphics;
  env!: Environment;
  player!: CarEntity;
  container: HTMLElement;
  city: City | null = null;
  map: MapRenderer | null = null;
  profile: Profile;
  params = new URLSearchParams(location.search);
  systems: GameSystem[] = [];
  debug!: DebugMenu;
  time = 0;
  private acc = 0;
  private last = performance.now();
  frame = 0;
  fps = 60;
  paused = false;
  autopilot: ((dt: number) => VehicleInput) | null = null;
  nanDetected = false;
  stepsRun = 0;
  route: P3[] | null = null;
  waypoint: { x: number; z: number } | null = null;
  apex: ApexController | null = null;
  private wpTimer = 0;

  setWaypoint(x: number, z: number): void {
    this.waypoint = { x, z };
    this.wpTimer = 0;
    this.hud?.toast('GPS route set');
  }

  clearWaypoint(): void {
    this.waypoint = null;
    if (!this.autopilot) this.route = null;
  }

  /** Recompute the GPS route to the waypoint every 1.5 s. */
  private updateWaypoint(dt: number): void {
    if (!this.waypoint || !this.city || this.autopilot || this.race) return;
    const p = this.playerFocus();
    const wp = this.waypoint;
    if (Math.hypot(wp.x - p.x, wp.z - p.z) < 25) {
      this.hud.toast('You have arrived');
      this.clearWaypoint();
      return;
    }
    this.wpTimer -= dt;
    if (this.wpTimer > 0) return;
    this.wpTimer = 1.5;
    const city = this.city.data;
    const path = findPath(city, nearestNode(city, p.x, p.z), nearestNode(city, wp.x, wp.z));
    this.route = [{ x: p.x, y: p.y, z: p.z }, ...routePoints(city, path, (e) => rightLane(e)), { x: wp.x, y: p.y, z: wp.z }];
  }
  aiLines = false;
  rng = new Rng(Date.now() & 0xffff);
  private miniCtx!: CanvasRenderingContext2D;
  private districtEl!: HTMLDivElement;
  private clockEl!: HTMLDivElement;
  freeCam: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null;
  eventQueue!: RAPIER.EventQueue;
  traffic: TrafficSystem | null = null;
  peds: PedestrianSystem | null = null;
  parked: ParkedCars | null = null;
  character!: PlayerCharacter;
  bubbles!: Bubbles;
  mode: 'car' | 'foot' = 'car';
  abandoned: CarEntity | null = null;
  mouseDX = 0;
  mouseDY = 0;
  lockpick: { car: ParkedCar; t: number } | null = null;
  footJump = false;
  race: RaceSession | null = null;
  screens!: Screens;
  raceMarkers: { ev: RaceEvent; x: number; y: number; z: number; mesh: THREE.Mesh }[] = [];
  lights: TrafficLights | null = null;
  impactCallbacks: ((c1: RAPIER.Collider, c2: RAPIER.Collider, force: number) => void)[] = [];

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false, depth: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.className = 'three';
    this.renderer.info.autoReset = false;
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.3, 9000);
    this.rig = new CameraRig(this.camera);
    this.input = new Input();
    this.hud = new Hud(container);
    this.profile = storage.load() ?? newProfile();
    window.addEventListener('resize', () => this.onResize());
  }

  async init(onProgress?: (p: number, label: string) => void): Promise<void> {
    await RAPIER.init();
    this.physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.physics.timestep = FIXED_DT;
    this.eventQueue = new RAPIER.EventQueue(true);
    this.env = new Environment(this.renderer, this.scene);
    this.env.hour = this.params.has('hour') ? Number(this.params.get('hour')) : this.profile.hour;
    this.env.dayLengthMinutes = this.profile.settings.dayLengthMinutes;
    const q = this.profile.settings.graphics;
    const preset: QualityPreset = (this.params.get('quality') as QualityPreset) || (q === 'auto' ? autoPreset(this.renderer) : q);
    this.gfx = new Graphics(this.renderer, this.scene, this.camera, preset);

    let spawn: { pos: THREE.Vector3; yaw: number };
    if (this.params.get('map') === 'test') {
      spawn = buildTestTrack(this.scene, this.physics);
    } else {
      const t0 = performance.now();
      this.city = new City();
      this.city.build(this.physics, onProgress);
      this.city.drawDistance = this.gfx.settings.drawDistance;
      this.scene.add(this.city.group);
      const sp = this.profile.position ?? this.city.data.spawn;
      const road = nearestRoadPoint(this.city.data.nodes, this.city.data.edges, sp.x, sp.z);
      spawn = { pos: new THREE.Vector3(road.x, road.y + 0.7, road.z), yaw: road.yaw };
      console.log(`City built in ${(performance.now() - t0).toFixed(0)} ms: ${this.city.buildingCount} buildings`);
      this.scene.add(createOcean());
      this.map = new MapRenderer(this.city.data);
      this.lights = new TrafficLights(this.city.data);
      this.scene.add(this.lights.group);
      this.traffic = new TrafficSystem(this.trafficHost());
      this.traffic.density = this.gfx.settings.trafficDensity;
      this.systems.push(this.traffic);
      this.peds = new PedestrianSystem(this.pedHost());
      this.peds.density = this.gfx.settings.pedDensity;
      this.scene.add(this.peds.group);
      this.systems.push(this.peds);
      this.parked = new ParkedCars(() => this.physics, this.scene, this.city.data);
    }
    const owned = this.currentOwned();
    this.player = this.spawnOwnedCar(owned, spawn.pos, spawn.yaw);
    this.applyAssists();
    this.buildDomUi();
    this.debug = new DebugMenu(this.container, this, RIVALS.map((r) => `#${r.rank} ${r.name}`));
    this.character = new PlayerCharacter(this.physics, spawn.pos);
    this.bubbles = new Bubbles(this.hud.root);
    this.screens = new Screens(this.container);
    this.screens.onOpenChange = (open) => {
      this.paused = open && !this.race;
      this.input.enabled = !open;
    };
    this.extraVehicles.push(() => this.race?.vehicles() ?? []);
    this.buildRaceMarkers();
    if (this.city) this.apex = new ApexController(this);
    this.renderer.domElement.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === this.renderer.domElement || e.buttons) {
        this.mouseDX += e.movementX;
        this.mouseDY += e.movementY;
      }
    });
    this.renderer.domElement.addEventListener('click', () => {
      if (this.mode === 'foot' && !this.paused) this.renderer.domElement.requestPointerLock?.();
    });
    this.physics.step(); // build query structures before the first raycasts
    this.traffic?.populate();
    onProgress?.(1, 'Ready');
  }

  currentOwned(): OwnedCar {
    return this.profile.garage.find((c) => c.uid === this.profile.currentCar) ?? this.profile.garage[0]!;
  }

  applyAssists(): void {
    const preset = this.profile.settings.assistPreset;
    this.player.vehicle.assists = { ...ASSIST_PRESETS[preset], autoGear: !this.profile.settings.manualGears };
    this.hud.setAssist(preset.toUpperCase() + (this.profile.settings.manualGears ? ' · MANUAL' : ''));
    this.hud.units = this.profile.settings.units;
  }

  headlights: THREE.SpotLight[] = [];
  attachHeadlights(c: CarEntity): void {
    for (const h of this.headlights) {
      h.parent?.remove(h);
      h.target.parent?.remove(h.target);
    }
    this.headlights = [];
    const B = c.visual.def.body;
    for (const sx of [1, -1]) {
      const l = new THREE.SpotLight(0xfff1d6, 0, 70, 0.42, 0.55, 1.4);
      l.position.set(sx * B.width * 0.33, B.noseH * B.height - B.wheelRadius, B.length / 2);
      l.target.position.set(sx * B.width * 0.2, -B.wheelRadius, B.length / 2 + 20);
      c.visual.root.add(l, l.target);
      this.headlights.push(l);
    }
  }

  spawnOwnedCar(o: OwnedCar, pos: THREE.Vector3, yaw: number): CarEntity {
    const def = getCar(o.id);
    const spec = applyUpgrades(def, o.upgrades, o.tuning);
    const vehicle = new Vehicle(this.physics, spec, pos, yaw);
    vehicle.damage = o.damage;
    const visual = createCarVisual(def, { color: o.color, finish: o.finish, rimDark: o.rimDark, underglow: o.underglow });
    this.scene.add(visual.root);
    return { vehicle, visual, owned: o };
  }

  spawnCar(id: string, pos: THREE.Vector3, yaw: number, color?: string): CarEntity {
    const def = getCar(id);
    const vehicle = new Vehicle(this.physics, applyUpgrades(def), pos, yaw);
    const visual = createCarVisual(def, { color: color ?? def.colors[0] });
    this.scene.add(visual.root);
    return { vehicle, visual };
  }

  removeCar(c: CarEntity): void {
    this.scene.remove(c.visual.root);
    c.vehicle.dispose();
  }

  private buildDomUi(): void {
    const mini = document.createElement('div');
    mini.className = 'minimap';
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    mini.appendChild(cv);
    this.hud.root.appendChild(mini);
    this.miniCtx = cv.getContext('2d')!;
    this.districtEl = document.createElement('div');
    this.districtEl.className = 'district-name';
    this.clockEl = document.createElement('div');
    this.clockEl.className = 'clock';
    this.hud.root.append(this.districtEl, this.clockEl);
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.gfx?.resize();
  }

  start(): void {
    const loop = () => {
      requestAnimationFrame(loop);
      try {
        this.tick();
      } catch (e) {
        console.error(e);
      }
    };
    requestAnimationFrame(loop);
  }

  /** Run fixed physics steps without rendering (used by automated tests). */
  simulate(seconds: number): void {
    const steps = Math.round(seconds / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      this.fixedStep(FIXED_DT);
      if (i % 6 === 0) for (const s of this.systems) s.update?.(FIXED_DT * 6);
    }
  }

  playerInput(dt: number): VehicleInput {
    if (this.autopilot) return this.autopilot(dt);
    return this.input.controls();
  }

  private fixedStep(dt: number): void {
    const p = this.player.vehicle;
    const parkedInput = { throttle: 0, brake: 0, steer: 0, handbrake: true, boost: false };
    const input = this.mode === 'car' ? this.playerInput(dt) : parkedInput;
    p.step(dt, input);
    if (this.abandoned) {
      this.abandoned.vehicle.step(dt, parkedInput);
    }
    if (this.mode === 'foot') {
      this.character.update(dt, this.input.controls(), this.rig.orbitYaw, this.footJump);
      this.footJump = false;
    }
    for (const s of this.systems) s.fixedUpdate?.(dt);
    this.race?.fixedUpdate(dt);
    this.physics.step(this.eventQueue);
    p.postStep(dt);
    this.race?.postStep(dt);
    this.abandoned?.vehicle.postStep(dt);
    this.eventQueue.drainContactForceEvents((ev) => {
      const c1 = this.physics.getCollider(ev.collider1());
      const c2 = this.physics.getCollider(ev.collider2());
      if (!c1 || !c2) return;
      const f = ev.totalForceMagnitude();
      this.onImpact(c1, c2, f);
    });
    for (const d of dynamicProps) {
      const t = d.body.translation();
      const r = d.body.rotation();
      d.mesh.position.set(t.x, t.y, t.z);
      d.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
    if (p.hasNaN()) {
      this.nanDetected = true;
      console.warn('NaN in player physics, resetting car');
      this.resetPlayerToRoad();
    }
    if (p.body.translation().y < -30) this.resetPlayerToRoad();
    this.time += dt;
    this.stepsRun++;
  }

  onImpact(c1: RAPIER.Collider, c2: RAPIER.Collider, force: number): void {
    const playerCol = this.player.vehicle.collider;
    const isPlayer = c1 === playerCol || c2 === playerCol;
    if (this.traffic) {
      const other = c1 === playerCol ? c2 : c1;
      const hit = this.traffic.handleImpact(other, force);
      if (hit && isPlayer) {
        this.rig.shake = Math.min(0.6, this.rig.shake + force / (this.player.vehicle.spec.mass * 40));
      }
    }
    if (isPlayer) {
      const g = force / this.player.vehicle.spec.mass;
      if (g > 20) this.race?.crash();
      if (g > 15) {
        this.player.vehicle.damage = Math.min(100, this.player.vehicle.damage + (g - 15) * 0.15);
        this.rig.shake = Math.min(0.8, this.rig.shake + g * 0.004);
      }
    }
    for (const cb of this.impactCallbacks) cb(c1, c2, force);
  }

  trafficHost(): TrafficHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const game = this;
    const pv = new THREE.Vector3();
    const pp = new THREE.Vector3();
    return {
      get physics() {
        return game.physics;
      },
      scene: this.scene,
      city: this.city!.data,
      lights: this.lights!,
      camera: this.camera,
      playerPos: () => pp.copy(game.playerFocus()),
      playerVel: () => {
        const v = game.player.vehicle.body.linvel();
        return pv.set(v.x, v.y, v.z);
      },
      playerHeading: () => {
        const f = new THREE.Vector3(0, 0, 1).applyQuaternion(game.player.vehicle.currQuat);
        return Math.atan2(f.x, f.z);
      },
      obstacles: () => game.obstacles(),
      sirensNear: (x, z) => game.sirensNear(x, z),
      night: () => game.env.night,
      onHonk: (c) => game.onTrafficHonk(c.pos),
      onWreck: () => {},
    };
  }

  /** Things traffic must not drive into: the player car (+ racers, police, peds added by other systems). */
  extraObstacles: (() => { x: number; z: number; r: number; vx: number; vz: number; isPed?: boolean }[])[] = [];
  obstacles(): { x: number; z: number; r: number; vx: number; vz: number; isPed?: boolean }[] {
    const t = this.player.vehicle.body.translation();
    const v = this.player.vehicle.body.linvel();
    const out: { x: number; z: number; r: number; vx: number; vz: number; isPed?: boolean }[] = [{ x: t.x, z: t.z, r: this.player.vehicle.spec.body.length / 2, vx: v.x, vz: v.z }];
    if (this.abandoned) {
      const a = this.abandoned.vehicle.body.translation();
      out.push({ x: a.x, z: a.z, r: this.abandoned.vehicle.spec.body.length / 2, vx: 0, vz: 0 });
    }
    if (this.mode === 'foot') out.push({ x: this.character.position.x, z: this.character.position.z, r: 0.4, vx: 0, vz: 0, isPed: true });
    if (this.peds) out.push(...this.peds.roadObstacles());
    if (this.race) {
      for (const v of this.race.vehicles()) {
        const rt = v.body.translation();
        const rv = v.body.linvel();
        out.push({ x: rt.x, z: rt.z, r: v.spec.body.length / 2, vx: rv.x, vz: rv.z });
      }
    }
    for (const f of this.extraObstacles) out.push(...f());
    return out;
  }
  sirensNear(_x: number, _z: number): boolean {
    return false;
  }
  onTrafficHonk(_pos: THREE.Vector3): void {}

  /** World position of whatever the player currently controls. */
  playerFocus(): THREE.Vector3 {
    if (this.mode === 'foot') return this.character.position;
    const t = this.player.vehicle.body.translation();
    return new THREE.Vector3(t.x, t.y, t.z);
  }

  syncCarVisual(c: CarEntity, alpha: number): void {
    const pos = new THREE.Vector3();
    const q = new THREE.Quaternion();
    c.vehicle.interpolated(alpha, pos, q);
    c.visual.root.position.copy(pos);
    c.visual.root.quaternion.copy(q);
    syncWheels(c.visual, c.vehicle.wheels, c.vehicle.spec.suspTravel);
    c.visual.brakeMat.emissiveIntensity = 0.3 + c.vehicle.brakeLight * 2;
  }

  pedHost() {
    return {
      city: this.city!.data,
      lights: this.lights!,
      playerPos: () => this.playerFocus(),
      vehicles: () => {
        const out: { x: number; z: number; vx: number; vz: number; r: number; yaw: number; isPlayer: boolean }[] = [];
        const add = (v: Vehicle, isPlayer: boolean) => {
          const t = v.body.translation();
          const lv = v.body.linvel();
          const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
          // two sample points (front and back) approximate the car's length
          const half = v.spec.body.length * 0.3;
          out.push({ x: t.x + f.x * half, z: t.z + f.z * half, vx: lv.x, vz: lv.z, r: v.spec.body.width * 0.55, yaw: Math.atan2(f.x, f.z), isPlayer });
          out.push({ x: t.x - f.x * half, z: t.z - f.z * half, vx: lv.x, vz: lv.z, r: v.spec.body.width * 0.55, yaw: Math.atan2(f.x, f.z), isPlayer });
        };
        add(this.player.vehicle, this.mode === 'car');
        for (const f of this.extraVehicles) for (const v of f()) add(v, false);
        if (this.traffic) {
          for (const c of this.traffic.cars) {
            out.push({ x: c.pos.x, z: c.pos.z, vx: Math.sin(c.yaw) * c.speed, vz: Math.cos(c.yaw) * c.speed, r: c.def.body.length * 0.45, yaw: c.yaw, isPlayer: false });
          }
        }
        return out;
      },
      onBark: (ped: { pos: THREE.Vector3 }, text: string) => this.bubbles.say(text, ped.pos, () => ped.pos),
      onPedHit: (_ped: unknown, speed: number, byPlayer: boolean) => {
        if (byPlayer) {
          this.rig.shake = Math.min(0.5, this.rig.shake + 0.15);
          this.addHeat(0.5, 'hit a pedestrian');
          void speed;
        }
      },
      night: () => this.env.night,
      rain: () => this.env.rain,
      playerDrifting: () => this.mode === 'car' && this.player.vehicle.drifting,
      raceCrowd: () => this.raceCrowd,
    };
  }
  extraVehicles: (() => Vehicle[])[] = [];
  raceCrowd: { x: number; z: number; r: number } | null = null;

  addHeat(_amount: number, _reason: string): void {}

  horn(): void {
    const p = this.playerFocus();
    this.peds?.horn(p.x, p.z);
    this.onHorn();
  }
  onHorn(): void {}

  /** F: exit the car, or enter / carjack / steal the nearest car. */
  enterExit(): void {
    if (!this.city) return;
    if (this.mode === 'car') {
      const v = this.player.vehicle;
      if (Math.abs(v.speed) > 4) {
        this.hud.toast('Slow down to get out');
        return;
      }
      const t = v.body.translation();
      const left = new THREE.Vector3(1.6 + v.spec.body.width / 2 - 0.6, 0, 0.3).applyQuaternion(v.currQuat);
      this.character.teleport(new THREE.Vector3(t.x + left.x, t.y, t.z + left.z), Math.atan2(left.x, left.z));
      this.character.setActive(true);
      if (this.peds) this.peds.extra = [this.character.ped];
      this.mode = 'foot';
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
      this.rig.orbitYaw = Math.atan2(f.x, f.z);
      this.rig.snap();
      return;
    }
    // on foot: find something to enter
    const p = this.character.position;
    const own = this.player.vehicle.body.translation();
    if (Math.hypot(own.x - p.x, own.z - p.z) < 4) return this.boardCar(this.player);
    if (this.abandoned) {
      const a = this.abandoned.vehicle.body.translation();
      if (Math.hypot(a.x - p.x, a.z - p.z) < 4) {
        const prev = this.player;
        this.player = this.abandoned;
        this.abandoned = prev;
        return this.boardCar(this.player);
      }
    }
    if (this.traffic) {
      let best: TrafficCar | null = null;
      let bd = 4.5;
      for (const c of this.traffic.cars) {
        const d = Math.hypot(c.pos.x - p.x, c.pos.z - p.z);
        if (d < bd && c.speed < 6) {
          bd = d;
          best = c;
        }
      }
      if (best) return this.carjack(best);
    }
    if (this.parked) {
      const pc = this.parked.nearest(p.x, p.z, 4);
      if (pc) {
        this.lockpick = { car: pc, t: 0 };
        this.hud.toast('Breaking in...');
      }
    }
  }

  boardCar(c: CarEntity): void {
    this.character.setActive(false);
    if (this.peds) this.peds.extra = [];
    this.mode = 'car';
    this.player = c;
    this.applyAssists();
    if (document.pointerLockElement) document.exitPointerLock();
    this.rig.snap();
  }

  /** Replace the current car with a new one; the old one is left parked in the world. */
  takeNewCar(def: CarDef, color: string, pos: THREE.Vector3, yaw: number, stolen: boolean): void {
    if (this.abandoned) this.removeCar(this.abandoned);
    this.abandoned = this.player;
    const o = makeCar(def.id, color, stolen);
    const ent = this.spawnOwnedCar(o, pos, yaw);
    ent.owned = o;
    this.boardCar(ent);
    this.profile.stats.carsStolen += stolen ? 1 : 0;
  }

  carjack(c: TrafficCar): void {
    if (!this.traffic) return;
    const pos = new THREE.Vector3(c.pos.x, c.pos.y + c.def.body.wheelRadius + 0.05, c.pos.z);
    const yaw = c.yaw;
    const def = c.def;
    const color = c.color;
    this.traffic.removeCar(c);
    // the driver bails out and runs
    if (this.peds) {
      const door = new THREE.Vector3(Math.cos(yaw) * 1.6, 0, -Math.sin(yaw) * 1.6);
      const ped = this.peds.create(new THREE.Vector3(pos.x + door.x, 0.15, pos.z + door.z), [{ x: pos.x, z: pos.z }, { x: pos.x, z: pos.z }, { x: pos.x, z: pos.z }, { x: pos.x, z: pos.z }], 0);
      ped.state = 'flee';
      ped.yaw = Math.atan2(door.x, door.z);
      this.peds.bark(ped, ['HEY! THAT IS MY CAR!', 'Help! Carjacker!', 'Not again!'], 1);
    }
    this.addHeat(1.4, 'carjacking');
    this.takeNewCar(def, color, pos, yaw, true);
    this.hud.toast('Car stolen! Lose the heat, then visit the chop shop or a garage to keep it.');
  }

  private updateInteractionPrompt(dt: number): void {
    if (this.lockpick) {
      const lp = this.lockpick;
      const p = this.character.position;
      if (this.mode !== 'foot' || Math.hypot(lp.car.spot.x - p.x, lp.car.spot.z - p.z) > 5) {
        this.lockpick = null;
      } else {
        lp.t += dt;
        this.hud.setPrompt(`Breaking in... ${Math.min(100, Math.round((lp.t / 2) * 100))}%`);
        if (lp.t > 2) {
          this.lockpick = null;
          const s = lp.car.spot;
          const alarm = this.rng.chance(0.35);
          this.parked!.take(lp.car);
          if (alarm) {
            this.addHeat(1, 'car alarm');
            this.hud.toast('The alarm went off!');
          } else this.addHeat(0.3, 'stolen car');
          this.takeNewCar(s.def, s.color, new THREE.Vector3(s.x, 0.15 + s.def.body.wheelRadius + 0.05, s.z), s.yaw, true);
        }
        return;
      }
    }
    if (this.mode === 'foot') {
      const p = this.character.position;
      const own = this.player.vehicle.body.translation();
      let text = '';
      const poi = this.nearPoi();
      if (Math.hypot(own.x - p.x, own.z - p.z) < 4) text = '<kbd>F</kbd> Get in';
      else if (poi) text = `<kbd>E</kbd> ${escapeHtml(poi.name)}`;
      else if (this.traffic?.cars.some((c) => Math.hypot(c.pos.x - p.x, c.pos.z - p.z) < 4.5 && c.speed < 6)) text = '<kbd>F</kbd> Carjack';
      else if (this.parked?.nearest(p.x, p.z, 4)) text = '<kbd>F</kbd> Break into car';
      this.hud.setPrompt(text);
    } else if (!this.promptLock) {
      const rv = !this.race && this.apex?.near();
      const m = !this.race && !rv && this.nearRaceMarker();
      const poi = !m && !rv && this.nearPoi();
      if (rv) this.hud.setPrompt(`<kbd>E</kbd> Challenge <b>#${rv.rank} ${escapeHtml(rv.name)}</b>`);
      else if (poi) this.hud.setPrompt(`<kbd>E</kbd> ${escapeHtml(poi.name)}`);
      else if (m) {
        const lvl = repInfo(this.profile).level;
        this.hud.setPrompt(lvl >= m.ev.minRep ? `<kbd>E</kbd> Start race: <b>${escapeHtml(m.ev.name)}</b> (${m.ev.type})` : `${escapeHtml(m.ev.name)}: requires REP ${m.ev.minRep}`);
      } else this.hud.setPrompt('');
    }
    if (this.frame % 20 === 0) {
      const p = this.playerFocus();
      for (const m of this.raceMarkers) m.mesh.visible = !this.race && this.raceAvailable(m.ev) && Math.hypot(m.x - p.x, m.z - p.z) < 600;
    }
  }
  promptLock = false;

  resetPlayerToRoad(): void {
    const v = this.player.vehicle;
    const t = v.body.translation();
    if (this.city) {
      const r = nearestRoadPoint(this.city.data.nodes, this.city.data.edges, t.x, t.z);
      v.reset(new THREE.Vector3(r.x, r.y + 0.8, r.z), r.yaw);
    } else {
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
      v.reset(new THREE.Vector3(t.x, Math.max(t.y, 0) + 1.5, t.z), Math.atan2(fwd.x, fwd.z));
    }
    this.rig.snap();
  }

  private resetCooldown = 0;
  protected tmpPos = new THREE.Vector3();
  protected tmpQuat = new THREE.Quaternion();
  private tmpVel = new THREE.Vector3();

  tick(): void {
    const now = performance.now();
    let dt = (now - this.last) / 1000;
    this.last = now;
    dt = Math.min(dt, 0.1);
    this.fps = this.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    this.input.poll();
    this.handleGlobalKeys(dt);
    if (!this.paused) {
      this.acc += dt;
      let n = 0;
      while (this.acc >= FIXED_DT && n < 5) {
        this.fixedStep(FIXED_DT);
        this.acc -= FIXED_DT;
        n++;
      }
      if (n === 5) this.acc = 0;
      for (const s of this.systems) s.update?.(dt);
      this.race?.update(dt);
      this.apex?.update(dt);
      this.updateWaypoint(dt);
    }
    this.render(dt);
    this.input.endFrame();
    this.frame++;
  }

  private handleGlobalKeys(dt: number): void {
    const inp = this.input;
    if (inp.pressed('debug')) this.debug.toggle();
    if (inp.pressed('camera')) this.rig.next();
    if (inp.pressed('shiftUp')) this.player.vehicle.shiftUp();
    if (inp.pressed('shiftDown')) this.player.vehicle.shiftDown();
    if (inp.pressed('enterExit') && !this.race) this.enterExit();
    if (inp.pressed('interact')) this.interact();
    if (inp.pressed('horn')) this.horn();
    if (inp.pressed('phone') && !this.screens.isOpen && this.city) openPhone(this);
    if (this.mode === 'foot' && inp.pressed('handbrake')) this.footJump = true;
    this.resetCooldown -= dt;
    if (inp.pressed('reset') && this.resetCooldown <= 0 && this.mode === 'car') {
      this.resetPlayerToRoad();
      this.resetCooldown = 3;
    }
  }

  render(dt: number): void {
    const alpha = this.acc / FIXED_DT;
    const v = this.player.vehicle;
    v.interpolated(alpha, this.tmpPos, this.tmpQuat);
    this.player.visual.root.position.copy(this.tmpPos);
    this.player.visual.root.quaternion.copy(this.tmpQuat);
    syncWheels(this.player.visual, v.wheels, v.spec.suspTravel);
    this.player.visual.brakeMat.emissiveIntensity = 0.3 + v.brakeLight * 3;
    const lv = v.body.linvel();
    this.tmpVel.set(lv.x, lv.y, lv.z);
    const c = this.input.controls();
    if (this.abandoned) this.syncCarVisual(this.abandoned, alpha);
    this.race?.syncVisuals(alpha);
    if (this.mode === 'car') {
      this.rig.updateCar(dt, this.tmpPos, this.tmpQuat, this.tmpVel, v.spec.body, c.lookBack, v.boosting);
    } else {
      // auto-follow the character's facing when the mouse is idle
      if (Math.abs(this.mouseDX) < 0.5 && this.character.speed > 0.5) {
        let d = this.character.ped.yaw - this.rig.orbitYaw;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        this.rig.orbitYaw += d * Math.min(1, dt * 1.5);
      }
      this.rig.updateFoot(dt, this.character.position, this.mouseDX, this.mouseDY);
    }
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.bubbles.update(dt, this.camera);
    this.updateInteractionPrompt(dt);
    this.showroomUpdate?.(dt);
    if (this.testDriveState && !this.paused) {
      this.testDriveState.t -= dt;
      this.hud.setObjective(`Test drive: ${Math.ceil(this.testDriveState.t)} s`);
      if (this.testDriveState.t <= 0) {
        const prev = this.testDriveState.prev;
        this.testDriveState = null;
        this.hud.setObjective('');
        this.respawnPlayerCar(prev);
        const dealer = this.city?.data.pois.find((q) => q.kind === 'dealer');
        if (dealer) this.teleport(dealer.x, dealer.z);
      }
    }
    if (this.freeCam) {
      this.camera.position.copy(this.freeCam.pos);
      this.camera.lookAt(this.freeCam.look);
    }
    this.env.update(dt, this.mode === 'car' ? this.tmpPos : this.character.position, this.camera);
    this.player.visual.headMat.emissiveIntensity = 0.4 + this.env.night * 4;
    if (this.headlights[0]?.parent !== this.player.visual.root) this.attachHeadlights(this.player);
    const hl = this.mode === 'car' ? Math.max(this.env.night, this.env.cloud * 0.4 + this.env.fogAmt * 0.6) * 60 : 0;
    for (const h of this.headlights) h.intensity = hl;
    v.weatherGrip = 1 - this.env.wet * 0.18;
    if (this.parked && this.frame % 10 === 0) this.parked.update(this.playerFocus());
    if (this.city) {
      this.city.updateVisibility(this.camera.position);
      this.city.update(this.time, this.env.night, this.env.wet, this.env.hour);
    }
    const golden = clamp(1 - Math.abs(this.env.sunDir.y - 0.12) * 6, 0, 1) * (1 - this.env.night);
    this.gfx.grade(this.env.night, golden, this.env.exposure, this.env.rain);
    this.updateHud(dt);
    this.renderer.info.reset();
    this.gfx.render(dt);
  }

  private updateHud(dt: number): void {
    const v = this.player.vehicle;
    this.hud.setDrivingVisible(this.mode === 'car');
    if (this.mode === 'car') this.hud.drawTach(v.rpm, v.spec.redline, v.speed, v.gear, v.boost, v.boostCapacity, v.boosting, v.spec.sound === 'ev');
    const ri = repInfo(this.profile);
    this.hud.setStats(this.profile.cash, ri.level, ri.into / ri.need);
    this.hud.update(dt);
    const p = this.mode === 'car' ? this.tmpPos : this.character.position;
    if (this.map && this.frame % 2 === 0) {
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.tmpQuat);
      const heading = this.mode === 'car' ? Math.atan2(fwd.x, fwd.z) : this.rig.orbitYaw;
      const zoom = 1.35 - clamp(v.kmh / 200, 0, 0.6);
      this.map.drawMini(this.miniCtx, p.x, p.z, heading, zoom, this.blips(), this.route);
    }
    if (this.frame % 15 === 0) {
      this.districtEl.textContent = this.city ? districtName(p.x, p.z) : 'TEST TRACK';
      const h = Math.floor(this.env.hour);
      const m = Math.floor((this.env.hour - h) * 60);
      this.clockEl.textContent = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}  ${this.env.weather.toUpperCase()}`;
      this.debug.update();
    }
  }

  blips(): Blip[] {
    const out: Blip[] = [];
    if (!this.city) return out;
    const icons: Record<string, [string, Blip['shape']]> = {
      safehouse: ['#7dffa5', 'square'],
      dealer: ['#29f0ff', 'square'],
      tuning: ['#ffd000', 'square'],
      spray: ['#ff7a1a', 'square'],
      chop: ['#ff3355', 'square'],
      meetup: ['#b04bff', 'flag'],
      viewpoint: ['#b04bff', 'flag'],
      landmark: ['#ffffff', 'dot'],
    };
    for (const poi of this.city.data.pois) {
      const ic = icons[poi.kind];
      if (ic) out.push({ x: poi.x, z: poi.z, color: ic[0], shape: ic[1], size: 7 });
    }
    if (this.waypoint) out.push({ x: this.waypoint.x, z: this.waypoint.z, color: '#ff2bd6', shape: 'star', size: 9 });
    const rb = this.race ? null : this.apex?.blip();
    if (rb) out.push({ x: rb.x, z: rb.z, color: '#ff8a1a', shape: 'star', size: 11, flash: true });
    if (!this.race) for (const m of this.raceMarkers) if (this.raceAvailable(m.ev)) out.push({ x: m.x, z: m.z, color: '#ff2b6a', shape: 'flag', size: 7 });
    return out;
  }

  // ---------- DebugHost ----------
  stats(): Record<string, string | number> {
    const info = this.renderer.info;
    const v = this.player.vehicle;
    const p = v.body.translation();
    return {
      fps: this.fps.toFixed(0),
      drawCalls: info.render.calls,
      triangles: (info.render.triangles / 1000).toFixed(0) + 'k',
      bodies: this.physics.bodies.len(),
      traffic: this.traffic ? `${this.traffic.cars.length} (wrecks ${this.traffic.stats.wrecks})` : '-',
      colliders: this.physics.colliders.len(),
      pos: `${p.x.toFixed(0)}, ${p.y.toFixed(1)}, ${p.z.toFixed(0)}`,
      district: this.city ? districtAt(p.x, p.z) : '-',
      speed: v.kmh.toFixed(0) + ' km/h',
      gear: v.gear,
      rpm: v.rpm.toFixed(0),
      drift: ((v.driftAngle * 180) / Math.PI).toFixed(0) + '°',
      hour: this.env.hour.toFixed(2),
      weather: this.env.weather,
    };
  }
  teleport(x: number, z: number): void {
    if (!this.city) return;
    const r = nearestRoadPoint(this.city.data.nodes, this.city.data.edges, x, z);
    this.player.vehicle.reset(new THREE.Vector3(r.x, r.y + 0.8, r.z), r.yaw);
    this.rig.snap();
    if (this.traffic) {
      this.traffic.clear();
      this.traffic.populate();
    }
  }
  spawnPlayerCar(id: string): void {
    const t = this.player.vehicle.body.translation();
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.player.vehicle.currQuat);
    const o = makeCar(id, getCar(id).colors[0]!);
    this.removeCar(this.player);
    this.player = this.spawnOwnedCar(o, new THREE.Vector3(t.x, t.y + 0.5, t.z), Math.atan2(fwd.x, fwd.z));
    this.applyAssists();
    this.rig.snap();
  }
  addMoney(n: number): void {
    this.profile.cash += n;
  }
  addRep(n: number): void {
    this.profile.repXp += n;
  }
  setHour(h: number): void {
    this.env.hour = h;
  }
  /** Night by the clock (env.night lags until the next rendered frame). */
  isNight(): boolean {
    const h = this.env.hour;
    return h >= 20.3 || h < 5.7;
  }
  setWeather(w: WeatherKind): void {
    this.env.setWeather(w);
    this.env.wet = w === 'rain' ? 0.8 : 0;
    this.env.cloud = { clear: 0.05, cloudy: 0.7, rain: 1, fog: 0.5 }[w];
    this.env.rain = w === 'rain' ? 1 : 0;
    this.env.fogAmt = w === 'fog' ? 1 : w === 'rain' ? 0.35 : 0;
  }
  setTimeScale(s: number): void {
    this.env.timeScale = s;
  }
  jumpToRival(i: number): void {
    this.apex?.debugJump(i);
  }
  toggleAiLines(): void {
    this.aiLines = !this.aiLines;
  }
  setHeat(_s: number): void {}
  startRace(k: string): void {
    const ev = RACES.find((r) => r.id === k || r.type === k);
    if (ev) this.beginRace(ev);
  }

  // ---------- Races ----------
  buildRaceMarkers(): void {
    if (!this.city) return;
    const geo = new THREE.CylinderGeometry(6, 6, 30, 32, 1, true);
    for (const ev of RACES) {
      const [x, z] = ev.via[0]!;
      const n = this.city.data.nodes[nearestNode(this.city.data, x, z)]!;
      const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 0.2, 2.2), transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(n.x, n.y + 15, n.z);
      m.visible = false;
      this.scene.add(m);
      this.raceMarkers.push({ ev, x: n.x, y: n.y, z: n.z, mesh: m });
    }
  }

  raceAvailable(ev: RaceEvent): boolean {
    if (ev.night && !this.isNight()) return false;
    return true;
  }

  nearRaceMarker(): { ev: RaceEvent; x: number; z: number } | null {
    const p = this.playerFocus();
    for (const m of this.raceMarkers) {
      if (!this.raceAvailable(m.ev)) continue;
      if (Math.hypot(m.x - p.x, m.z - p.z) < 10) return m;
    }
    return null;
  }

  interact(): void {
    if (this.race || this.screens.isOpen) return;
    const rv = this.apex?.near();
    if (rv) return this.apex!.challenge(rv);
    const m = this.nearRaceMarker();
    if (m && this.mode === 'car') {
      const ri = repInfo(this.profile);
      if (ri.level < m.ev.minRep) {
        this.hud.toast(`You need REP ${m.ev.minRep} for this race.`);
        return;
      }
      this.beginRace(m.ev);
      return;
    }
    this.onInteract();
  }
  showroomUpdate: ((dt: number) => void) | null = null;

  /** E near a point of interest opens its shop. */
  onInteract(): void {
    if (!this.city) return;
    const p = this.playerFocus();
    let best: { id: string; kind: string; x: number; z: number; y: number } | null = null;
    let bd = 28;
    for (const poi of this.city.data.pois) {
      const d = Math.hypot(poi.x - p.x, poi.z - p.z);
      if (d < bd) {
        bd = d;
        best = poi;
      }
    }
    if (!best) return;
    if (best.kind === 'dealer') openDealer(this, { x: best.x, z: best.z, y: 0 });
    else if (best.kind === 'safehouse') {
      this.save();
      this.hud.toast('Game saved');
      openGarage(this);
    } else if (best.kind === 'tuning') openTuning(this);
    else if (best.kind === 'spray') openSpray(this);
    else if (best.kind === 'chop') openChop(this);
  }

  nearPoi(): { name: string; kind: string } | null {
    if (!this.city) return null;
    const p = this.playerFocus();
    for (const poi of this.city.data.pois) {
      if (['dealer', 'safehouse', 'tuning', 'spray', 'chop'].includes(poi.kind) && Math.hypot(poi.x - p.x, poi.z - p.z) < 28) return poi;
    }
    return null;
  }

  /** Replace the player's car with a (possibly re-tuned) owned car at the same spot. */
  respawnPlayerCar(o: OwnedCar): void {
    const v = this.player.vehicle;
    const t = v.body.translation();
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
    const yaw = Math.atan2(f.x, f.z);
    const wasFoot = this.mode === 'foot';
    this.removeCar(this.player);
    this.player = this.spawnOwnedCar(o, new THREE.Vector3(t.x, t.y + 0.3, t.z), yaw);
    this.applyAssists();
    if (wasFoot) {
      this.mode = 'foot';
    }
    this.rig.snap();
  }

  testDriveState: { prev: OwnedCar; t: number } | null = null;
  testDrive(def: CarDef, color: string): void {
    const prev = this.player.owned ?? this.currentOwned();
    const o = makeCar(def.id, color);
    this.respawnPlayerCar(o);
    this.player.owned = undefined;
    this.testDriveState = { prev, t: 60 };
    this.hud.toast('Test drive: 60 seconds');
  }

  clearHeat(): void {}

  chopCurrentCar(): void {
    const car = this.player;
    this.mode = 'car';
    this.enterExit(); // step out
    this.removeCar(car);
    // put the player back in their own car next to them
    const own = this.currentOwned();
    const p = this.character.position;
    this.player = this.spawnOwnedCar(own, new THREE.Vector3(p.x + 3, p.y + 0.8, p.z), 0);
    this.hud.toast('Sold. Your own car is parked next to you.');
  }

  beginRace(ev: RaceEvent, opts: ConstructorParameters<typeof RaceSession>[2] = {}): RaceSession | null {
    if (!this.city) return null;
    if (this.race) this.endRace();
    if (this.mode === 'foot') this.boardCar(this.player);
    this.race = new RaceSession(this, ev, opts);
    for (const m of this.raceMarkers) m.mesh.visible = false;
    this.route = null;
    this.race.onFinish = (r) => setTimeout(() => this.showResults(r), 1800);
    this.hud.toast(`<b>${escapeHtml(ev.name)}</b><br>${ev.type.toUpperCase()}${ev.laps && ev.laps > 1 ? ` · ${ev.laps} laps` : ''}`);
    return this.race;
  }

  showResults(r: RaceResult): void {
    if (!this.race) return;
    this.applyRaceRewards(r);
    const rows = r.table.map((t, i) => `<tr class="${t.me ? 'me' : ''}"><td>${i + 1}</td><td>${escapeHtml(t.name)}</td><td>${t.time}</td></tr>`).join('');
    const score = r.score !== undefined ? `<p>Drift score: <b>${r.score.toLocaleString()}</b> (target ${r.event.targetScore?.toLocaleString()})</p>` : '';
    this.screens.open(
      `<h2>${r.won ? 'VICTORY' : 'RACE OVER'}</h2><h3 style="margin:0 0 10px">${escapeHtml(r.event.name)}</h3>${score}
       <table class="results">${rows}</table>
       <p style="font-size:22px">${r.cash >= 0 ? '+' : ''}${formatMoney(r.cash)} &nbsp; <span style="color:var(--neon)">+${r.rep} REP</span></p>`,
      [{ label: 'Continue', primary: true, onClick: () => this.afterResults(r) }],
      { onClose: () => this.afterResults(r) },
    );
  }

  applyRaceRewards(r: RaceResult): void {
    this.profile.cash = Math.max(0, this.profile.cash + r.cash);
    this.profile.repXp += r.rep;
    this.profile.stats.racesEntered++;
    if (r.won) this.profile.stats.racesWon++;
    this.onRaceRewards(r);
    this.save();
  }
  onRaceRewards(r: RaceResult): void {
    this.apex?.onRaceRewards(r);
  }

  afterResults(r: RaceResult): void {
    if (this.apex?.isRivalRace(r)) this.apex.afterRivalRace(r);
    else this.endRace();
  }

  endRace(): void {
    this.screens.close();
    if (!this.race) return;
    this.race.dispose();
    this.race = null;
  }

  save(): void {
    const t = this.playerFocus();
    this.profile.position = { x: t.x, z: t.z, yaw: 0 };
    this.profile.hour = this.env.hour;
    const o = this.player.owned;
    if (o) o.damage = this.player.vehicle.damage;
    storage.save(this.profile);
  }

  trafficObstacleList(): { x: number; z: number; r: number; vx: number; vz: number }[] {
    const out: { x: number; z: number; r: number; vx: number; vz: number }[] = [];
    if (this.traffic) for (const c of this.traffic.cars) out.push({ x: c.pos.x, z: c.pos.z, r: c.def.body.length / 2, vx: Math.sin(c.yaw) * c.speed, vz: Math.cos(c.yaw) * c.speed });
    if (this.peds) out.push(...this.peds.roadObstacles());
    return out;
  }

  isVisible(p: THREE.Vector3): boolean {
    const v = p.clone().project(this.camera);
    return v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && p.distanceTo(this.camera.position) < 250;
  }

  sfxCountdown(_go: boolean): void {}
  sfxCheckpoint(): void {}

  // ---------- Automated test hooks (used by scripts/e2e.mjs) ----------
  maxSpeedSeen = 0;
  testFailures: string[] = [];
  async testSetup(): Promise<void> {
    if (!this.city) {
      let t = 0;
      this.autopilot = (dt) => {
        t += dt;
        this.maxSpeedSeen = Math.max(this.maxSpeedSeen, this.player.vehicle.kmh);
        return { throttle: 1, brake: 0, steer: Math.sin(t * 0.6) * 0.5, handbrake: false, boost: t % 7 < 1 };
      };
      return;
    }
    const city = this.city.data;
    const rng = new Rng(42);
    let driver: RouteDriver | null = null;
    const newRoute = () => {
      const p = this.player.vehicle.body.translation();
      const a = nearestNode(city, p.x, p.z);
      const b = nearestNode(city, rng.range(-1000, 1000), rng.range(-650, 650));
      const path = findPath(city, a, b);
      const pts = routePoints(city, path, (e) => rightLane(e));
      driver = new RouteDriver(pts);
      driver.onHardStuck = (pt, nx) => this.player.vehicle.reset(new THREE.Vector3(pt.x, pt.y + 0.8, pt.z), Math.atan2(nx.x - pt.x, nx.z - pt.z));
      driver.obstacles = () => (this.traffic ? this.traffic.cars.filter((c) => !c.wrecked || true).map((c) => ({ x: c.pos.x, z: c.pos.z, r: c.def.body.length / 2, vx: Math.sin(c.yaw) * c.speed, vz: Math.cos(c.yaw) * c.speed })) : []);
      this.route = pts;
    };
    this.autopilot = (dt) => {
      if (!driver || driver.finished) newRoute();
      this.maxSpeedSeen = Math.max(this.maxSpeedSeen, this.player.vehicle.kmh);
      return driver!.update(dt, this.player.vehicle);
    };
  }
  testSample(): Record<string, number> {
    const v = this.player.vehicle;
    const p = v.body.translation();
    return { kmh: Math.round(v.kmh), x: Math.round(p.x), y: +p.y.toFixed(2), z: Math.round(p.z), gear: v.gear, traffic: this.traffic?.cars.length ?? 0, stuckAi: this.traffic?.stuckCount() ?? 0 };
  }
  /** Scripted on-foot check: exit, walk, carjack a traffic car, drive on. */
  testFoot(): string[] {
    const fails: string[] = [];
    if (!this.city || !this.traffic) return fails;
    this.autopilotBackup = this.autopilot;
    this.autopilot = () => ({ throttle: 0, brake: 0, steer: 0, handbrake: true, boost: false });
    this.simulate(4);
    if (Math.abs(this.player.vehicle.speed) > 4) fails.push('car did not stop with the handbrake');
    this.enterExit();
    if (this.mode !== 'foot') fails.push('could not exit the car');
    const start = this.character.position.clone();
    this.input.override = { throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false, moveX: 0, moveY: 1, lookBack: false };
    this.simulate(3);
    this.input.override = null;
    const walked = this.character.position.distanceTo(start);
    if (walked < 3) fails.push('character did not walk (moved ' + walked.toFixed(1) + ' m)');
    const car = this.traffic.cars.find((c) => !c.wrecked);
    if (car) {
      car.speed = 0;
      this.character.teleport(new THREE.Vector3(car.pos.x + 2, car.pos.y + 0.2, car.pos.z), 0);
      this.simulate(0.1);
      this.enterExit();
      if (this.mode !== 'car') fails.push('carjack failed');
    }
    this.autopilot = this.autopilotBackup;
    if (this.peds && this.peds.peds.length === 0) fails.push('no pedestrians spawned');
    return fails;
  }
  autopilotBackup: ((dt: number) => VehicleInput) | null = null;

  /** Scripted race check: start a sprint, let the bot race it, verify everyone makes progress. */
  testRace(): string[] {
    const fails: string[] = [];
    const ev = RACES.find((r) => r.id === 'oldtown-sprint')!;
    const race = this.beginRace(ev);
    if (!race) return ['race could not start'];
    const d = new RouteDriver(race.points);
    d.obstacles = () => [...this.trafficObstacleList(), ...race.racerObstacles(null)];
    d.onHardStuck = (pt, nx) => this.player.vehicle.reset(new THREE.Vector3(pt.x, pt.y + 0.8, pt.z), Math.atan2(nx.x - pt.x, nx.z - pt.z));
    const backup = this.autopilot;
    this.autopilot = (dt) => d.update(dt, this.player.vehicle);
    for (let i = 0; i < 60; i++) {
      this.simulate(1);
      this.race?.update(1);
    }
    if (race.state === 'countdown') fails.push('race never left the countdown');
    for (const r of race.racers) if (r.progress < 200) fails.push(`racer ${r.name} made little progress (${r.progress.toFixed(0)} m)`);
    this.lastRaceInfo = race.racers.map((r) => `${r.name}:${r.progress.toFixed(0)}${r.finishTime !== null ? '(fin ' + r.finishTime.toFixed(0) + ')' : ''}`).join(' ');
    this.endRace();
    this.autopilot = backup;
    return fails;
  }
  lastRaceInfo = '';

  /** e2e: Apex List flow. Unlock #10, race them briefly, then grant a win and take the pink slip. */
  testRival(): string[] {
    const fails: string[] = [];
    if (!this.apex) return fails;
    const before = this.profile.garage.length;
    const slots = this.profile.garageSlots;
    this.profile.garageSlots = Math.max(slots, before + 1);
    this.jumpToRival(0);
    this.apex.update(0.1);
    if (!this.apex.near()) fails.push('rival marker not reachable after debug jump');
    const r = RIVALS[0]!;
    const race = this.beginRace(r.race, { rival: { name: r.name, carId: r.carId, color: r.color, level: r.level } });
    if (!race) return [...fails, 'rival race could not start'];
    for (let i = 0; i < 20; i++) {
      this.simulate(1);
      this.race?.update(1);
    }
    const rv = race.racers.find((x) => x.name === r.name);
    if (!rv) fails.push('rival not on the grid');
    else if (rv.progress < 100) fails.push(`rival made little progress (${rv.progress.toFixed(0)} m)`);
    this.apex.afterRivalRace({ event: r.race, position: 0, time: 60, cash: 0, rep: 0, won: true, table: [] });
    const btn = [...(this.screens.current?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.startsWith('Take their car'));
    if (!btn) fails.push('pink slip screen missing');
    else btn.click();
    if (!this.profile.garage.some((c) => c.id === r.carId)) fails.push('pink slip car not added to garage');
    if (!this.profile.apex.beaten.includes(10)) fails.push('rival #10 not marked beaten');
    this.screens.close();
    // restore a clean profile for later steps
    this.profile.apex = { beaten: [], crewWins: {}, notified: [], pinkSlips: [] };
    this.profile.garage = this.profile.garage.slice(0, before);
    this.profile.garageSlots = slots;
    return fails;
  }

  testInfo(): Record<string, unknown> {
    const failures = [...this.testFailures];
    if (this.maxSpeedSeen < 50) failures.push('player car never exceeded 50 km/h (max ' + this.maxSpeedSeen.toFixed(0) + ')');
    return { maxKmh: Math.round(this.maxSpeedSeen), failures, drawCalls: this.renderer.info.render.calls, tris: this.renderer.info.render.triangles, race: this.lastRaceInfo, traffic: this.traffic?.stats, peds: this.peds?.peds.length, pedHits: this.peds?.stats.hits };
  }
  shotList(): string[] {
    return this.city ? ['street-day', 'downtown-day', 'downtown-night', 'harbor', 'canyon', 'beach-rain', 'hud', 'race-start', 'dealer', 'tuning', 'phone', 'rival'] : ['test-track'];
  }
  async prepareShot(name: string): Promise<void> {
    this.autopilot = null;
    this.freeCam = null;
    const set = (h: number, w: WeatherKind) => {
      this.setHour(h);
      this.setWeather(w);
    };
    const fc = (px: number, py: number, pz: number, lx: number, ly: number, lz: number) =>
      (this.freeCam = { pos: new THREE.Vector3(px, py, pz), look: new THREE.Vector3(lx, ly, lz) });
    switch (name) {
      case 'street-day':
        set(10.5, 'clear');
        this.teleport(100, -150);
        break;
      case 'downtown-day':
        set(14, 'clear');
        fc(260, 140, 380, 0, 40, -60);
        break;
      case 'downtown-night':
        set(22.5, 'clear');
        fc(240, 60, 300, 0, 60, -60);
        break;
      case 'harbor':
        set(17.8, 'clear');
        fc(-560, 70, 520, -850, 0, 760);
        break;
      case 'canyon':
        set(18.9, 'clear');
        fc(-200, 150, -820, 90, 60, -1100);
        break;
      case 'beach-rain':
        set(16, 'rain');
        this.teleport(400, 712);
        break;
      case 'hud':
        set(21, 'clear');
        this.teleport(30, 40);
        break;
      case 'dealer': {
        set(13, 'clear');
        this.endRace();
        const d = this.city!.data.pois.find((q) => q.kind === 'dealer')!;
        this.teleport(d.x, d.z);
        openDealer(this, { x: d.x, z: d.z, y: 0 });
        break;
      }
      case 'tuning': {
        this.screens.close();
        this.showroomUpdate = null;
        this.freeCam = null;
        set(15, 'clear');
        const d = this.city!.data.pois.find((q) => q.kind === 'tuning')!;
        this.teleport(d.x, d.z);
        this.profile.cash += 20000;
        this.respawnPlayerCar(this.currentOwned());
        openTuning(this);
        break;
      }
      case 'phone': {
        this.screens.close();
        set(14, 'clear');
        this.profile.apex.crewWins[10] = 1;
        this.apex?.deliverMessages();
        openPhone(this, 'apex');
        break;
      }
      case 'rival': {
        this.screens.close();
        set(22, 'clear');
        this.jumpToRival(9);
        this.apex?.update(0.1);
        this.apex?.challenge(RIVALS[9]!);
        break;
      }
      case 'race-start':
        set(20.5, 'clear');
        this.beginRace(RACES.find((r) => r.id === 'downtown-circuit')!);
        this.rig.mode = 'far';
        break;
    }
    this.env.updateEnvMap();
    this.player.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    for (let i = 0; i < 4; i++) {
      this.simulate(0.25);
      this.tick();
    }
  }
}

function createOcean(): THREE.Mesh {
  const normal = waterNormalTexture();
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.repeat.set(220, 110);
  const m = new THREE.MeshStandardMaterial({ color: 0x0f3a55, roughness: 0.08, metalness: 0.2, normalMap: normal, normalScale: new THREE.Vector2(0.5, 0.5), envMapIntensity: 1.3 });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(9000, 4500), m);
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, -0.55, 2700);
  water.onBeforeRender = () => {
    normal.offset.x = (performance.now() / 1000) * 0.004;
    normal.offset.y = (performance.now() / 1000) * 0.006;
  };
  return water;
}

function waterNormalTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const img = g.createImageData(S, S);
  const h = (x: number, y: number) =>
    Math.sin((x / S) * Math.PI * 8 + Math.sin((y / S) * Math.PI * 6) * 1.5) * 0.5 + Math.sin((y / S) * Math.PI * 10 + (x / S) * Math.PI * 4) * 0.5;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = h(x + 1, y) - h(x - 1, y);
      const dy = h(x, y + 1) - h(x, y - 1);
      const i = (y * S + x) * 4;
      img.data[i] = 128 + dx * 60;
      img.data[i + 1] = 128 + dy * 60;
      img.data[i + 2] = 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return new THREE.CanvasTexture(c);
}
