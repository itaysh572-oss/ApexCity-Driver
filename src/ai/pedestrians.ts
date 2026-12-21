import * as THREE from 'three';
import { clamp, damp } from '../core/math';
import { Rng } from '../core/rng';
import { DISTRICTS, districtAt } from '../data/districts';
import type { Block, CityData } from '../world/cityGen';
import type { TrafficLights } from './trafficLights';

/**
 * Pedestrians: procedural low-poly humanoids rendered with instanced body parts and animated
 * procedurally. They walk the sidewalk loop around their block, cross at corners, gather at hotspots,
 * dodge speeding cars, get knocked over (non-gory tumble, then get up and limp off angrily), react to
 * horns, cheer at races and film drifts on their phones.
 */
export type PedState = 'walk' | 'wait' | 'cross' | 'idle' | 'flee' | 'dive' | 'tumble' | 'down' | 'getup' | 'cheer' | 'film' | 'sit' | 'angry';

export interface Ped {
  id: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  state: PedState;
  stateTime: number;
  speed: number;
  phase: number; // walk cycle
  loop: { x: number; z: number }[]; // sidewalk loop around a block
  loopIdx: number;
  dir: 1 | -1;
  height: number;
  width: number;
  skin: THREE.Color;
  shirt: THREE.Color;
  pants: THREE.Color;
  hat: boolean;
  bag: boolean;
  limp: number;
  crossTarget: { x: number; z: number } | null;
  crossNode: number;
  barkCooldown: number;
  hotspot: boolean;
  anger: number;
  tumbleSpin: number;
}

export interface PedHost {
  city: CityData;
  lights: TrafficLights;
  playerPos(): THREE.Vector3;
  /** moving vehicles that can hit pedestrians */
  vehicles(): { x: number; z: number; vx: number; vz: number; r: number; yaw: number; isPlayer: boolean }[];
  onBark?(ped: Ped, text: string): void;
  onPedHit?(ped: Ped, speed: number, byPlayer: boolean): void;
  night(): number;
  rain(): number;
  playerDrifting(): boolean;
  raceCrowd(): { x: number; z: number; r: number } | null;
}

const PART = { head: 0, torso: 1, armL: 2, armR: 3, legL: 4, legR: 5, hat: 6, bag: 7 };
const SKIN = ['#f1c9a5', '#e0ac69', '#c68642', '#8d5524', '#5c3a21', '#ffdbac', '#d9a066'];
const BARKS_SPEED = ['Slow down, maniac!', 'Are you insane?!', 'WATCH IT!', 'Learn to drive!', 'My grandma drives better!', 'Hey! Sidewalk!'];
const BARKS_NICE = ['Nice ride!', 'Whoa, sick car!', 'Is that a Kurogane?', 'Clean build!', 'Love the color!'];
const BARKS_HIT = ['OW! My back!', 'You hit me!', "I'm calling a lawyer!", 'Ugh... my knee...', 'Unbelievable!'];
const BARKS_DRIFT = ['Did you see that?!', "I'm posting this!", 'SEND IT!', 'Insane drift!', 'Again! Again!'];
const BARKS_HORN = ['Okay, okay!', 'Relax!', 'Jeez!', 'What?!'];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _o = new THREE.Vector3();

export class PedestrianSystem {
  peds: Ped[] = [];
  group = new THREE.Group();
  meshes: THREE.InstancedMesh[] = [];
  rng = new Rng(4242);
  density = 1;
  maxPeds = 90;
  radius = 140;
  private nextId = 1;
  private blocks: Block[];
  stats = { hits: 0, spawned: 0 };

  constructor(public host: PedHost) {
    this.blocks = host.city.blocks.filter((b) => b.district !== 'hills' && b.district !== 'ring');
    const max = 160;
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
    const geos = [
      new THREE.SphereGeometry(0.13, 8, 6).translate(0, 0.13, 0), // head (pivot at neck)
      // rounded limbs and torso (capsules) instead of boxes: the same sizes, softer silhouettes
      new THREE.CapsuleGeometry(0.18, 0.24, 3, 10).scale(1, 1, 0.62).translate(0, -0.29, 0), // torso (pivot at shoulders)
      new THREE.CapsuleGeometry(0.058, 0.49, 2, 6).translate(0, -0.3, 0), // arm (pivot at shoulder)
      new THREE.CapsuleGeometry(0.058, 0.49, 2, 6).translate(0, -0.3, 0),
      new THREE.CapsuleGeometry(0.082, 0.66, 2, 6).translate(0, -0.41, 0), // leg (pivot at hip)
      new THREE.CapsuleGeometry(0.082, 0.66, 2, 6).translate(0, -0.41, 0),
      new THREE.CylinderGeometry(0.15, 0.15, 0.1, 10).translate(0, 0.3, 0), // hat
      new THREE.BoxGeometry(0.28, 0.3, 0.12).translate(0, -0.35, -0.17), // backpack
    ];
    for (const g of geos) {
      const m = new THREE.InstancedMesh(g, mat, max);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = false;
      m.setColorAt(0, new THREE.Color(1, 1, 1));
      this.meshes.push(m);
      this.group.add(m);
    }
  }

  private sidewalkLoop(b: Block): { x: number; z: number }[] {
    // 1.6 m inside the slab edge = middle of the sidewalk
    const cx = b.cx;
    const cz = b.cz;
    return b.poly.map((p) => {
      const dx = cx - p.x;
      const dz = cz - p.z;
      const L = Math.hypot(dx, dz) || 1;
      return { x: p.x + (dx / L) * 2.2, z: p.z + (dz / L) * 2.2 };
    });
  }

  spawn(minD: number, maxD: number): Ped | null {
    const p = this.host.playerPos();
    for (let attempt = 0; attempt < 10; attempt++) {
      const b = this.rng.pick(this.blocks);
      const d = Math.hypot(b.cx - p.x, b.cz - p.z);
      if (d < minD || d > maxD) continue;
      const dens = DISTRICTS[b.district].pedDensity;
      if (!this.rng.chance(dens / 1.5)) continue;
      const loop = this.sidewalkLoop(b);
      const i = this.rng.int(0, 3);
      const t = this.rng.next();
      const a = loop[i]!;
      const c = loop[(i + 1) % 4]!;
      return this.create(new THREE.Vector3(a.x + (c.x - a.x) * t, 0.15, a.z + (c.z - a.z) * t), loop, i, b.kind === 'plaza' || b.kind === 'park');
    }
    return null;
  }

  create(pos: THREE.Vector3, loop: { x: number; z: number }[], loopIdx: number, idle = false): Ped {
    const r = this.rng;
    const shirtHue = r.next();
    const ped: Ped = {
      id: this.nextId++,
      pos,
      vel: new THREE.Vector3(),
      yaw: 0,
      state: idle && r.chance(0.5) ? 'idle' : 'walk',
      stateTime: r.range(0, 5),
      speed: r.range(1.1, 1.6),
      phase: r.range(0, 6),
      loop,
      loopIdx,
      dir: r.chance(0.5) ? 1 : -1,
      height: r.range(0.92, 1.08),
      width: r.range(0.9, 1.25),
      skin: new THREE.Color(r.pick(SKIN)),
      shirt: new THREE.Color().setHSL(shirtHue, r.range(0.3, 0.8), r.range(0.3, 0.6), THREE.SRGBColorSpace),
      pants: new THREE.Color().setHSL(r.range(0.55, 0.7), r.range(0.1, 0.5), r.range(0.12, 0.35), THREE.SRGBColorSpace),
      hat: r.chance(0.25),
      bag: r.chance(0.3),
      limp: 0,
      crossTarget: null,
      crossNode: -1,
      barkCooldown: 0,
      hotspot: idle,
      anger: 0,
      tumbleSpin: 0,
    };
    this.peds.push(ped);
    this.stats.spawned++;
    return ped;
  }

  /** Spawn a crowd at a spot (race starts, meetups). */
  crowd(x: number, z: number, n: number, radius: number): void {
    for (let i = 0; i < n; i++) {
      const a = this.rng.range(0, Math.PI * 2);
      const r = radius * Math.sqrt(this.rng.next());
      const ped = this.create(new THREE.Vector3(x + Math.cos(a) * r, 0.15, z + Math.sin(a) * r), [{ x, z }, { x, z }, { x, z }, { x, z }], 0, true);
      ped.state = 'idle';
      ped.hotspot = true;
      ped.yaw = Math.atan2(x - ped.pos.x, z - ped.pos.z);
    }
  }

  bark(p: Ped, list: string[], chance = 1): void {
    if (p.barkCooldown > 0 || !this.rng.chance(chance)) return;
    p.barkCooldown = 6;
    this.host.onBark?.(p, this.rng.pick(list));
  }

  /** Horn honked at (x, z): nearby pedestrians jump and complain. */
  horn(x: number, z: number): void {
    for (const p of this.peds) {
      const d = Math.hypot(p.pos.x - x, p.pos.z - z);
      if (d < 18 && (p.state === 'walk' || p.state === 'idle' || p.state === 'wait')) {
        p.state = 'flee';
        p.stateTime = 0;
        p.yaw = Math.atan2(p.pos.x - x, p.pos.z - z);
        this.bark(p, BARKS_HORN, 0.4);
      }
    }
  }

  update(dt: number): void {
    const pp = this.host.playerPos();
    // despawn / spawn
    for (let i = this.peds.length - 1; i >= 0; i--) {
      const p = this.peds[i]!;
      if (Math.hypot(p.pos.x - pp.x, p.pos.z - pp.z) > this.radius + 40) this.peds.splice(i, 1);
    }
    const rainFactor = 1 - this.host.rain() * 0.6;
    const nightFactor = 1 - this.host.night() * 0.4;
    const target = Math.round(this.maxPeds * this.density * rainFactor * nightFactor * DISTRICTS[districtAt(pp.x, pp.z)].pedDensity);
    for (let k = 0; k < 4 && this.peds.length < target; k++) this.spawn(40, this.radius);
    const vehicles = this.host.vehicles();
    const drifting = this.host.playerDrifting();
    for (const p of this.peds) this.updatePed(p, dt, vehicles, drifting, pp);
    this.render();
  }

  private updatePed(p: Ped, dt: number, vehicles: ReturnType<PedHost['vehicles']>, drifting: boolean, pp: THREE.Vector3): void {
    p.stateTime += dt;
    p.barkCooldown -= dt;
    // ---------- Danger check: speeding vehicles ----------
    if (p.state !== 'tumble' && p.state !== 'down' && p.state !== 'getup') {
      for (const v of vehicles) {
        const dx = p.pos.x - v.x;
        const dz = p.pos.z - v.z;
        const d = Math.hypot(dx, dz);
        const speed = Math.hypot(v.vx, v.vz);
        if (d < v.r + 0.45 && speed > 2.5) {
          // hit
          p.state = 'tumble';
          p.stateTime = 0;
          p.vel.set(v.vx * 0.7 + (dx / d) * 2, 3 + speed * 0.12, v.vz * 0.7 + (dz / d) * 2);
          p.tumbleSpin = (Math.random() - 0.5) * 14;
          this.stats.hits++;
          this.host.onPedHit?.(p, speed, v.isPlayer);
          break;
        }
        if (speed > 7 && d < 14) {
          // approaching? project our position onto the vehicle's path
          const along = (-dx * v.vx - dz * v.vz) / speed; // negative = in front
          const lat = Math.abs((-dx * v.vz + dz * v.vx) / speed);
          if (along < 0 && lat < 2.2 && p.state !== 'dive') {
            p.state = 'dive';
            p.stateTime = 0;
            const side = (-dx * v.vz + dz * v.vx) / speed > 0 ? 1 : -1;
            p.vel.set((v.vz / speed) * side * 5.5, 2.2, (-v.vx / speed) * side * 5.5);
            p.yaw = Math.atan2(p.vel.x, p.vel.z);
            if (v.isPlayer) this.bark(p, BARKS_SPEED, 0.7);
          }
        }
      }
    }
    // ---------- State machine ----------
    switch (p.state) {
      case 'walk':
      case 'cross': {
        const target = p.state === 'cross' && p.crossTarget ? p.crossTarget : p.loop[(p.loopIdx + (p.dir > 0 ? 1 : 0)) % 4]!;
        const dx = target.x - p.pos.x;
        const dz = target.z - p.pos.z;
        const d = Math.hypot(dx, dz);
        const spd = p.speed * (p.limp > 0 ? 0.5 : 1) * (p.state === 'cross' ? 1.3 : 1);
        if (d < 0.6) {
          if (p.state === 'cross') {
            p.state = 'walk';
            p.crossTarget = null;
            // adopt the block we arrived at
            const b = this.blockAt(p.pos.x, p.pos.z);
            if (b) {
              p.loop = this.sidewalkLoop(b);
              let best = 0;
              let bd = Infinity;
              p.loop.forEach((c, i) => {
                const dd = Math.hypot(c.x - p.pos.x, c.z - p.pos.z);
                if (dd < bd) {
                  bd = dd;
                  best = i;
                }
              });
              p.loopIdx = best;
            }
          } else {
            // reached a corner
            p.loopIdx = (p.loopIdx + p.dir + 4) % 4;
            if (this.rng.chance(0.3)) this.tryCross(p);
            else if (this.rng.chance(0.08)) {
              p.state = 'idle';
              p.stateTime = 0;
            }
          }
        } else {
          p.yaw = turnTo(p.yaw, Math.atan2(dx, dz), dt * 6);
          p.pos.x += (dx / d) * spd * dt;
          p.pos.z += (dz / d) * spd * dt;
          p.phase += dt * spd * 4.2;
        }
        // nice car comment
        const dpl = Math.hypot(pp.x - p.pos.x, pp.z - p.pos.z);
        if (dpl < 6 && this.rng.chance(dt * 0.05)) this.bark(p, BARKS_NICE, 1);
        if (drifting && dpl < 30 && this.rng.chance(dt * 0.6)) {
          p.state = 'film';
          p.stateTime = 0;
          p.yaw = Math.atan2(pp.x - p.pos.x, pp.z - p.pos.z);
          this.bark(p, BARKS_DRIFT, 0.35);
        }
        if (p.limp > 0) p.limp -= dt;
        break;
      }
      case 'wait': {
        const node = this.host.city.nodes[p.crossNode];
        let go = true;
        if (node && node.light && p.crossTarget) {
          // peds cross with the parallel traffic: moving along x => same as 'ew' approach
          const axis = Math.abs(p.crossTarget.x - p.pos.x) > Math.abs(p.crossTarget.z - p.pos.z) ? 'ew' : 'ns';
          go = this.host.lights.signal(node.id, axis) === 'green';
        } else {
          for (const v of vehicles) if (Math.hypot(v.x - p.pos.x, v.z - p.pos.z) < 18 && Math.hypot(v.vx, v.vz) > 2) go = false;
        }
        if (go || p.stateTime > 25) {
          p.state = 'cross';
          p.stateTime = 0;
        }
        break;
      }
      case 'idle':
      case 'sit':
        if (!p.hotspot && p.stateTime > 6) {
          p.state = 'walk';
          p.stateTime = 0;
        }
        p.phase += dt * 0.5;
        break;
      case 'cheer':
        p.phase += dt * 8;
        // wave at the player's car when it's close (race crowds, a taxi passenger flagging you down)
        if (Math.hypot(pp.x - p.pos.x, pp.z - p.pos.z) < 40) p.yaw = turnTo(p.yaw, Math.atan2(pp.x - p.pos.x, pp.z - p.pos.z), dt * 3);
        if (p.stateTime > 8 && !p.hotspot) p.state = 'walk';
        break;
      case 'film':
        p.yaw = turnTo(p.yaw, Math.atan2(pp.x - p.pos.x, pp.z - p.pos.z), dt * 4);
        if (p.stateTime > 5) {
          p.state = p.hotspot ? 'idle' : 'walk';
          p.stateTime = 0;
        }
        break;
      case 'angry': {
        // a driver whose car the player just wrecked: storms over, shouts, then gives up
        if (p.stateTime < 0) break; // still climbing out
        const dx = pp.x - p.pos.x;
        const dz = pp.z - p.pos.z;
        const d = Math.hypot(dx, dz);
        p.yaw = turnTo(p.yaw, Math.atan2(dx, dz), dt * 5);
        if (d > 2.6 && d < 40) {
          p.pos.x += Math.sin(p.yaw) * 2.4 * dt;
          p.pos.z += Math.cos(p.yaw) * 2.4 * dt;
          p.phase += dt * 7;
        } else p.phase += dt * 10;
        this.bark(p, ['Are you blind?!', 'Look at my car!', 'You owe me a bumper!', 'Get out here!', 'Unbelievable!'], dt * 2);
        if (p.stateTime > 7 || d > 40) {
          p.state = 'walk';
          p.stateTime = 0;
        }
        break;
      }
      case 'flee': {
        const spd = 4.5;
        p.pos.x += Math.sin(p.yaw) * spd * dt;
        p.pos.z += Math.cos(p.yaw) * spd * dt;
        p.phase += dt * spd * 3;
        if (p.stateTime > 3) {
          p.state = p.hotspot ? 'idle' : 'walk';
          p.stateTime = 0;
        }
        break;
      }
      case 'dive':
        p.vel.y -= 9.81 * dt;
        p.pos.addScaledVector(p.vel, dt);
        if (p.pos.y <= 0.15) {
          p.pos.y = 0.15;
          p.vel.set(0, 0, 0);
        }
        if (p.stateTime > 1.4) {
          p.state = 'getup';
          p.stateTime = 0;
        }
        break;
      case 'tumble':
        p.vel.y -= 9.81 * dt;
        p.pos.addScaledVector(p.vel, dt);
        p.yaw += p.tumbleSpin * dt;
        if (p.pos.y <= 0.15) {
          p.pos.y = 0.15;
          p.vel.multiplyScalar(0.5);
          p.vel.y = Math.abs(p.vel.y) > 2 ? Math.abs(p.vel.y) * 0.3 : 0;
          p.tumbleSpin *= 0.5;
        }
        p.vel.x *= 1 - dt * 1.5;
        p.vel.z *= 1 - dt * 1.5;
        if (p.stateTime > 1.6) {
          p.state = 'down';
          p.stateTime = 0;
        }
        break;
      case 'down':
        if (p.stateTime > 2.2) {
          p.state = 'getup';
          p.stateTime = 0;
        }
        break;
      case 'getup':
        if (p.stateTime > 1) {
          p.state = 'walk';
          p.limp = 12;
          p.anger = 10;
          p.stateTime = 0;
          this.bark(p, BARKS_HIT, 1);
          p.speed = 0.9;
        }
        break;
    }
    // Race crowds cheer
    const crowd = this.host.raceCrowd();
    if (crowd && p.hotspot && Math.hypot(p.pos.x - crowd.x, p.pos.z - crowd.z) < crowd.r && p.state === 'idle' && this.rng.chance(dt)) {
      p.state = 'cheer';
      p.stateTime = 0;
    }
  }

  private blockAt(x: number, z: number): Block | null {
    let best: Block | null = null;
    let bd = Infinity;
    for (const b of this.blocks) {
      const d = (b.cx - x) ** 2 + (b.cz - z) ** 2;
      if (d < bd) {
        bd = d;
        best = b;
      }
    }
    return best;
  }

  private tryCross(p: Ped): void {
    // Find the nearest road node; cross to the corner of the neighbouring block across the street
    const city = this.host.city;
    const corner = p.loop[p.loopIdx]!;
    let best = -1;
    let bd = Infinity;
    for (const n of city.nodes) {
      const d = (n.x - corner.x) ** 2 + (n.z - corner.z) ** 2;
      if (d < bd) {
        bd = d;
        best = n.id;
      }
    }
    if (best < 0 || bd > 40 * 40) return;
    const n = city.nodes[best]!;
    // mirror the corner across one axis of the node (choose randomly)
    const target = this.rng.chance(0.5) ? { x: 2 * n.x - corner.x, z: corner.z } : { x: corner.x, z: 2 * n.z - corner.z };
    if (Math.hypot(target.x - corner.x, target.z - corner.z) > 40) return;
    p.crossTarget = target;
    p.crossNode = n.id;
    p.state = 'wait';
    p.stateTime = 0;
  }

  /** Pedestrians on the road, for traffic to brake for. */
  roadObstacles(): { x: number; z: number; r: number; vx: number; vz: number; isPed: boolean }[] {
    const out = [];
    for (const p of this.peds) {
      if (p.state === 'cross' || p.state === 'down' || p.state === 'tumble' || p.state === 'getup' || p.state === 'flee' || p.state === 'dive') {
        out.push({ x: p.pos.x, z: p.pos.z, r: 0.4, vx: 0, vz: 0, isPed: true });
      }
    }
    return out;
  }

  /** extra humanoids rendered with the crowd but not simulated (the on-foot player) */
  extra: Ped[] = [];
  render(): void {
    let i = 0;
    const n = Math.min(this.peds.length, 155);
    for (let k = 0; k < n; k++) {
      const p = this.peds[k]!;
      this.writeInstances(p, i);
      i++;
    }
    for (const p of this.extra) this.writeInstances(p, i++);
    for (const m of this.meshes) {
      m.count = i;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  /** Compose the 8 part matrices for one pedestrian (also used for the on-foot player). */
  writeInstances(p: Ped, i: number): void {
    const h = p.height;
    const w = p.width;
    const hip = 0.95 * h;
    const shoulder = hip + 0.55 * h;
    let swing = 0;
    let armRaise = 0;
    let lean = 0;
    let lie = 0;
    let bob = 0;
    if (p.state === 'angry') {
      armRaise = 2.2 + Math.sin(p.phase) * 0.6; // shaking a fist
      bob = Math.abs(Math.sin(p.phase * 0.5)) * 0.05;
    } else if (p.state === 'walk' || p.state === 'cross' || p.state === 'flee') {
      const amp = p.state === 'flee' ? 0.9 : 0.5;
      swing = Math.sin(p.phase) * amp;
      bob = Math.abs(Math.cos(p.phase)) * 0.04;
      lean = p.state === 'flee' ? 0.2 : 0.03;
      if (p.limp > 0) bob += Math.max(0, Math.sin(p.phase)) * 0.06;
    } else if (p.state === 'cheer') {
      armRaise = 2.6 + Math.sin(p.phase) * 0.4;
      bob = Math.abs(Math.sin(p.phase)) * 0.15;
    } else if (p.state === 'film') {
      armRaise = 1.4;
    } else if (p.state === 'dive') {
      lie = clamp(p.stateTime * 2, 0, 1) * 1.3;
      armRaise = 2.5;
    } else if (p.state === 'tumble' || p.state === 'down') {
      lie = Math.PI / 2;
    } else if (p.state === 'getup') {
      lie = (1 - clamp(p.stateTime, 0, 1)) * (Math.PI / 2);
    } else if (p.state === 'idle' || p.state === 'wait') {
      swing = Math.sin(p.phase) * 0.03;
    }
    const base = new THREE.Matrix4().compose(
      _p.set(p.pos.x, p.pos.y + bob + (lie > 0 ? 0.1 : 0), p.pos.z),
      _q.setFromEuler(_e.set(-(lie + lean), p.yaw, 0, 'YXZ')),
      _s.set(1, 1, 1),
    );
    if (p.state === 'tumble') base.multiply(new THREE.Matrix4().makeRotationZ(p.stateTime * p.tumbleSpin));
    const part = (idx: number, ox: number, oy: number, oz: number, rx: number, sx = 1, sy = 1, sz = 1, color?: THREE.Color) => {
      _m.compose(_o.set(ox, oy, oz), _q.setFromEuler(_e.set(rx, 0, 0)), _s.set(sx, sy, sz));
      _m.premultiply(base);
      this.meshes[idx]!.setMatrixAt(i, _m);
      if (color) this.meshes[idx]!.setColorAt(i, color);
    };
    part(PART.head, 0, shoulder + 0.03, 0, 0, 1, h, 1, p.skin);
    part(PART.torso, 0, shoulder, 0, 0, w, h, w, p.shirt);
    part(PART.armL, 0.24 * w, shoulder - 0.02, 0, -swing - armRaise, 1, h, 1, p.shirt);
    part(PART.armR, -0.24 * w, shoulder - 0.02, 0, swing - (p.state === 'film' ? armRaise : armRaise > 2 ? armRaise : 0), 1, h, 1, p.shirt);
    part(PART.legL, 0.1 * w, hip, 0, swing, 1, h * 1.12, 1, p.pants);
    part(PART.legR, -0.1 * w, hip, 0, -swing, 1, h * 1.12, 1, p.pants);
    part(PART.hat, 0, shoulder + 0.03, 0, 0, p.hat ? 1 : 0, p.hat ? 1 : 0, p.hat ? 1 : 0, p.pants);
    part(PART.bag, 0, shoulder, 0, 0, p.bag ? w : 0, p.bag ? h : 0, p.bag ? 1 : 0, p.pants);
  }

  clear(): void {
    this.peds.length = 0;
  }
}

function turnTo(a: number, b: number, k: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * Math.min(1, k);
}

export { damp };
