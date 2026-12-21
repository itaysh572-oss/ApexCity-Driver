import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { DEFAULT_SKILL, RouteDriver } from './ai/driver';
import { densify, findPath, nearestNode, rightLane, routePoints } from './ai/pathfinding';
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
import { startPhotoMode } from './ui/photo';
import { applyBindings, openMainMenu, openMap, openPause, openSettings } from './ui/menus';
import { Tutorial } from './gameplay/tutorial';
import { FreeRoam } from './gameplay/freeRoam';
import { StreetRaces, acceptChance } from './gameplay/streetRace';
import { Breakables } from './gameplay/breakables';
import { speedBlurAmount } from './core/speedBlur';
import { Billboards } from './gameplay/billboards';
import { Events, type EventKind } from './gameplay/events';
import { ghostPose, ghostStore } from './gameplay/ghost';
import { TouchControls, touchWanted } from './ui/touch';
import { ApexController } from './gameplay/apexController';
import { RIVALS } from './data/rivals';
import { PoliceSystem } from './ai/police';
import { BALANCE, repForLevel } from './data/balance';
import { AudioSystem } from './audio/audio';
import { loadModelManifest, registerCarModel } from './vehicles/models';
import { ParticlePool, TireFx } from './vehicles/effects';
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
import { createCarVisual, setPaintNight, syncWheels, type CarVisual } from './vehicles/carGenerator';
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
  police: PoliceSystem | null = null;
  audio = new AudioSystem();
  menuMode = false;
  photo: { update: (dt: number) => void } | null = null;
  suppressSave = false;
  tutorial: Tutorial | null = null;
  freeRoam: FreeRoam | null = null;
  streetRaces: StreetRaces | null = null;
  breakables: Breakables | null = null;
  billboards: Billboards | null = null;
  events: Events | null = null;
  touch: TouchControls | null = null;
  tireFx: TireFx | null = null;
  private engineSmoke: ParticlePool | null = null;
  private sparks: ParticlePool | null = null;
  private damageMat: THREE.MeshPhysicalMaterial | null = null;
  private damageMatFor: CarEntity | null = null;
  phoneOpened = false;
  private menuT = 0;
  private fpsEl: HTMLDivElement | null = null;
  private carFill: THREE.PointLight | null = null;
  private lastStreetPrompt = -1e9;
  private lastGear = 1;
  private heatHitT = 0;
  private lastHeatStars = 0;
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
    applyBindings(this);
    window.addEventListener('resize', () => this.onResize());
  }

  async init(onProgress?: (p: number, label: string) => void): Promise<void> {
    await RAPIER.init();
    const models = await loadModelManifest();
    if (models) console.info(`Loaded ${models} car model(s) from public/assets`);
    this.physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.physics.timestep = FIXED_DT;
    this.eventQueue = new RAPIER.EventQueue(true);
    this.env = new Environment(this.renderer, this.scene);
    this.env.hour = this.params.has('hour') ? Number(this.params.get('hour')) : this.profile.hour;
    this.env.dayLengthMinutes = this.profile.settings.dayLengthMinutes;
    const q = this.profile.settings.graphics;
    const preset: QualityPreset = (this.params.get('quality') as QualityPreset) || (q === 'auto' ? autoPreset(this.renderer) : q);
    this.gfx = new Graphics(this.renderer, this.scene, this.camera, preset);
    this.gfx.dynamic = q === 'auto' && !this.params.has('test') && !this.params.has('quality');
    if (this.params.has('fx')) {
      // full effects on top of whatever preset (used for screenshots on software rendering); ?fx=0.75 sets the resolution scale
      this.gfx.settings.postFx = true;
      this.gfx.settings.bloom = true;
      this.gfx.settings.resolutionScale = Number(this.params.get('fx')) || 0.6;
      this.gfx.apply();
    }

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
      this.police = new PoliceSystem(this);
      this.police.onBusted = () => this.busted();
      this.police.onEvaded = () => this.hud.center('LOST THEM', 2, 'good');
      this.systems.push(this.police);
      this.extraVehicles.push(() => this.police?.vehicles() ?? []);
      this.extraObstacles.push(() => this.police?.obstacleList() ?? []);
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
      this.paused = open && (!this.race || this.screens.forcePause) && !this.screens.live;
      this.input.enabled = !open;
      this.touch?.setVisible(!open && !this.menuMode);
      if (open) this.hud.hideToast(); // an old driving notice should not sit behind a menu
    };
    this.applyTouch();
    this.tutorial = new Tutorial(this);
    this.setFpsVisible(this.profile.settings.showFps);
    this.extraVehicles.push(() => this.race?.vehicles() ?? []);
    const unlock = () => {
      this.audio.unlock();
      this.applyVolumes();
      if (this.audio.radio && !this.audio.radio.onNowPlaying) this.audio.radio.onNowPlaying = (t) => this.mode === 'car' && this.hud.radio(t);
    };
    window.addEventListener('keydown', unlock);
    window.addEventListener('pointerdown', unlock);
    if (this.params.has('test')) unlock();
    this.buildRaceMarkers();
    if (this.city) this.apex = new ApexController(this);
    if (this.city) this.freeRoam = new FreeRoam(this);
    if (this.city) this.streetRaces = new StreetRaces(this);
    if (this.city) this.breakables = new Breakables(this, this.city.props);
    if (this.city) this.billboards = new Billboards(this);
    if (this.city) this.events = new Events(this);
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

  /** Test hook: swap in a stand-in "real" model for a car id (checks the .glb replacement path). */
  testModelSwap(id: string): void {
    const g = new THREE.Group();
    const paint = new THREE.MeshStandardMaterial({ name: 'Paint' });
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.8, 5), paint);
    body.position.y = 0.6;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.6, 2.4), new THREE.MeshStandardMaterial({ color: 0x111111 }));
    cabin.position.set(0, 1.25, -0.3);
    g.add(body, cabin);
    registerCarModel(id, g);
  }

  startPhotoMode(): void {
    this.screens.close();
    startPhotoMode(this);
  }

  showMainMenu(): void {
    openMainMenu(this);
  }

  openPhone(): void {
    this.phoneOpened = true;
    openPhone(this);
  }

  districtLabel(): string {
    const p = this.playerFocus();
    return this.city ? districtName(p.x, p.z) : 'Test track';
  }

  clockLabel(): string {
    const h = Math.floor(this.env.hour);
    const m = Math.floor((this.env.hour - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  playerHeading(): number {
    if (this.mode !== 'car') return this.rig.orbitYaw;
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(this.player.vehicle.currQuat);
    return Math.atan2(f.x, f.z);
  }

  autoQuality(): QualityPreset {
    return autoPreset(this.renderer);
  }

  setFpsVisible(v: boolean): void {
    if (v && !this.fpsEl) {
      this.fpsEl = document.createElement('div');
      this.fpsEl.className = 'fps';
      this.container.appendChild(this.fpsEl);
    } else if (!v && this.fpsEl) {
      this.fpsEl.remove();
      this.fpsEl = null;
    }
  }

  applyVolumes(): void {
    const s = this.profile.settings;
    this.audio.setVolumes(s.masterVolume, s.musicVolume, s.sfxVolume);
  }

  private ghostStage = 0;
  /** The final GHOST race: three stages across the city, and the police join halfway. */
  private updateGhostRun(): void {
    const race = this.race;
    if (!race || race.event.id !== 'rival-1' || race.state !== 'racing') {
      if (!race) this.ghostStage = 0;
      return;
    }
    const frac = race.racers[0]!.progress / (race.lapLength * race.laps);
    const stage = Math.min(3, Math.floor(frac * 3) + 1);
    if (stage !== this.ghostStage) {
      this.ghostStage = stage;
      const names = ['', 'STAGE 1: OLD TOWN', 'STAGE 2: THE SPIRE', 'STAGE 3: THE COAST'];
      this.hud.center(names[stage]!, 2.5);
    }
    if (frac > 0.45 && this.police && this.police.stars === 0 && !this.ghostPoliceDone) {
      this.ghostPoliceDone = true;
      const p = this.playerFocus();
      this.police.heat.set(3, p.x, p.z);
      this.hud.toast('<b>Police scanner:</b> two racers heading for the coast. All units respond.', 4);
    }
  }
  private ghostPoliceDone = false;

  angryDrivers = 0;
  private pendingAngry: { car: TrafficCar; t: number }[] = [];
  /** Wrecked cars whose drivers get out after a moment (once the wreck has stopped sliding). */
  updateAngry(dt: number): ReturnType<PedestrianSystem['create']> | null {
    let made: ReturnType<PedestrianSystem['create']> | null = null;
    for (let i = this.pendingAngry.length - 1; i >= 0; i--) {
      const a = this.pendingAngry[i]!;
      a.t -= dt;
      if (a.t > 0) continue;
      this.pendingAngry.splice(i, 1);
      if (!this.peds || !this.traffic?.cars.includes(a.car)) continue;
      const lv = a.car.body.linvel();
      if (Math.hypot(lv.x, lv.z) > 2) {
        a.t = 0.5;
        this.pendingAngry.push(a);
        continue;
      }
      const r = a.car.body.rotation();
      const yaw = 2 * Math.atan2(r.y, r.w);
      const at = new THREE.Vector3(a.car.pos.x + Math.cos(yaw) * 1.8, 0.15, a.car.pos.z - Math.sin(yaw) * 1.8);
      made = this.peds.create(at, [at, at, at, at], 0);
      made.state = 'angry';
      made.stateTime = -0.5;
    }
    return made;
  }
  drafting = false;
  private draftT = 0;
  /**
   * Slipstream: tucked in 4 to 25 m behind a car at speed, the player's nitro refills and the air
   * drag drops a little. Racers and traffic both count.
   */
  private updateDraft(dt: number): void {
    const v = this.player.vehicle;
    let on = false;
    if (this.mode === 'car' && v.kmh > 70) {
      const t = v.body.translation();
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
      const others = [...this.trafficObstacleList(), ...(this.race?.racerObstacles(null) ?? [])];
      for (const o of others) {
        const dx = o.x - t.x;
        const dz = o.z - t.z;
        const along = dx * f.x + dz * f.z;
        if (along < 4 || along > 25) continue;
        if (Math.abs(-dx * f.z + dz * f.x) > 1.6) continue;
        if (o.vx * f.x + o.vz * f.z < 12) continue; // only a moving car makes a slipstream
        on = true;
        break;
      }
    }
    this.draftT = on ? Math.min(1, this.draftT + dt * 2) : Math.max(0, this.draftT - dt * 3);
    this.drafting = this.draftT > 0.5;
    v.draftFactor = 1 - 0.3 * this.draftT;
    if (this.drafting) v.boost = Math.min(v.boostCapacity, v.boost + BALANCE.boost.draftGainPerSec * dt);
    this.hud.setDraft(this.drafting);
  }

  private preStepVel = new THREE.Vector3();
  private dentQuat = new THREE.Quaternion();
  private dented: THREE.Mesh[] = [];
  private dentedFor: CarEntity | null = null;

  /**
   * Push the player's body panels in where it hit something. The car's own copy of the body
   * geometry is made on the first dent (templates are shared between cars) and given back on repair.
   */
  dentPlayer(strength: number): void {
    const c = this.player;
    if (this.dentedFor !== c) {
      this.dented = [];
      this.dentedFor = c;
    }
    const d = this.preStepVel.clone().setY(0);
    if (d.lengthSq() < 1) return;
    d.normalize();
    const B = c.visual.def.body;
    // the point on the body's outline in the direction of travel (local space)
    const sx = Math.abs(d.x) > 1e-3 ? B.width / 2 / Math.abs(d.x) : Infinity;
    const sz = Math.abs(d.z) > 1e-3 ? B.length / 2 / Math.abs(d.z) : Infinity;
    const s = Math.min(sx, sz);
    const hit = new THREE.Vector3(d.x * s, B.height * 0.45 - B.wheelRadius * 0.2, d.z * s);
    const R = 0.75 + strength * 0.5;
    const depth = 0.05 + strength * 0.18;
    const tmp = new THREE.Vector3();
    c.visual.bodyGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.material !== c.visual.bodyMat) return;
      if (!m.userData.origGeo) {
        m.userData.origGeo = m.geometry;
        m.geometry = m.geometry.clone();
        this.dented.push(m);
      }
      const pos = m.geometry.attributes.position as THREE.BufferAttribute;
      const orig = (m.userData.origGeo as THREE.BufferGeometry).attributes.position as THREE.BufferAttribute;
      let moved = false;
      for (let i = 0; i < pos.count; i++) {
        tmp.fromBufferAttribute(pos, i).applyMatrix4(m.matrix);
        const dist = tmp.distanceTo(hit);
        if (dist > R) continue;
        const k = (1 - dist / R) ** 2 * depth;
        const nx = pos.getX(i) - d.x * k;
        const nz = pos.getZ(i) - d.z * k;
        const ny = pos.getY(i) - k * 0.3;
        // never more than 30 cm from the undamaged shape
        const ox = orig.getX(i);
        const oy = orig.getY(i);
        const oz = orig.getZ(i);
        const off = Math.hypot(nx - ox, ny - oy, nz - oz);
        const f = off > 0.3 ? 0.3 / off : 1;
        pos.setXYZ(i, ox + (nx - ox) * f, oy + (ny - oy) * f, oz + (nz - oz) * f);
        moved = true;
      }
      if (moved) {
        pos.needsUpdate = true;
        m.geometry.computeVertexNormals();
      }
    });
  }

  /** Repairs give the car its undented body back. */
  private undentPlayer(): void {
    for (const m of this.dented) {
      if (!m.userData.origGeo) continue;
      m.geometry.dispose();
      m.geometry = m.userData.origGeo as THREE.BufferGeometry;
      delete m.userData.origGeo;
    }
    this.dented = [];
  }

  /** Damage shows on the player's car: duller, dirtier paint and engine smoke when it's badly hurt. */
  private updateDamageLook(dt: number): void {
    const c = this.player;
    const dmg = c.vehicle.damage;
    if (this.damageMatFor !== c) {
      this.damageMatFor = c;
      this.damageMat = null;
    }
    if (dmg < 1 && this.dented.length && this.dentedFor === c) this.undentPlayer();
    if (dmg > 15 && !this.damageMat) {
      // give this car its own copy of the paint so the damage doesn't spread to other cars
      const own = c.visual.bodyMat.clone();
      c.visual.bodyGroup.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.material === c.visual.bodyMat) m.material = own;
      });
      c.visual.bodyMat = own;
      this.damageMat = own;
      own.userData.base = { color: own.color.clone(), rough: own.roughness, cc: own.clearcoat };
    }
    const m = this.damageMat;
    if (m) {
      const k = Math.min(1, dmg / 100);
      const b = m.userData.base as { color: THREE.Color; rough: number; cc: number };
      m.color.copy(b.color).lerp(new THREE.Color(0.18, 0.16, 0.14), k * 0.45);
      m.roughness = b.rough + k * 0.5;
      m.clearcoat = b.cc * (1 - k * 0.8);
    }
    if (dmg > 60 && this.mode === 'car' && Math.random() < dt * (dmg - 55) * 0.25) {
      const v = c.vehicle;
      const t = v.body.translation();
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
      const lv = v.body.linvel();
      const at = new THREE.Vector3(t.x + f.x * v.spec.body.length * 0.32, t.y + 0.7, t.z + f.z * v.spec.body.length * 0.32);
      this.engineSmoke?.emit(at, new THREE.Vector3(lv.x * 0.3, 1.2, lv.z * 0.3), 0.8, 2.2);
    }
  }

  /** Sparks where the player's car scrapes something hard. */
  private sparkBurst(strength: number): void {
    if (!this.sparks) return;
    const v = this.player.vehicle;
    const t = v.body.translation();
    const lv = v.body.linvel();
    const n = Math.min(30, Math.round(6 + strength * 30));
    for (let i = 0; i < n; i++) {
      const at = new THREE.Vector3(t.x + (Math.random() - 0.5) * 2, t.y + 0.3, t.z + (Math.random() - 0.5) * 2);
      const vel = new THREE.Vector3(lv.x * 0.4 + (Math.random() - 0.5) * 8, 2 + Math.random() * 4, lv.z * 0.4 + (Math.random() - 0.5) * 8);
      this.sparks.emit(at, vel, 0.12 + Math.random() * 0.1, 0.4 + Math.random() * 0.4);
    }
  }

  /** Per-frame audio parameters from the player's car, the police and the game state. */
  private updateAudio(dt: number): void {
    const a = this.audio;
    if (!a.ctx) return;
    const v = this.player.vehicle;
    a.setEngine(v.spec.sound);
    if (this.mode === 'car' && v.gear !== this.lastGear && v.gear > 0 && this.lastGear > 0) a.shift();
    this.lastGear = v.gear;
    let slip = 0;
    if (this.mode === 'car') {
      for (const w of v.wheels) {
        if (!w.contact) continue;
        const lat = (Math.abs(w.slipAngle) - 0.1) / 0.25;
        const lon = (Math.abs(w.slipRatio) - 0.15) / 0.4;
        slip = Math.max(slip, lat * clamp(Math.abs(v.speed) / 4, 0, 1), lon);
      }
    }
    let siren: { dist: number; pan: number } | null = null;
    if (this.police) {
      const c = this.camera.position;
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      let best = Infinity;
      for (const u of this.police.units) {
        if (u.kind === 'patrol') continue;
        const t = u.ent.vehicle.body.translation();
        const d = Math.hypot(t.x - c.x, t.z - c.z);
        if (d < best && d < 260) {
          best = d;
          siren = { dist: d, pan: ((t.x - c.x) * right.x + (t.z - c.z) * right.z) / Math.max(1, d) };
        }
      }
    }
    a.update(dt, {
      inCar: this.mode === 'car',
      rpm: v.rpm,
      redline: v.spec.redline,
      throttle: this.mode === 'car' ? v.lastInput.throttle : 0,
      speed: v.speed,
      tireSlip: slip,
      boosting: v.boosting,
      turbo: v.spec.turbo,
      exhaust: v.spec.exhaustLevel,
      siren,
      paused: this.paused,
    });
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
    if (c.vehicle.disposed) {
      console.warn('removeCar called twice for the same car');
      return;
    }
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
      if (i % 6 === 0) {
        for (const s of this.systems) s.update?.(FIXED_DT * 6);
        this.followCameraRough();
      }
    }
    this.rig.snap();
  }

  /** Simulated time has no render frames, so keep the camera roughly behind the player for visibility checks. */
  private followCameraRough(): void {
    const t = this.playerFocus();
    const q = this.mode === 'car' ? this.player.vehicle.currQuat : null;
    const fwd = q ? new THREE.Vector3(0, 0, 1).applyQuaternion(q) : new THREE.Vector3(0, 0, 1);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1);
    fwd.normalize();
    this.camera.position.set(t.x - fwd.x * 8, t.y + 3, t.z - fwd.z * 8);
    this.camera.lookAt(t.x + fwd.x * 10, t.y + 1, t.z + fwd.z * 10);
    this.camera.updateMatrixWorld();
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
    {
      // remember where the player's car was heading just before the step, for dents
      const lv = p.body.linvel();
      this.preStepVel.set(lv.x, lv.y, lv.z).applyQuaternion(this.dentQuat.copy(p.currQuat).invert());
    }
    this.physics.step(this.eventQueue);
    p.postStep(dt);
    this.race?.postStep(dt);
    this.police?.postStep(dt);
    this.breakables?.postStep(dt);
    this.abandoned?.vehicle.postStep(dt);
    // collect first, handle after: game code must never run (or throw) inside the engine's callback
    const impacts: [RAPIER.Collider, RAPIER.Collider, number][] = [];
    this.eventQueue.drainContactForceEvents((ev) => {
      const c1 = this.physics.getCollider(ev.collider1());
      const c2 = this.physics.getCollider(ev.collider2());
      if (c1 && c2) impacts.push([c1, c2, ev.totalForceMagnitude()]);
    });
    for (const [c1, c2, f] of impacts) this.onImpact(c1, c2, f);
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
    this.heatHitT -= dt;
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
    if (isPlayer && this.police && this.heatHitT <= 0) {
      const other = c1 === playerCol ? c2 : c1;
      if (this.police.isPoliceCollider(other) && force / this.player.vehicle.spec.mass > 12) {
        this.heatHitT = 2;
        this.addHeat(BALANCE.heat.hitPolice * (this.police.stars > 0 ? 0.3 : 1), 'rammed a police car');
      }
    }
    if (isPlayer) {
      const g = force / this.player.vehicle.spec.mass;
      if (g > 6) this.audio.impact((g - 6) / 60);
      if (g > 12) this.freeRoam?.crash();
      if (g > 14 && this.player.vehicle.kmh > 25) this.sparkBurst(Math.min(1, (g - 14) / 40));
      if (g > 20) this.race?.crash();
      if (g > 15) {
        this.player.vehicle.damage = Math.min(100, this.player.vehicle.damage + (g - 15) * 0.15);
        this.dentPlayer(Math.min(1, (g - 15) / 45));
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
      onWreck: (c) => {
        // a car crashed near the player: sometimes the driver climbs out once it stops, and comes over to shout
        const p = this.playerFocus();
        if (!this.peds || this.race || Math.hypot(c.pos.x - p.x, c.pos.z - p.z) > 25 || Math.random() > 0.6) return;
        this.pendingAngry.push({ car: c, t: 1.5 });
        this.angryDrivers++;
      },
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
  sirensNear(x: number, z: number): boolean {
    return this.police?.sirenNear(x, z) ?? false;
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
    c.visual.brakeMat.emissiveIntensity = 0.3 + this.env.night * 1.2 + c.vehicle.brakeLight * 2;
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

  /** A crime happened. Without police nearby it counts less (a civilian calls it in). */
  addHeat(amount: number, reason: string): void {
    const pol = this.police;
    if (!pol || this.race) return;
    const p = this.playerFocus();
    const copsNear = pol.units.some((u) => {
      const t = u.ent.vehicle.body.translation();
      return Math.hypot(t.x - p.x, t.z - p.z) < 200;
    });
    const before = pol.stars;
    pol.heat.add(amount * (copsNear || before > 0 ? 1 : 0.7), p.x, p.z);
    if (pol.stars > before) this.hud.toast(`<b>Wanted:</b> ${escapeHtml(reason)}`, 3);
  }

  /** Busted: fine, stolen car confiscated, own car impounded; wake up at a safehouse. */
  busted(): void {
    this.audio.busted();
    const p = this.profile;
    const stars = Math.max(1, this.police?.stars ?? 1);
    this.police?.clearAll();
    this.police?.heat.clear();
    if (this.race) this.endRace();
    const fine = Math.round(Math.min(p.cash, 150 * stars + p.cash * BALANCE.bustedCashLossFraction));
    p.cash -= fine;
    const car = this.player.owned;
    let carLine = '';
    if (car && car.stolen && !p.garage.includes(car)) carLine = 'The stolen car was returned to its owner.';
    else if (car && p.garage.includes(car)) {
      const other = p.garage.find((c) => c !== car && !c.impounded);
      if (other) {
        car.impounded = true;
        p.currentCar = other.uid;
        carLine = `Your ${getCar(car.id).model} was impounded. Release it at a safehouse garage for ${formatMoney(BALANCE.impoundFee)}.`;
      } else {
        const fee = Math.min(p.cash, BALANCE.impoundFee);
        p.cash -= fee;
        carLine = `Your only car was released from the impound for ${formatMoney(fee)}.`;
      }
    }
    if (this.mode === 'foot') this.mode = 'car';
    const safe = this.city?.data.pois.filter((q) => q.kind === 'safehouse') ?? [];
    const f = this.playerFocus();
    safe.sort((a, b) => Math.hypot(a.x - f.x, a.z - f.z) - Math.hypot(b.x - f.x, b.z - f.z));
    if (safe[0]) this.teleport(safe[0].x, safe[0].z);
    this.respawnPlayerCar(this.currentOwned());
    this.save();
    this.screens.open(
      `<h2 style="color:#ff3355">BUSTED</h2><p>Fine: <b>${formatMoney(fine)}</b></p>${carLine ? `<p>${escapeHtml(carLine)}</p>` : ''}<p class="muted">Lose the police before they box you in: break line of sight and get out of the search area.</p>`,
      [{ label: 'Continue', primary: true, onClick: () => this.screens.close() }],
      { onClose: () => this.screens.close() },
    );
  }

  horn(): void {
    if (this.mode === 'car') this.streetRaces?.challenge();
    const p = this.playerFocus();
    this.peds?.horn(p.x, p.z);
    this.onHorn();
  }
  onHorn(): void {
    this.audio.horn();
  }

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
      const sc = !rv && !m && this.frame % 10 === 0 ? this.streetRaces?.candidate() : null;
      if (sc) this.lastStreetPrompt = performance.now();
      if (rv) this.hud.setPrompt(`<kbd>E</kbd> Challenge <b>#${rv.rank} ${escapeHtml(rv.name)}</b>`);
      else if (performance.now() - this.lastStreetPrompt < 400) this.hud.setPrompt('<kbd>H</kbd> Flash your lights to challenge this driver');
      else if (poi) this.hud.setPrompt(`<kbd>E</kbd> ${escapeHtml(poi.name)}`);
      else if (m) {
        const lvl = repInfo(this.profile).level;
        this.hud.setPrompt(lvl >= m.ev.minRep ? `<kbd>E</kbd> Start race: <b>${escapeHtml(m.ev.name)}</b> (${m.ev.type})` : `${escapeHtml(m.ev.name)}: requires REP ${m.ev.minRep}`);
      } else if (this.events?.offer) this.hud.setPrompt(`<kbd>E</kbd> Accept: <b>${escapeHtml(this.events.offer.title)}</b> (${formatMoney(this.events.offer.reward)})`);
      else this.hud.setPrompt('');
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
    if (!this.paused && !this.screens?.isOpen && this.frame > 120) this.gfx.adapt(dt, this.fps);
    this.input.poll();
    this.handleGlobalKeys(dt);
    if (!this.paused) {
      this.acc += dt * (this.freeRoam?.slowMo ?? 1);
      let n = 0;
      while (this.acc >= FIXED_DT && n < 5) {
        this.fixedStep(FIXED_DT);
        this.acc -= FIXED_DT;
        n++;
      }
      if (n === 5) this.acc = 0;
      for (const s of this.systems) s.update?.(dt);
      this.race?.update(dt);
      this.updateGhostRun();
      this.apex?.update(dt);
      if (!this.menuMode) {
        this.tutorial?.update(dt);
        this.freeRoam?.update(dt);
        this.billboards?.update(dt, this.env.night);
        this.events?.update(dt);
        this.streetRaces?.update(dt);
        this.profile.playtime += dt;
        if (this.mode === 'car') {
          const v = this.player.vehicle;
          this.profile.stats.distanceKm += (Math.abs(v.speed) * dt) / 1000;
          this.profile.stats.topSpeed = Math.max(this.profile.stats.topSpeed, v.kmh);
        }
      }
      this.updateDraft(dt);
      this.updateAngry(dt);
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
    const sinceClose = performance.now() - this.screens.closedAt;
    if (inp.pressed('pause') && !this.screens.isOpen && sinceClose > 250 && !this.menuMode) openPause(this);
    if (inp.pressed('map') && !this.screens.isOpen && sinceClose > 250 && this.city) openMap(this);
    if (inp.pressed('radio') && this.audio.radio) this.hud.radio(this.audio.radio.next());
    if (inp.pressed('phone') && !this.screens.isOpen && this.city) this.openPhone();
    if (this.mode === 'foot' && inp.pressed('handbrake')) this.footJump = true;
    this.resetCooldown -= dt;
    if (inp.pressed('reset') && this.resetCooldown <= 0 && this.mode === 'car') {
      this.resetPlayerToRoad();
      this.resetCooldown = 3;
    }
  }

  render(dt: number): void {
    this.updateAudio(dt);
    if (!this.tireFx) {
      this.tireFx = new TireFx(this.scene);
      this.tireFx.setPixelScale(window.innerHeight);
      this.engineSmoke = new ParticlePool(this.scene, 160, new THREE.Color(0.12, 0.12, 0.13), { grow: 1.6, drag: 0.8, alpha: 0.55 });
      this.engineSmoke.setPixelScale(window.innerHeight);
      this.sparks = new ParticlePool(this.scene, 200, new THREE.Color(3, 1.6, 0.4), { additive: true, gravity: 9.8, drag: 0.5, alpha: 1 });
      this.sparks.setPixelScale(window.innerHeight);
    }
    if (!this.paused) {
      this.updateDamageLook(dt);
      this.engineSmoke!.update(dt);
      this.sparks!.update(dt);
    }
    if (!this.paused) {
      const vs = [...(this.mode === 'car' ? [this.player.vehicle] : []), ...(this.race?.vehicles() ?? []), ...(this.police?.vehicles() ?? [])];
      this.tireFx.update(dt, vs, this.env.wet);
    }
    const alpha = this.acc / FIXED_DT;
    const v = this.player.vehicle;
    v.interpolated(alpha, this.tmpPos, this.tmpQuat);
    this.player.visual.root.position.copy(this.tmpPos);
    this.player.visual.root.quaternion.copy(this.tmpQuat);
    syncWheels(this.player.visual, v.wheels, v.spec.suspTravel);
    this.player.visual.brakeMat.emissiveIntensity = 0.3 + this.env.night * 1.5 + v.brakeLight * 3;
    const lv = v.body.linvel();
    this.tmpVel.set(lv.x, lv.y, lv.z);
    const c = this.input.controls();
    if (this.abandoned) this.syncCarVisual(this.abandoned, alpha);
    this.race?.syncVisuals(alpha);
    this.police?.syncVisuals(alpha, dt);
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
    if (this.photo) {
      this.photo.update(dt);
    } else if (this.menuMode && this.city) {
      // main menu flyover: a slow orbit around downtown
      this.menuT += dt;
      const a = this.menuT * 0.035 + 0.8;
      const r = 700 + Math.sin(this.menuT * 0.05) * 120;
      this.camera.position.set(Math.cos(a) * r, 230 + Math.sin(this.menuT * 0.07) * 50, -80 + Math.sin(a) * r);
      this.camera.lookAt(0, 60, -80);
    } else if (this.freeCam) {
      this.camera.position.copy(this.freeCam.pos);
      this.camera.lookAt(this.freeCam.look);
    }
    this.env.update(dt, this.mode === 'car' ? this.tmpPos : this.character.position, this.camera);
    this.player.visual.headMat.emissiveIntensity = 0.4 + this.env.night * 4;
    setPaintNight(this.env.night);
    // soft fill light near the camera at night, so the player's car doesn't turn into a black box
    if (!this.carFill) {
      this.carFill = new THREE.PointLight(0xb8c8ff, 0, 22, 2);
      this.scene.add(this.carFill);
    }
    this.carFill.position.copy(this.camera.position).add(new THREE.Vector3(0, 2.5, 0));
    this.carFill.intensity = this.mode === 'car' && !this.menuMode ? this.env.night * 45 : 0;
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
    // speed blur: driving only, never in photo mode or on menus
    const blurWanted = this.profile.settings.speedBlur !== false && this.mode === 'car' && !this.photo && !this.menuMode && !this.screens.isOpen ? speedBlurAmount(v.kmh, v.boosting) : 0;
    this.gfx.blurAmount += (blurWanted - this.gfx.blurAmount) * Math.min(1, dt * 4);
    this.updateHud(dt);
    this.renderer.info.reset();
    this.gfx.render(dt);
  }

  private updateHud(dt: number): void {
    this.hud.setVisible(!this.menuMode && !this.photo);
    const v = this.player.vehicle;
    this.hud.setDrivingVisible(this.mode === 'car');
    if (this.mode === 'car') this.hud.drawTach(v.rpm, v.spec.redline, v.speed, v.gear, v.boost, v.boostCapacity, v.boosting, v.spec.sound === 'ev');
    const ri = repInfo(this.profile);
    this.hud.setStats(this.profile.cash, ri.level, ri.into / ri.need);
    if (this.police) {
      const h = this.police.heat;
      this.hud.setHeat(h.stars, h.mode === 'search');
      if (!this.race) {
        if (h.bustT > 0.3) this.hud.setObjective(`<span style="color:#ff3355">BUSTED ${Math.round(h.bustProgress * 100)}%: keep moving!</span>`);
        else if (h.stars > 0) this.hud.setObjective(h.mode === 'search' ? `Lose the police: stay out of sight (${Math.round((h.evadeT / h.evadeNeeded) * 100)}%)` : 'Police pursuit: break line of sight');
        else if (this.lastHeatStars > 0) this.hud.setObjective('');
      }
      this.lastHeatStars = h.stars;
    }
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
      if (this.fpsEl) this.fpsEl.textContent = `${Math.round(this.fps)} FPS · ${this.renderer.info.render.calls} draws${this.gfx.dynScale < 1 ? ` · res ${Math.round(this.gfx.dynScale * 100)}%` : ''}`;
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
    if (this.police) {
      const h = this.police.heat;
      if (h.stars > 0 && h.mode === 'search') out.push({ x: h.lastSeen.x, z: h.lastSeen.z, color: 'rgba(80,140,255,0.9)', shape: 'ring', worldRadius: h.searchRadius });
      const blink = Math.floor(performance.now() / 300) % 2 === 0;
      for (const u of this.police.units) {
        const t = u.ent.vehicle.body.translation();
        out.push({ x: t.x, z: t.z, color: u.kind === 'patrol' ? '#4a7dff' : blink ? '#ff2b4a' : '#3a6bff', shape: 'dot', size: 6 });
      }
      if (this.police.heli) out.push({ x: this.police.heli.position.x, z: this.police.heli.position.z, color: '#ff2b4a', shape: 'tri', size: 8 });
    }
    if (this.traffic && !this.race) {
      for (const c of this.traffic.cars) {
        if (c.crew === undefined || c.wrecked) continue;
        const rv = RIVALS.find((r) => r.rank === c.crew);
        out.push({ x: c.pos.x, z: c.pos.z, color: rv?.color ?? '#ff8a1a', shape: 'tri', size: 8 });
      }
    }
    const rb = this.race ? null : this.apex?.blip();
    if (rb) out.push({ x: rb.x, z: rb.z, color: '#ff8a1a', shape: 'star', size: 11, flash: true });
    if (!this.race) for (const m of this.raceMarkers) if (this.raceAvailable(m.ev)) out.push({ x: m.x, z: m.z, color: '#d24bff', shape: 'flag', size: 7 });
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
  teleport(x: number, z: number, exact = false, yaw = 0): void {
    if (!this.city) return;
    const r = exact ? { x, z, y: this.city.terrain.heightAt(x, z), yaw } : nearestRoadPoint(this.city.data.nodes, this.city.data.edges, x, z);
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
  /** Create or remove the on-screen controls to match the setting (and ?touch). */
  applyTouch(): void {
    const want = touchWanted(this.params, this.profile.settings.touchControls);
    if (want && !this.touch) {
      this.touch = new TouchControls(this.container, this.input);
      this.touch.setVisible(!this.menuMode && !this.screens.isOpen);
    } else if (!want && this.touch) {
      this.touch.dispose();
      this.touch = null;
    }
  }
  testDriveActive(): boolean {
    return !!this.testDriveState;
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
  setHeat(s: number): void {
    const p = this.playerFocus();
    this.police?.heat.set(s, p.x, p.z);
  }
  offerJob(kind: string): void {
    if (!this.events) return;
    this.events.cancel();
    this.profile.tutorial.done = true;
    if (!this.events.makeOffer(kind as EventKind)) this.hud.toast('No job of that kind fits around here. Try another spot.');
  }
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
    const m = this.nearRaceMarker();
    if ((m || rv) && (this.police?.stars ?? 0) > 0) {
      this.hud.toast('Lose the police first. Nobody races with cops on your tail.');
      return;
    }
    if (rv) return this.apex!.challenge(rv);
    if (m && this.mode === 'car') {
      const ri = repInfo(this.profile);
      if (ri.level < m.ev.minRep) {
        this.hud.toast(`You need REP ${m.ev.minRep} for this race.`);
        return;
      }
      this.beginRace(m.ev);
      return;
    }
    if (this.events?.offer && !this.nearPoi()) return this.events.accept();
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

  clearHeat(): void {
    this.police?.heat.clear();
  }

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
    this.ghostPoliceDone = false;
    this.ghostStage = 0;
    // the UI refuses races while wanted; this covers debug/test starts
    this.police?.clearAll();
    this.police?.heat.clear();
    if (this.race) this.endRace();
    if (this.mode === 'foot') this.boardCar(this.player);
    this.race = new RaceSession(this, ev, opts);
    for (const m of this.raceMarkers) m.mesh.visible = false;
    this.route = null;
    const session = this.race;
    this.race.onFinish = (r) =>
      setTimeout(() => {
        if (this.race === session) this.showResults(r);
      }, 1800);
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
    if (r.cash > 0) this.audio.cash();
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
    this.streetRaces?.finished(false);
  }

  save(): void {
    if (this.suppressSave || this.menuMode) return;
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
    // cars standing still that AI drivers must steer round: the car the player left, parked cars
    if (this.abandoned && !this.abandoned.vehicle.disposed) {
      const t = this.abandoned.vehicle.body.translation();
      out.push({ x: t.x, z: t.z, r: this.abandoned.vehicle.spec.body.length / 2, vx: 0, vz: 0 });
    }
    if (this.parked) for (const pc of this.parked.active.values()) out.push({ x: pc.spot.x, z: pc.spot.z, r: pc.spot.def.body.length / 2, vx: 0, vz: 0 });
    return out;
  }

  isVisible(p: THREE.Vector3): boolean {
    const v = p.clone().project(this.camera);
    return v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && p.distanceTo(this.camera.position) < 250;
  }

  sfxCountdown(go: boolean): void {
    this.audio.countdown(go);
  }
  sfxCheckpoint(): void {
    this.audio.checkpoint();
  }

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
  /** e2e helper: each test phase starts without police attention. */
  private calmPolice(): void {
    this.police?.clearAll();
    this.police?.heat.clear();
    this.screens.close();
  }

  testFoot(): string[] {
    this.calmPolice();
    const fails: string[] = [];
    if (!this.city || !this.traffic) return fails;
    this.autopilotBackup = this.autopilot;
    this.autopilot = () => ({ throttle: 0, brake: 0, steer: 0, handbrake: true, boost: false });
    this.simulate(4);
    if (Math.abs(this.player.vehicle.speed) > 4) {
      const pp = this.player.vehicle.body.translation();
      fails.push(`car did not stop with the handbrake (${this.player.vehicle.kmh.toFixed(0)} km/h at ${pp.x.toFixed(0)},${pp.y.toFixed(1)},${pp.z.toFixed(0)})`);
    }
    this.enterExit();
    if (this.mode !== 'foot') fails.push('could not exit the car');
    // walk; if a wall or the car is in the way (the bot may have parked anywhere), try other directions
    let walked = 0;
    for (const [mx, my] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      const start = this.character.position.clone();
      this.input.override = { throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false, moveX: mx, moveY: my, lookBack: false };
      this.simulate(3);
      this.input.override = null;
      walked = Math.max(walked, this.character.position.distanceTo(start));
      if (walked >= 3) break;
    }
    if (walked < 3) fails.push('character did not walk in any direction (moved ' + walked.toFixed(1) + ' m)');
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

  /** e2e: a time trial records a ghost, and the next attempt replays it. */
  testTimeTrial(keep = false): string[] {
    const fails: string[] = [];
    const ev = RACES.find((r) => r.type === 'timetrial')!;
    ghostStore.clear(ev.id);
    const drive = (secs: number) => {
      const race = this.race!;
      const d = new RouteDriver(race.points);
      d.obstacles = () => this.trafficObstacleList();
      const backup = this.autopilot;
      this.autopilot = (dt) => d.update(dt, this.player.vehicle);
      for (let i = 0; i < secs * 10; i++) {
        this.simulate(0.1);
        race.update(0.1);
      }
      this.autopilot = backup;
    };
    const r1 = this.beginRace(ev);
    if (!r1) return ['time trial could not start'];
    if (r1.ghost) fails.push('ghost present before any run');
    drive(16);
    const pr = r1.racers[0]!;
    pr.finishTime = r1.time;
    r1.update(0.01);
    if (!r1.newBest) fails.push('first finished time trial did not save a ghost');
    this.endRace();
    const r2 = this.beginRace(ev);
    if (!r2) return [...fails, 'second time trial could not start'];
    if (!r2.ghost) fails.push('no ghost on the second attempt');
    else {
      drive(10);
      const run = r2.bestRun!;
      const want = ghostPose(run, Math.max(0, r2.time));
      const at = r2.ghost.root.position;
      const off = Math.hypot(at.x - want.x, at.z - want.z);
      const span = Math.hypot(run.f[run.f.length - 4]! - run.f[0]!, run.f[run.f.length - 2]! - run.f[2]!);
      if (off > 3) fails.push(`ghost is ${off.toFixed(1)} m away from its recording`);
      if (span < 10) fails.push(`recorded run covers only ${span.toFixed(0)} m`);
      this.lastTrialInfo = `ghost best ${run.time.toFixed(1)} s, run spans ${span.toFixed(0)} m, ghost on track (${off.toFixed(1)} m)`;
    }
    if (keep) return fails;
    this.endRace();
    ghostStore.clear(ev.id);
    return fails;
  }
  lastTrialInfo = '';

  /** e2e: police. Pursuit spawns and follows, a stopped player gets busted, hiding loses the stars. */
  testPolice(): string[] {
    this.calmPolice();
    const fails: string[] = [];
    const pol = this.police;
    if (!pol) return fails;
    this.profile.cash = Math.max(this.profile.cash, 2000);
    // 1) pursuit while the bot drives
    this.setHeat(3);
    const pit0 = pol.pitAttempts;
    let chasers = 0;
    for (let i = 0; i < 25; i++) {
      this.simulate(1);
      chasers = Math.max(chasers, pol.units.filter((u) => u.kind === 'chase').length);
    }
    if (chasers < 2) fails.push(`only ${chasers} police units spawned at 3 stars`);
    const p = this.playerFocus();
    const nearest = Math.min(...pol.units.map((u) => Math.hypot(u.ent.vehicle.body.translation().x - p.x, u.ent.vehicle.body.translation().z - p.z)));
    this.lastPoliceInfo = `units ${pol.units.length}, nearest ${nearest.toFixed(0)} m, stars ${pol.stars}, mode ${pol.heat.mode}, PIT tries ${pol.pitAttempts - pit0}`;
    for (const u of pol.units) if (u.ent.vehicle.hasNaN()) fails.push('NaN in police car physics');
    // 2) stop and wait: the police should box us in and bust us
    this.screens.close();
    const backup = this.autopilot;
    this.autopilot = () => ({ throttle: 0, brake: 0, steer: 0, handbrake: true, boost: false });
    let busted = false;
    const prev = pol.onBusted;
    pol.onBusted = () => {
      busted = true;
      prev?.();
    };
    pol.clearAll();
    const here = this.playerFocus();
    this.teleport(here.x, here.z); // stand on a road the police can reach
    this.setHeat(2);
    for (let i = 0; i < 80 && !busted; i++) this.simulate(1);
    pol.onBusted = prev;
    if (!busted) {
      const pp = this.playerFocus();
      const d = pol.units.map((u) => {
        const t = u.ent.vehicle.body.translation();
        return `${u.kind[0]}${Math.round(Math.hypot(t.x - pp.x, t.z - pp.z))}/${Math.round(u.ent.vehicle.kmh)}${u.driver?.finished ? 'F' : ''}`;
      });
      fails.push(`never busted while standing still (stars ${pol.stars}, mode ${pol.heat.mode}, player ${Math.round(pp.x)},${Math.round(pp.y)},${Math.round(pp.z)}, units ${d.join(' ')})`);
    }
    if (busted && !this.screens.current?.textContent?.includes('BUSTED')) fails.push('busted screen missing');
    this.screens.close();
    if (pol.stars !== 0) fails.push('heat not cleared after busted');
    // 3) evade: wanted, but far away and out of sight
    this.setHeat(1);
    pol.clearAll();
    pol.heat.mode = 'search'; // they saw us here, then we vanished
    pol.heat.dispatchT = 0;
    // a patrol can stumble on us again (that is the game working), so allow one more hideout
    let evadeInfo = '';
    for (let attempt = 0; attempt < 2 && pol.stars > 0; attempt++) {
      const ls = pol.heat.lastSeen;
      // hide in the corner of the city farthest from where they last saw us
      const corners = [[-1050, -700], [1050, -700], [-1000, 650], [1000, 650]] as const;
      const far = [...corners].sort((a, b) => Math.hypot(b[0] - ls.x, b[1] - ls.z) - Math.hypot(a[0] - ls.x, a[1] - ls.z))[attempt]!;
      this.teleport(far[0], far[1]);
      let spotted = '';
      for (let i = 0; i < 40 && pol.stars > 0; i++) {
        this.simulate(1);
        if (!spotted && (pol.heat.mode as string) === 'chase') {
          const pp = this.playerFocus();
          const near = pol.units.map((u) => {
            const t = u.ent.vehicle.body.translation();
            return `${u.kind}${Math.round(Math.hypot(t.x - pp.x, t.z - pp.z))}${u.seesPlayer ? 'S' : ''}`;
          });
          spotted = ` spotted at ${i}s by ${near.join(',')}, lastSeen ${Math.round(Math.hypot(ls.x - pp.x, ls.z - pp.z))} m away`;
        }
      }
      evadeInfo += `[try ${attempt + 1}: stars ${pol.stars}, mode ${pol.heat.mode}, units ${pol.units.length}${spotted}] `;
      if (pol.stars > 0) {
        pol.clearAll();
        pol.heat.mode = 'search';
      }
    }
    if (pol.stars > 0) fails.push(`could not evade one star by leaving the area ${evadeInfo}`);
    for (const c of this.profile.garage) c.impounded = false;
    this.autopilot = backup;
    pol.clearAll();
    pol.heat.clear();
    return fails;
  }
  lastPoliceInfo = '';

  /** e2e: knock over a street light. */
  testBreakables(): string[] {
    const br = this.breakables;
    if (!br || !this.city) return [];
    this.calmPolice();
    const lights = this.city.props.lights;
    const l = lights[Math.floor(lights.length / 3)]!;
    const v = this.player.vehicle;
    const backup = this.autopilot;
    this.autopilot = () => ({ throttle: 0.5, brake: 0, steer: 0, handbrake: false, boost: false });
    const before = br.count;
    const rd = nearestRoadPoint(this.city.data.nodes, this.city.data.edges, l.x, l.z);
    for (const yaw of [rd.yaw, rd.yaw + Math.PI]) {
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      v.reset(new THREE.Vector3(l.x - fx * 18, l.y + 0.9, l.z - fz * 18), yaw);
      v.body.setLinvel({ x: fx * 18, y: 0, z: fz * 18 }, true);
      for (const w of v.wheels) w.omega = 18 / w.radius;
      for (let i = 0; i < 120 && br.count === before; i++) this.simulate(1 / 60);
      if (br.count > before) break;
    }
    this.autopilot = backup;
    this.simulate(1);
    return br.count > before ? [] : ['driving into a street light did not knock it over'];
  }

  /** e2e: free-roam extras. Collect a token, trigger a speed camera, land a stunt jump. */
  testExtras(): string[] {
    this.calmPolice();
    const fr = this.freeRoam;
    const fails: string[] = [];
    // whichever post-processing chain is active, exactly its last enabled pass must draw to the screen
    // (the full-effects chain once rendered off-screen only, leaving Medium and up with a black screen)
    for (const postFx of [true, false]) {
      const prev = this.gfx.settings.postFx;
      this.gfx.settings.postFx = postFx;
      this.gfx.apply();
      this.gfx.blurAmount = postFx ? 0.02 : 0;
      this.gfx.render(0);
      const passes = (this.gfx.composer as unknown as { passes: { enabled: boolean; renderToScreen: boolean; name: string }[] }).passes;
      const on = passes.filter((q) => q.enabled);
      const toScreen = passes.filter((q) => q.renderToScreen);
      if (toScreen.length !== 1 || toScreen[0] !== on[on.length - 1]) fails.push(`postFx ${postFx}: screen pass is ${toScreen.map((q) => q.name).join('+') || 'none'}, last enabled ${on[on.length - 1]?.name}`);
      this.gfx.settings.postFx = prev;
      this.gfx.blurAmount = 0;
      this.gfx.apply();
    }
    if (!fr) return fails;
    const v = this.player.vehicle;
    if (fr.tokens.length !== 30) fails.push(`expected 30 tokens, got ${fr.tokens.length}`);
    // token
    const tk = fr.tokens[0]!;
    v.reset(new THREE.Vector3(tk.pos.x, tk.pos.y - 0.8, tk.pos.z), 0);
    fr.update(0.1);
    if (!this.profile.tokens.includes(tk.id)) fails.push('token not collected when driving through it');
    // speed camera
    const cam = fr.cams[0];
    if (!cam) fails.push('no speed cameras placed');
    else {
      this.teleport(cam.x, cam.z);
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
      v.body.setLinvel({ x: f.x * 30, y: 0, z: f.z * 30 }, true);
      v.postStep(0);
      v.speed = 30;
      fr.update(0.1);
      if (!(this.profile.stats.speedCams[cam.id]! > 0)) fails.push('speed camera did not record');
    }
    // stunt jump: line up 45 m before ramp 1 and send it
    const r = fr.ramps[1]!;
    const fx = Math.sin(r.yaw);
    const fz = Math.cos(r.yaw);
    const backup = this.autopilot;
    this.autopilot = () => ({ throttle: 0.6, brake: 0, steer: 0, handbrake: false, boost: false });
    v.reset(new THREE.Vector3(r.x - fx * 45, r.y + 0.8, r.z - fz * 45), r.yaw);
    this.simulate(0.5);
    v.body.setLinvel({ x: fx * 28, y: 0, z: fz * 28 }, true);
    for (const w of v.wheels) w.omega = 28 / w.radius;
    for (let i = 0; i < 300 && !this.profile.stuntJumps.includes(r.id); i++) {
      this.simulate(1 / 60);
      fr.update(1 / 60);
    }
    this.autopilot = backup;
    fr.slowMo = 1;
    if (!this.profile.stuntJumps.includes(r.id)) fails.push('stunt jump not registered');
    // billboard: line up 30 m in front of a roadside board and drive through it
    const bbs = this.billboards;
    if (bbs && bbs.boards.length) {
      if (bbs.boards.length < 12) fails.push(`only ${bbs.boards.length} billboards placed`);
      const b = bbs.boards[bbs.boards.length - 1]!;
      const nx = Math.sin(b.yaw);
      const nz = Math.cos(b.yaw);
      this.autopilot = () => ({ throttle: 0.7, brake: 0, steer: 0, handbrake: false, boost: false });
      v.damage = 0;
      this.teleport(b.x + nx * 12, b.z + nz * 12, true, b.yaw + Math.PI);
      this.traffic?.clear();
      this.simulate(0.3);
      v.damage = 0;
      v.body.setLinvel({ x: -nx * 16, y: 0, z: -nz * 16 }, true);
      for (const w of v.wheels) w.omega = 16 / w.radius;
      for (let i = 0; i < 240 && b.group.visible; i++) {
        this.simulate(1 / 60);
        bbs.update(1 / 60, 0);
      }
      this.autopilot = backup;
      if (b.group.visible) {
        const p = v.body.translation();
        fails.push(`billboard not smashed (car at ${p.x.toFixed(0)},${p.z.toFixed(0)}, board ${b.x.toFixed(0)},${b.z.toFixed(0)}, ${v.kmh.toFixed(0)} km/h, mode ${this.mode}, gear ${v.gear}, dmg ${v.damage.toFixed(0)}, owned ${this.player.owned?.id ?? "none"})`);
      }
    }
    // car meet: park at night at the harbor meetup
    const meet = this.city!.data.pois.find((q) => q.kind === 'meetup');
    if (meet) {
      const hour = this.env.hour;
      const cash = this.profile.cash;
      this.setHour(23);
      v.damage = 0;
      if (this.player.owned) this.player.owned.damage = 0;
      this.teleport(meet.x, meet.z, true, meet.yaw);
      this.autopilot = () => ({ throttle: 0, brake: 1, steer: 0, handbrake: true, boost: false });
      for (let i = 0; i < 70 && !fr.lastRating; i++) {
        this.simulate(0.1);
        fr.update(0.1);
      }
      this.autopilot = backup;
      if (!fr.lastRating) fails.push('car meet did not rate the parked car');
      else if (this.profile.cash <= cash) fails.push('car meet paid nothing');
      this.setHour(hour);
    }
    this.lastExtrasInfo = `billboards ${this.profile.billboards.length}/${this.billboards?.boards.length ?? 0}, meet ${fr.lastRating?.score ?? '-'}/100, tokens ${this.profile.tokens.length}, cams ${fr.cams.length}, jumps ${this.profile.stuntJumps.length}/${fr.ramps.length}`;
    this.profile.tokens = [];
    this.profile.stuntJumps = [];
    this.billboards?.restore();
    // dents: a hit deforms the body, a repair restores it
    this.preStepVel.set(0, 0, 20);
    this.dentPlayer(1);
    if (!this.dented.length) fails.push('a hard hit left no dent');
    this.player.vehicle.damage = 0;
    this.updateDamageLook(1 / 60);
    if (this.dented.length) fails.push('repair did not remove the dent');
    return fails;
  }
  lastExtrasInfo = '';

  /** e2e: each dynamic event type, completed by teleporting through it, plus a timeout. */
  testEvents(): string[] {
    this.calmPolice();
    const ev = this.events;
    const fails: string[] = [];
    if (!ev) return fails;
    const cash0 = this.profile.cash;
    const done0 = ev.completed;
    const tick = () => {
      for (let i = 0; i < 3; i++) ev.update(0.1);
    };
    // courier
    if (!ev.makeOffer('courier')) fails.push('no courier offer');
    else {
      ev.accept();
      const a = ev.active;
      if (!a) fails.push('courier not active after accept');
      else {
        this.teleport(a.target.x, a.target.z, true, 0);
        this.player.vehicle.damage = Math.min(this.player.vehicle.damage, a.damage0);
        tick();
        if (ev.active) fails.push('courier not completed at the destination');
      }
    }
    // checkpoint rush
    if (!ev.makeOffer('rush')) fails.push('no rush offer');
    else {
      ev.accept();
      const rings = ev.active?.rings ?? [];
      for (const r of rings) {
        this.teleport(r.x, r.z, true, 0);
        tick();
      }
      if (ev.active) fails.push(`rush not completed (${ev.active.ring}/${rings.length})`);
    }
    // hot car
    if (!ev.makeOffer('hotcar')) fails.push('no hot car offer');
    else {
      ev.accept();
      const a = ev.active!;
      const spot = this.parked!.spots.find((s) => s.id === a.spotId)!;
      spot.taken = true;
      this.takeNewCar(spot.def, spot.color, new THREE.Vector3(spot.x, this.city!.terrain.heightAt(spot.x, spot.z) + 1, spot.z), spot.yaw, true);
      tick();
      if (a.phase !== 'deliver') fails.push('hot car not picked up');
      this.calmPolice();
      this.teleport(a.target.x, a.target.z, true, 0);
      tick();
      if (ev.active) fails.push('hot car not delivered to the chop shop');
    }
    // taxi fare: stop beside the passenger, then drive them across town
    if (!ev.makeOffer('taxi')) fails.push('no taxi offer');
    else {
      ev.accept();
      const a = ev.active!;
      if (!a.passenger) fails.push('no passenger waiting');
      this.teleport(a.target.x + 3, a.target.z, true, 0);
      this.player.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.player.vehicle.postStep(0);
      tick();
      if (a.phase !== 'ride') fails.push('passenger did not get in');
      else if (a.passenger) fails.push('passenger still on the kerb');
      const cashT = this.profile.cash;
      this.teleport(a.target.x, a.target.z, true, 0);
      this.player.vehicle.damage = Math.min(this.player.vehicle.damage, a.damage0);
      this.player.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.player.vehicle.postStep(0);
      tick();
      if (ev.active) fails.push('taxi fare not completed at the destination');
      else if (this.profile.cash - cashT <= a.reward) fails.push(`smooth taxi ride paid no tip (${this.profile.cash - cashT} for fare ${a.reward})`);
      else if (ev.lastStars !== 3) fails.push(`a perfect taxi ride rated ${ev.lastStars} stars (${a.mood})`);
    }
    // valet: swap into the client's car at the pickup, deliver it, get our own car back
    const ownId = this.player.owned?.id ?? this.currentOwned().id;
    if (!ev.makeOffer('valet')) fails.push('no valet offer');
    else {
      ev.accept();
      const a = ev.active!;
      const stop = () => {
        this.player.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.player.vehicle.postStep(0);
      };
      this.teleport(a.target.x, a.target.z, true, 0);
      stop();
      tick();
      if (a.phase !== 'ride') fails.push('valet car not handed over');
      else if (this.player.owned?.id !== a.car!.id) fails.push(`driving ${this.player.owned?.id}, not the client's ${a.car!.id}`);
      const cashV = this.profile.cash;
      this.teleport(a.target.x, a.target.z, true, 0);
      stop();
      this.player.vehicle.damage = a.damage0;
      tick();
      if (ev.active) fails.push('valet delivery not completed at the destination');
      else if (this.profile.cash - cashV < a.reward) fails.push(`spotless valet paid ${this.profile.cash - cashV}, less than offered ${a.reward}`);
      if ((this.player.owned?.id ?? '') !== ownId) fails.push(`own car not returned after valet (${this.player.owned?.id} vs ${ownId})`);
    }
    if (ev.completed - done0 !== 5) fails.push(`expected 5 completed jobs, got ${ev.completed - done0}`);
    if (this.profile.cash <= cash0) fails.push('jobs paid nothing');
    // timeout
    if (ev.makeOffer('courier')) {
      ev.accept();
      ev.active!.deadline = 0;
      tick();
      if (ev.active || !ev.lastResult.endsWith('fail')) fails.push('courier did not fail on timeout');
    }
    this.lastEventsInfo = `jobs ${ev.completed - done0}/5, last ${ev.lastResult}, cash +${this.profile.cash - cash0}`;
    this.calmPolice();
    return fails;
  }
  lastEventsInfo = '';

  /** e2e: a crew cruiser of the current challenger can be raced, and a win counts toward the challenge. */
  testCrew(): string[] {
    const fails: string[] = [];
    const sr = this.streetRaces;
    if (!sr || !this.traffic) return fails;
    this.calmPolice();
    const apexBefore = structuredClone(this.profile.apex);
    this.profile.apex = { beaten: [], crewWins: {}, notified: [], pinkSlips: [] };
    const r = RIVALS[0]!;
    let car = null;
    for (let i = 0; i < 6 && !car; i++) car = sr.spawnCrew(r);
    if (!car) return ['no crew cruiser could be placed'];
    if (!this.blips().some((b) => b.shape === 'tri' && b.color === r.color)) fails.push('crew cruiser has no map blip');
    (sr as unknown as { cooldown: number }).cooldown = 0;
    if (!sr.challenge(car) || !this.race) fails.push('crew cruiser race did not start');
    else {
      const race = this.race;
      if (!race.event.id.startsWith(`crew-${r.rank}-`)) fails.push(`unexpected event id ${race.event.id}`);
      const opp = race.racers.find((x) => !x.isPlayer);
      if (opp?.name !== car.crewName) fails.push('opponent is not the crew driver');
      race.state = 'racing';
      race.racers[0]!.finishTime = 30;
      if (opp) opp.finishTime = 40;
      race.update(0.01);
      if (race.result) this.applyRaceRewards(race.result);
      if ((this.profile.apex.crewWins[r.rank] ?? 0) !== 1) fails.push('crew win was not counted');
      this.endRace();
    }
    // once the rival's race is unlocked, the rival cruises in person; flashing them points to their spot
    this.profile.apex = { beaten: [], crewWins: { [r.rank]: r.crewWinsNeeded }, notified: [], pinkSlips: [] };
    const xp0 = this.profile.repXp;
    this.profile.repXp = Math.max(this.profile.repXp, repForLevel(r.minRep));
    for (const c of [...this.traffic.cars]) if (c.crew !== undefined) this.traffic.removeCar(c);
    let boss = null;
    for (let i = 0; i < 6 && !boss; i++) boss = sr.spawnRival(r);
    if (!boss) fails.push('rival could not be placed cruising');
    else {
      (sr as unknown as { cooldown: number }).cooldown = 0;
      const msgs0 = this.profile.messages.length;
      this.clearWaypoint();
      sr.challenge(boss);
      if (this.race) {
        fails.push('flashing the rival started a street race');
        this.endRace();
      }
      if (!this.waypoint) fails.push('no GPS to the rival spot after flashing the rival');
      if (this.profile.messages.length <= msgs0) fails.push('rival sent no message');
      this.traffic.removeCar(boss);
    }
    this.profile.repXp = xp0;
    this.profile.apex = apexBefore;
    this.calmPolice();
    return fails;
  }

  /** e2e: wrecking a car next to the player can bring its driver over, shouting. */
  testAngry(): string[] {
    const fails: string[] = [];
    if (!this.traffic || !this.peds) return fails;
    this.calmPolice();
    if (this.race) this.endRace(); // drivers stay in their cars during races
    if (this.mode !== 'car') this.boardCar(this.player);
    const v = this.player.vehicle;
    // park: the driving bot would carry the player away from the crash
    const botBackup = this.autopilot;
    this.autopilot = () => ({ throttle: 0, brake: 1, steer: 0, handbrake: true, boost: false });
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    let ped: ReturnType<PedestrianSystem['create']> | null = null;
    for (let i = 0; i < 15 && !ped; i++) {
      const c = this.traffic.cars.find((x) => !x.wrecked);
      if (!c) break;
      const t = v.body.translation();
      c.pos.set(t.x + 9, c.pos.y, t.z + 4);
      c.body.setTranslation({ x: c.pos.x, y: c.pos.y + c.def.body.wheelRadius, z: c.pos.z }, true);
      c.speed = 0;
      const before = this.angryDrivers;
      this.traffic.wreck(c, 10);
      if (this.angryDrivers > before) {
        for (let k = 0; k < 40 && !ped; k++) {
          this.simulate(0.1);
          ped = this.updateAngry(0.1);
        }
      }
    }
    this.autopilot = botBackup;
    if (!ped) return [`no driver got out after 15 crashes (race ${!!this.race}, peds ${!!this.peds}, angry ${this.angryDrivers}, pending ${this.pendingAngry.length}, mode ${this.mode})`];
    // measure the walk with nothing else moving nearby (passing traffic makes peds dive out of the way)
    for (const c of [...this.traffic.cars]) if (!c.wrecked && Math.hypot(c.pos.x - ped.pos.x, c.pos.z - ped.pos.z) < 40) this.traffic.removeCar(c);
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    if (ped.state !== 'angry') {
      ped.state = 'angry';
      ped.stateTime = 0;
    }
    const t = v.body.translation();
    const d0 = Math.hypot(ped.pos.x - t.x, ped.pos.z - t.z);
    for (let i = 0; i < 40; i++) this.peds.update(0.1);
    const d1 = Math.hypot(ped.pos.x - t.x, ped.pos.z - t.z);
    this.autopilot = botBackup;
    if (!(d1 < d0 - 2) && d1 > 3) fails.push(`angry driver did not come over (${d0.toFixed(1)} m to ${d1.toFixed(1)} m, ${ped.state})`);
    return fails;
  }

  /** e2e: tucked in behind a moving car the player drafts and gains nitro; off to the side, no. */
  testDraft(): string[] {
    const fails: string[] = [];
    const c = this.traffic?.cars.find((x) => !x.wrecked);
    if (!c) return fails;
    const v = this.player.vehicle;
    const place = (side: number) => {
      const fx = Math.sin(c.yaw);
      const fz = Math.cos(c.yaw);
      v.reset(new THREE.Vector3(c.pos.x - fx * 10 - fz * side, c.pos.y + 0.8, c.pos.z - fz * 10 + fx * side), c.yaw);
      v.body.setLinvel({ x: fx * 24, y: 0, z: fz * 24 }, true);
      v.postStep(0);
      v.speed = 24;
    };
    const speed0 = c.speed;
    c.speed = 22;
    place(0);
    v.boost = 0;
    for (let i = 0; i < 10; i++) this.updateDraft(0.1);
    if (!this.drafting) fails.push('no slipstream right behind a moving car');
    if (!(v.boost > 0)) fails.push('slipstream gave no nitro');
    place(6);
    for (let i = 0; i < 10; i++) this.updateDraft(0.1);
    if (this.drafting) fails.push('slipstream while 6 m to the side');
    c.speed = speed0;
    v.draftFactor = 1;
    return fails;
  }

  /** e2e: the on-screen controls drive the car (GAS button, then the steering pad). */
  testTouch(): string[] {
    const fails: string[] = [];
    this.calmPolice();
    const made = !this.touch;
    const tc = this.touch ?? new TouchControls(this.container, this.input);
    tc.setVisible(true);
    const backup = this.autopilot;
    this.autopilot = null;
    const enabled = this.input.enabled;
    this.input.enabled = true;
    const v = this.player.vehicle;
    this.teleport(-560, -230);
    this.traffic?.clear();
    this.simulate(0.5);
    const gas = tc.root.querySelector<HTMLButtonElement>('.t-gas')!;
    gas.dispatchEvent(new MouseEvent('mousedown'));
    this.simulate(3);
    const kmh = v.kmh;
    if (kmh < 20) fails.push(`GAS button did not drive the car (${kmh.toFixed(0)} km/h)`);
    const f0 = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
    this.input.touchStick = { x: 1, y: 0 };
    this.simulate(0.8);
    this.input.touchStick = null;
    gas.dispatchEvent(new MouseEvent('mouseup'));
    const f1 = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
    const turned = Math.abs(Math.atan2(f0.x * f1.z - f0.z * f1.x, f0.x * f1.x + f0.z * f1.z));
    if (turned < 0.15) fails.push(`steering pad did not turn the car (${turned.toFixed(2)} rad)`);
    this.lastTouchInfo = `${kmh.toFixed(0)} km/h after 3 s of GAS, turned ${((turned * 180) / Math.PI).toFixed(0)} deg`;
    this.input.enabled = enabled;
    this.autopilot = backup;
    if (made) {
      tc.root.remove();
      document.body.classList.remove('touch');
    }
    return fails;
  }
  lastTouchInfo = '';

  /** e2e: the bot drives through the canyon tunnel and over the bridge without hitting the walls. */
  testStructures(): string[] {
    const fails: string[] = [];
    const st = this.city?.structures;
    if (!st) return fails;
    this.calmPolice();
    const backup = this.autopilot;
    const info: string[] = [];
    for (const [name, frames] of [['tunnel', st.tunnelFrames], ['bridge', st.bridgeFrames]] as const) {
      if (frames.length < 5) {
        fails.push(`${name} has no geometry`);
        continue;
      }
      const a = frames[0]!;
      const b = frames[frames.length - 1]!;
      // route: 40 m before the structure to 40 m after it
      const pts = [a.p.clone().addScaledVector(a.dir, -40), ...frames.map((f) => f.p.clone()), b.p.clone().addScaledVector(b.dir, 40)].map((p) => ({ x: p.x, y: p.y, z: p.z }));
      const d = new RouteDriver(densify(pts, 4), { ...DEFAULT_SKILL, maxSpeed: 18 });
      const v = this.player.vehicle;
      v.damage = 0;
      v.reset(new THREE.Vector3(pts[0]!.x, pts[0]!.y + 0.8, pts[0]!.z), a.yaw);
      this.autopilot = (dt) => d.update(dt, v);
      let t = 0;
      for (; t < 30 && !d.finished; t += 0.5) this.simulate(0.5);
      const p = v.body.translation();
      const left = Math.hypot(p.x - pts[pts.length - 1]!.x, p.z - pts[pts.length - 1]!.z);
      if (!d.finished && left > 20) fails.push(`bot did not get through the ${name} (${left.toFixed(0)} m short after ${t.toFixed(0)} s)`);
      info.push(`${name} ${t.toFixed(0)} s, damage ${v.damage.toFixed(0)}`);
    }
    this.autopilot = backup;
    this.lastStructuresInfo = info.join(', ');
    return fails;
  }
  lastStructuresInfo = '';

  /** e2e: challenge a traffic car to a street race and check that the opponent races. */
  testStreet(): string[] {
    this.calmPolice();
    const fails: string[] = [];
    const sr = this.streetRaces;
    if (!sr || !this.traffic) return fails;
    const c = this.traffic.cars.find((x) => !x.wrecked && acceptChance(x.def.tags, 1) > 0);
    if (!c) return ['no traffic car to challenge'];
    if (!sr.challenge(c) || !this.race) return ['street race did not start'];
    const race = this.race;
    const d = new RouteDriver(race.points);
    d.obstacles = () => [...this.trafficObstacleList(), ...race.racerObstacles(null)];
    d.onHardStuck = (pt, nx) => this.player.vehicle.reset(new THREE.Vector3(pt.x, pt.y + 0.8, pt.z), Math.atan2(nx.x - pt.x, nx.z - pt.z));
    const backup = this.autopilot;
    // the bot lets the opponent go first: two bots taking the same line side by side can pin each other,
    // which tests the bot, not the street racer
    let held = 0;
    this.autopilot = (dt) => {
      held += dt;
      // 4 s of countdown, then 3 s for the opponent to pull away. The bot's driver is not run while held,
      // or its no-progress recovery would teleport the player up the route.
      if (held < 7 || this.race?.state === 'countdown') return { throttle: 0, brake: 1, steer: 0, handbrake: false, boost: false };
      return d.update(dt, this.player.vehicle);
    };
    const trace: string[] = [];
    for (let i = 0; i < 25; i++) {
      this.simulate(1);
      this.race?.update(1);
      const o = race.racers.find((r) => !r.isPlayer);
      if (o?.ent) {
        const t = o.ent.vehicle.body.translation();
        const pp = this.playerFocus();
        trace.push(`${o.progress.toFixed(0)}m/${o.ent.vehicle.kmh.toFixed(0)}kmh/g${o.ent.vehicle.gear}/want${((o.driver?.targetSpeed ?? 0) * 3.6).toFixed(0)}@${t.x.toFixed(0)},${t.z.toFixed(0)} p${Math.round(Math.hypot(pp.x - t.x, pp.z - t.z))}`);
      }
    }
    this.autopilot = backup;
    const opp = race.racers.find((r) => !r.isPlayer);
    if (!opp) fails.push('street race has no opponent');
    else if (opp.progress < 150) fails.push(`street racer made little progress (${opp.progress.toFixed(0)} m): ${trace.join(' ')}`);
    this.lastStreetInfo = race.racers.map((r) => `${r.name}:${r.progress.toFixed(0)}`).join(' ');
    this.endRace();
    this.calmPolice();
    return fails;
  }
  lastStreetInfo = '';

  /** e2e: Apex List flow. Unlock #10, race them briefly, then grant a win and take the pink slip. */
  testRival(): string[] {
    this.calmPolice();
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
    // the player pulls over to the side so only the AI is measured
    const backupAp = this.autopilot;
    this.autopilot = () => ({ throttle: 0, brake: 0, steer: 0, handbrake: true, boost: false });
    const trail: string[] = [];
    for (let i = 0; i < 25; i++) {
      this.simulate(1);
      this.race?.update(1);
      const rr = race.racers.find((x) => x.name === r.name);
      const tt = rr?.ent?.vehicle.body.translation();
      if (rr && tt && i % 3 === 2) trail.push(`${rr.progress.toFixed(0)}m@${tt.x.toFixed(0)},${tt.z.toFixed(0)}/${rr.ent!.vehicle.kmh.toFixed(0)}kmh`);
    }
    this.autopilot = backupAp;
    const rv = race.racers.find((x) => x.name === r.name);
    if (!rv) fails.push('rival not on the grid');
    else if (rv.progress < 100) fails.push(`rival made little progress (${rv.progress.toFixed(0)} m): ${trail.join(' ')}`);
    this.apex.afterRivalRace({ event: r.race, position: 0, time: 60, cash: 0, rep: 0, won: true, table: [] });
    const btn = [...(this.screens.current?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.startsWith('Take their car'));
    if (!btn) fails.push('pink slip screen missing');
    else btn.click();
    if (!this.profile.garage.some((c) => c.id === r.carId)) fails.push('pink slip car not added to garage');
    if (!this.profile.apex.beaten.includes(10)) fails.push('rival #10 not marked beaten');
    if (this.apex.tagCount() < 1) fails.push('no APEX tag wall at the beaten rival spot');
    this.screens.close();
    // the GHOST finale: police join halfway
    const ghost = RIVALS[9]!;
    const hourBefore = this.env.hour;
    this.setHour(23);
    const gr = this.beginRace(ghost.race, { rival: { name: ghost.name, carId: ghost.carId, color: ghost.color, level: ghost.level } });
    if (gr) {
      gr.state = 'racing';
      gr.racers[0]!.progress = gr.lapLength * 0.5;
      this.updateGhostRun();
      if ((this.police?.stars ?? 0) < 3) fails.push('police did not join the GHOST race halfway');
      this.endRace();
      this.calmPolice();
    }
    this.setHour(hourBefore);
    // restore a clean profile for later steps
    this.profile.apex = { beaten: [], crewWins: {}, notified: [], pinkSlips: [] };
    this.profile.garage = this.profile.garage.slice(0, before);
    this.profile.garageSlots = slots;
    return fails;
  }

  testInfo(): Record<string, unknown> {
    const failures = [...this.testFailures];
    if (this.maxSpeedSeen < 50) failures.push('player car never exceeded 50 km/h (max ' + this.maxSpeedSeen.toFixed(0) + ')');
    return { maxKmh: Math.round(this.maxSpeedSeen), failures, drawCalls: this.renderer.info.render.calls, tris: this.renderer.info.render.triangles, race: this.lastRaceInfo, police: this.lastPoliceInfo, extras: this.lastExtrasInfo, events: this.lastEventsInfo, trial: this.lastTrialInfo, touch: this.lastTouchInfo, structures: this.lastStructuresInfo, street: this.lastStreetInfo, audio: this.audio.ctx ? this.audio.ctx.state + ' radio ' + (this.audio.radio?.def?.name ?? 'off') : 'none', traffic: this.traffic?.stats, peds: this.peds?.peds.length, pedHits: this.peds?.stats.hits };
  }
  shotList(): string[] {
    return this.city ? ['street-day', 'downtown-day', 'downtown-night', 'harbor', 'canyon', 'beach-rain', 'hud', 'race-start', 'dealer', 'tuning', 'phone', 'rival', 'police', 'map', 'settings', 'menu', 'stunt'] : ['test-track'];
  }
  async prepareShot(name: string): Promise<void> {
    this.autopilot = null;
    this.freeCam = null;
    // screenshots show the game after the tutorial, with the clock and district up to date
    this.profile.tutorial.done = true;
    this.hud.setObjective('');
    if (this.race) this.endRace();
    this.hud.center('', 0.01);
    // a regression run before the shots can end in a bust or a result panel: close it, drop the stars
    this.screens.close();
    this.police?.heat.clear();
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
        fc(460, 230, 600, 0, 60, -60);
        break;
      case 'downtown-night':
        set(22.5, 'clear');
        fc(300, 115, 430, 0, 50, -60);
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
      case 'police': {
        this.screens.close();
        set(21.5, 'clear');
        this.teleport(-200, 0);
        this.testSetup();
        this.setHeat(4);
        for (let i = 0; i < 14; i++) this.simulate(1);
        this.rig.mode = 'far';
        break;
      }
      case 'map':
        this.screens.close();
        set(14, 'clear');
        this.calmPolice();
        this.setWaypoint(600, 600);
        this.simulate(2);
        openMap(this);
        break;
      case 'settings':
        this.screens.close();
        set(18.8, 'clear');
        openSettings(this, () => this.screens.close());
        break;
      case 'stunt': {
        this.screens.close();
        this.calmPolice();
        set(17.8, 'clear');
        const fr = this.freeRoam!;
        const r = fr.ramps[1]!;
        const v = this.player.vehicle;
        const fx = Math.sin(r.yaw);
        const fz = Math.cos(r.yaw);
        const backup = this.autopilot;
        this.autopilot = () => ({ throttle: 0.6, brake: 0, steer: 0, handbrake: false, boost: false });
        v.reset(new THREE.Vector3(r.x - fx * 45, r.y + 0.8, r.z - fz * 45), r.yaw);
        this.simulate(0.3);
        v.body.setLinvel({ x: fx * 28, y: 0, z: fz * 28 }, true);
        for (const w of v.wheels) w.omega = 28 / w.radius;
        for (let i = 0; i < 128; i++) {
          this.simulate(1 / 60);
          fr.update(1 / 60);
        }
        this.autopilot = () => ({ throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false });
        this.paused = true; // freeze mid-air for the picture
        const t = v.body.translation();
        fc(t.x - fz * 14 + fx * 6, t.y + 1.5, t.z + fx * 14 + fz * 6, t.x, t.y + 0.5, t.z);
        void backup;
        break;
      }
      case 'menu':
        this.paused = false;
        this.screens.close();
        set(19.3, 'clear');
        this.showMainMenu();
        break;
      case 'race-start':
        set(20.5, 'clear');
        this.beginRace(RACES.find((r) => r.id === 'downtown-circuit')!);
        if (this.race) this.race.time = -1.3; // past the intro swing, camera behind the car
        this.rig.mode = 'far';
        break;
    }
    this.env.updateEnvMap();
    this.frame = Math.ceil(this.frame / 15) * 15 - 1; // next tick refreshes the clock and district name
    if (name === 'stunt') {
      // keep the car frozen in the air: render only
      for (let i = 0; i < 4; i++) this.tick();
      return;
    }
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
  // gentle swell in the vertex shader, and surf foam along the beach where the water meets the sand
  const uTime = { value: 0 };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
varying vec3 vWorldP;
float swell(vec2 p, out vec2 grad) {
  // three travelling waves rolling in from the south-west, south and south-east
  vec2 d1 = normalize(vec2(-0.35, -1.0)); vec2 d2 = normalize(vec2(0.15, -1.0)); vec2 d3 = normalize(vec2(0.6, -1.0));
  float k1 = 0.075, k2 = 0.12, k3 = 0.2;
  float a1 = 0.22, a2 = 0.12, a3 = 0.05;
  float p1 = dot(d1, p) * k1 + uTime * 0.9;
  float p2 = dot(d2, p) * k2 + uTime * 1.3;
  float p3 = dot(d3, p) * k3 + uTime * 1.9;
  grad = d1 * (a1 * k1 * cos(p1)) + d2 * (a2 * k2 * cos(p2)) + d3 * (a3 * k3 * cos(p3));
  return a1 * sin(p1) + a2 * sin(p2) + a3 * sin(p3);
}`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `vec4 wp0 = modelMatrix * vec4(position, 1.0);
vec2 grad;
float amp = 0.35 + 0.65 * smoothstep(830.0, 960.0, wp0.z); // calmer in the shallows
float hgt = swell(wp0.xz, grad) * amp;
vec3 objectNormal = normalize(vec3(-grad.x * amp, 1.0, -grad.y * amp));
#ifdef USE_TANGENT
vec3 objectTangent = vec3(tangent.xyz);
#endif`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = vec3(position);
transformed.y += hgt;
vWorldP = wp0.xyz + vec3(0.0, hgt, 0.0);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec3 vWorldP;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
// surf: bands of foam rolling up the beach (east of the harbor), broken up by a moving pattern
float shore = 1.0 - smoothstep(0.0, 14.0, vWorldP.z - 818.0);
shore *= step(-420.0, vWorldP.x);
float rolls = 0.5 + 0.5 * sin((vWorldP.z - 818.0) * 0.9 + uTime * 1.6 + sin(vWorldP.x * 0.05) * 2.0);
float breakup = 0.5 + 0.5 * sin(vWorldP.x * 0.21 + uTime * 0.7) * sin(vWorldP.x * 0.037 - uTime * 0.4 + vWorldP.z * 0.3);
float foam = shore * smoothstep(0.55, 0.95, rolls * (0.6 + 0.6 * breakup));
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.95, 0.97), foam * 0.85);`,
      );
  };
  // geometry laid out flat in XZ so the vertex shader's y is up
  const geo = new THREE.PlaneGeometry(9000, 4500, 360, 180);
  geo.rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(geo, m);
  water.position.set(0, -0.55, 2700);
  water.onBeforeRender = () => {
    const t = performance.now() / 1000;
    normal.offset.x = t * 0.004;
    normal.offset.y = t * 0.006;
    uTime.value = t;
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
