import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CameraRig } from './core/cameraRig';
import { Input } from './core/input';
import { getCar } from './data/cars';
import { Hud } from './ui/hud';
import { createCarVisual, syncWheels, type CarVisual } from './vehicles/carGenerator';
import { applyUpgrades } from './vehicles/upgrades';
import { ASSIST_PRESETS, Vehicle, type VehicleInput } from './vehicles/vehicle';
import { buildTestTrack, dynamicProps } from './world/testTrack';

export const FIXED_DT = 1 / 60;

export interface CarEntity {
  vehicle: Vehicle;
  visual: CarVisual;
}

/** Top-level game object: owns renderer, physics, input and all systems. */
export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  rig: CameraRig;
  input: Input;
  physics!: RAPIER.World;
  hud: Hud;
  player!: CarEntity;
  container: HTMLElement;
  sun!: THREE.DirectionalLight;
  time = 0;
  private acc = 0;
  private last = performance.now();
  frame = 0;
  fps = 60;
  paused = false;
  autopilot: ((dt: number) => VehicleInput) | null = null;
  nanDetected = false;
  stepsRun = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.className = 'three';
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 4000);
    this.rig = new CameraRig(this.camera);
    this.input = new Input();
    this.hud = new Hud(container);
    window.addEventListener('resize', () => this.onResize());
  }

  async init(): Promise<void> {
    await RAPIER.init();
    this.physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.physics.timestep = FIXED_DT;
    this.scene.background = new THREE.Color(0x8fb6d8);
    this.scene.fog = new THREE.Fog(0x8fb6d8, 200, 900);
    const hemi = new THREE.HemisphereLight(0xcfe6ff, 0x404030, 0.9);
    this.scene.add(hemi);
    this.sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
    this.sun.position.set(80, 120, 40);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const s = this.sun.shadow.camera;
    s.left = s.bottom = -80;
    s.right = s.top = 80;
    s.near = 1;
    s.far = 400;
    this.scene.add(this.sun, this.sun.target);

    const spawn = buildTestTrack(this.scene, this.physics);
    this.player = this.spawnCar('kurogane-kitsune', spawn.pos, spawn.yaw);
  }

  spawnCar(id: string, pos: THREE.Vector3, yaw: number, color?: string): CarEntity {
    const def = getCar(id);
    const spec = applyUpgrades(def);
    const vehicle = new Vehicle(this.physics, spec, pos, yaw);
    vehicle.assists = { ...ASSIST_PRESETS.realistic };
    const visual = createCarVisual(def, { color });
    this.scene.add(visual.root);
    return { vehicle, visual };
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  start(): void {
    const loop = () => {
      requestAnimationFrame(loop);
      this.tick();
    };
    requestAnimationFrame(loop);
  }

  /** Run fixed physics steps without rendering (used by automated tests). */
  simulate(seconds: number): void {
    const steps = Math.round(seconds / FIXED_DT);
    for (let i = 0; i < steps; i++) this.fixedStep(FIXED_DT);
  }

  private fixedStep(dt: number): void {
    const p = this.player.vehicle;
    const input = this.autopilot ? this.autopilot(dt) : this.input.controls();
    p.step(dt, input);
    this.physics.step();
    p.postStep(dt);
    for (const d of dynamicProps) {
      const t = d.body.translation();
      const r = d.body.rotation();
      d.mesh.position.set(t.x, t.y, t.z);
      d.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
    if (p.hasNaN()) this.nanDetected = true;
    this.time += dt;
    this.stepsRun++;
  }

  // ---------- Automated test hooks (used by scripts/e2e.mjs) ----------
  maxSpeedSeen = 0;
  async testSetup(): Promise<void> {
    let t = 0;
    this.autopilot = (dt) => {
      t += dt;
      const v = this.player.vehicle;
      this.maxSpeedSeen = Math.max(this.maxSpeedSeen, v.kmh);
      return { throttle: 1, brake: 0, steer: Math.sin(t * 0.6) * 0.5, handbrake: t % 9 > 8.4, boost: t % 7 < 1 };
    };
  }
  testSample(): Record<string, number> {
    const v = this.player.vehicle;
    const p = v.body.translation();
    return { kmh: Math.round(v.kmh), x: Math.round(p.x), y: +p.y.toFixed(2), z: Math.round(p.z), gear: v.gear, rpm: Math.round(v.rpm), stuckAi: 0 };
  }
  testInfo(): Record<string, unknown> {
    const failures: string[] = [];
    if (this.maxSpeedSeen < 60) failures.push('player car never exceeded 60 km/h (max ' + this.maxSpeedSeen.toFixed(0) + ')');
    return { maxKmh: Math.round(this.maxSpeedSeen), failures };
  }
  shotList(): string[] {
    return ['m1-driving'];
  }
  async prepareShot(_name: string): Promise<void> {
    this.autopilot = null;
    for (let i = 0; i < 3; i++) this.tick();
  }

  private tmpPos = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpVel = new THREE.Vector3();

  tick(): void {
    const now = performance.now();
    let dt = (now - this.last) / 1000;
    this.last = now;
    dt = Math.min(dt, 0.1);
    this.fps = this.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    this.input.poll();
    if (this.input.pressed('camera')) this.rig.next();
    if (this.input.pressed('shiftUp')) this.player.vehicle.shiftUp();
    if (this.input.pressed('shiftDown')) this.player.vehicle.shiftDown();
    if (this.input.pressed('reset')) {
      const v = this.player.vehicle;
      const t = v.body.translation();
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(v.currQuat);
      v.reset(new THREE.Vector3(t.x, t.y + 1.5, t.z), Math.atan2(fwd.x, fwd.z));
    }
    if (!this.paused) {
      this.acc += dt;
      let n = 0;
      while (this.acc >= FIXED_DT && n < 5) {
        this.fixedStep(FIXED_DT);
        this.acc -= FIXED_DT;
        n++;
      }
      if (n === 5) this.acc = 0;
    }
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
    this.rig.updateCar(dt, this.tmpPos, this.tmpQuat, this.tmpVel, v.spec.body, c.lookBack, v.boosting);
    this.sun.position.set(this.tmpPos.x + 80, this.tmpPos.y + 120, this.tmpPos.z + 40);
    this.sun.target.position.copy(this.tmpPos);
    this.hud.drawTach(v.rpm, v.spec.redline, v.speed, v.gear, v.boost, v.boostCapacity, v.boosting, v.spec.sound === 'ev');
    this.hud.update(dt);
    this.renderer.render(this.scene, this.camera);
    this.input.endFrame();
    this.frame++;
  }
}
