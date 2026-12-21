import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { Game } from '../game';
import { BALANCE } from '../data/balance';
import { Rng } from '../core/rng';
import { formatMoney } from '../core/math';
import { RIVALS } from '../data/rivals';
import { computePI } from '../vehicles/upgrades';

/**
 * Free-roam extras: near-miss combos, 30 hidden Apex Tokens, speed cameras with a rival
 * leaderboard, and stunt-jump ramps with slow motion.
 */
export interface SpeedCam {
  id: number;
  x: number;
  z: number;
  y: number;
  name: string;
}

export interface Ramp {
  id: number;
  x: number;
  z: number;
  y: number;
  yaw: number;
}

/** Rival records on each speed camera (km/h): rank 1 is fastest. */
export function rivalCamRecord(camId: number, rank: number): number {
  return Math.round(150 + (11 - rank) * 14 + ((camId * 37 + rank * 11) % 13));
}

export class FreeRoam {
  tokens: { id: number; pos: THREE.Vector3 }[] = [];
  cams: SpeedCam[] = [];
  ramps: Ramp[] = [];
  private tokenMesh: THREE.InstancedMesh | null = null;
  private camFlash: THREE.PointLight;
  private camFlashT = 0;
  private camCooldown = new Map<number, number>();
  private t = 0;
  // near miss
  combo = 0;
  comboT = 0;
  private comboCash = 0;
  private passed = new Map<number, number>(); // traffic car id -> time of last near miss
  // stunt jump
  private jump: { ramp: Ramp; start: THREE.Vector3; air: number; done: boolean; t: number } | null = null;
  slowMo = 1;
  // car meets
  private meetT = 0;
  private meetDone = new Map<string, number>(); // poi id -> game time of last rating
  lastRating: { score: number; notes: string[] } | null = null;

  constructor(private game: Game) {
    this.camFlash = new THREE.PointLight(0xffffff, 0, 40, 2);
    game.scene.add(this.camFlash);
    this.placeTokens();
    this.placeCams();
    this.placeRamps();
  }

  private placeTokens(): void {
    const city = this.game.city!.data;
    const rng = new Rng(3030);
    const edges = city.edges.filter((e) => !e.removed && e.kind !== 'highway' && e.points.length > 1);
    const used: THREE.Vector3[] = [];
    let id = 0;
    let guard = 0;
    while (this.tokens.length < 30 && guard++ < 2000) {
      const e = rng.pick(edges);
      const i = rng.int(0, e.points.length - 2);
      const a = e.points[i]!;
      const b = e.points[i + 1]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const L = Math.hypot(dx, dz) || 1;
      const side = rng.chance(0.5) ? 1 : -1;
      const off = e.width / 2 + 2.2;
      const p = new THREE.Vector3((a.x + b.x) / 2 + (-dz / L) * off * side, (a.y + b.y) / 2 + 1.3, (a.z + b.z) / 2 + (dx / L) * off * side);
      if (used.some((u) => u.distanceTo(p) < 140)) continue;
      used.push(p);
      this.tokens.push({ id: id++, pos: p });
    }
    const geo = new THREE.OctahedronGeometry(0.7, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x29f0ff, emissive: 0x29f0ff, emissiveIntensity: 3, metalness: 0.3, roughness: 0.2 });
    this.tokenMesh = new THREE.InstancedMesh(geo, mat, this.tokens.length);
    this.tokenMesh.frustumCulled = false;
    this.game.scene.add(this.tokenMesh);
    this.syncTokens();
  }

  private syncTokens(): void {
    const m = this.tokenMesh!;
    const got = new Set(this.game.profile.tokens);
    const mat = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.t * 2);
    this.tokens.forEach((tk, i) => {
      const s = got.has(tk.id) ? 0 : 1;
      mat.compose(tk.pos.clone().add(new THREE.Vector3(0, Math.sin(this.t * 2 + i) * 0.25, 0)), q, new THREE.Vector3(s, s * 1.4, s));
      m.setMatrixAt(i, mat);
    });
    m.instanceMatrix.needsUpdate = true;
  }

  private placeCams(): void {
    const city = this.game.city!.data;
    const pick = (kind: string, n: number, names: string[]) => {
      const edges = city.edges.filter((e) => !e.removed && e.kind === kind && e.length > 120).sort((a, b) => b.length - a.length);
      const step = Math.max(1, Math.floor(edges.length / n));
      for (let i = 0; i < n && i * step < edges.length; i++) {
        const e = edges[i * step]!;
        const p = e.points[Math.floor(e.points.length / 2)]!;
        this.cams.push({ id: this.cams.length, x: p.x, z: p.z, y: p.y, name: names[i] ?? `${kind} cam ${i + 1}` });
      }
    };
    pick('highway', 4, ['Ring North', 'Ring East', 'Ring South', 'Ring West']);
    pick('avenue', 2, ['Spire Avenue', 'Harbor Avenue']);
    pick('boulevard', 1, ['Sunset Boulevard']);
    // simple pole + box visuals
    const pole = new THREE.MeshStandardMaterial({ color: 0x555a60, metalness: 0.7, roughness: 0.4 });
    const box = new THREE.MeshStandardMaterial({ color: 0xffcc00, emissive: 0x332200 });
    for (const c of this.cams) {
      const r = this.roadSide(c.x, c.z, 1);
      const g = new THREE.Group();
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 5.5, 8), pole);
      p.position.y = 2.75;
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.9), box);
      b.position.y = 5.6;
      g.add(p, b);
      g.position.set(r.x, c.y, r.z);
      this.game.scene.add(g);
    }
  }

  /** A point beside the road at (x, z). */
  private roadSide(x: number, z: number, side: number): { x: number; z: number } {
    const city = this.game.city!.data;
    let best = { x, z };
    let bd = Infinity;
    for (const e of city.edges) {
      if (e.removed) continue;
      for (let i = 0; i < e.points.length - 1; i++) {
        const a = e.points[i]!;
        const d = Math.hypot(a.x - x, a.z - z);
        if (d < bd) {
          bd = d;
          const b = e.points[i + 1]!;
          const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
          best = { x: x + (-(b.z - a.z) / L) * (e.width / 2 + 1.2) * side, z: z + ((b.x - a.x) / L) * (e.width / 2 + 1.2) * side };
        }
      }
    }
    return best;
  }

  private placeRamps(): void {
    const city = this.game.city!;
    const a = city.data.airstrip;
    const spots: [number, number, number][] = [
      [a.x0 + 30, -450, Math.PI],
      [a.x1 - 30, 0, 0],
      [a.x0 + 30, 150, 0],
      [a.x1 - 30, -300, Math.PI],
    ];
    const mat = new THREE.MeshStandardMaterial({ color: 0xd8a020, roughness: 0.6, metalness: 0.2 });
    const stripe = new THREE.MeshStandardMaterial({ color: 0x111111 });
    spots.forEach(([x, z, yaw], id) => {
      const y = city.terrain.heightAt(x, z);
      this.ramps.push({ id, x, z, y, yaw });
      // wedge: 6 m wide, 12 m long, rising to 2 m
      const len = 12;
      const h = 2;
      const ang = Math.atan2(h, len);
      const g = new THREE.Group();
      const slab = new THREE.Mesh(new THREE.BoxGeometry(6, 0.3, Math.hypot(len, h)), mat);
      slab.rotation.x = -ang;
      slab.position.set(0, h / 2, 0);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(6.05, 0.32, 0.6), stripe);
      bar.rotation.x = -ang;
      bar.position.set(0, h - 0.05, len / 2 - 0.4);
      g.add(slab, bar);
      g.position.set(x, y, z);
      g.rotation.y = yaw;
      this.game.scene.add(g);
      // physics: a thin tilted cuboid
      const world = this.game.physics;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-ang, yaw, 0, 'YXZ'));
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y + h / 2, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }));
      world.createCollider(RAPIER.ColliderDesc.cuboid(3, 0.15, Math.hypot(len, h) / 2), body);
    });
  }

  update(dt: number): void {
    const g = this.game;
    if (!g.city) return;
    this.t += dt;
    const p = g.playerFocus();
    // tokens
    if (Math.floor(this.t * 20) % 2 === 0) this.syncTokens();
    for (const tk of this.tokens) {
      if (g.profile.tokens.includes(tk.id)) continue;
      if (Math.abs(tk.pos.x - p.x) < 3.2 && Math.abs(tk.pos.z - p.z) < 3.2 && Math.abs(tk.pos.y - p.y) < 4) {
        g.profile.tokens.push(tk.id);
        const n = g.profile.tokens.length;
        const bonus = n % 10 === 0 ? BALANCE.freeRoam.tokenCash * 5 : 0;
        g.profile.cash += BALANCE.freeRoam.tokenCash + bonus;
        g.profile.repXp += 40;
        g.hud.center(`APEX TOKEN ${n}/30`, 2, 'good');
        g.hud.toast(`+${formatMoney(BALANCE.freeRoam.tokenCash + bonus)}${bonus ? ' (bonus for every 10 tokens)' : ''}`);
        g.audio.cash();
        g.save();
      }
    }
    if (g.mode !== 'car' || g.race || g.menuMode) {
      this.endCombo(false);
      return;
    }
    const v = g.player.vehicle;
    this.updateMeet(dt);
    // speed cameras
    this.camFlashT -= dt;
    this.camFlash.intensity = this.camFlashT > 0 ? 400 : 0;
    for (const c of this.cams) {
      const cd = this.camCooldown.get(c.id) ?? 0;
      if (this.t < cd) continue;
      if (Math.hypot(c.x - p.x, c.z - p.z) < 14 && v.kmh > 40) {
        this.camCooldown.set(c.id, this.t + 6);
        const kmh = Math.round(v.kmh);
        const best = g.profile.stats.speedCams[c.id] ?? 0;
        if (kmh > best) g.profile.stats.speedCams[c.id] = kmh;
        const beaten = RIVALS.filter((r) => kmh > rivalCamRecord(c.id, r.rank)).length;
        g.hud.center(`${c.name.toUpperCase()}  ${kmh} km/h`, 2.2, kmh > best ? 'good' : '');
        g.hud.toast(`Speed cam: ${kmh} km/h${kmh > best ? ' (new best)' : ` (best ${best})`} · faster than ${beaten}/10 Apex rivals`);
        this.camFlash.position.set(c.x, c.y + 6, c.z);
        this.camFlashT = 0.12;
      }
    }
    // near misses: fast pass right beside a traffic car without touching it
    if (g.traffic && v.kmh > 60) {
      const t = v.body.translation();
      const lv = v.body.linvel();
      for (const c of g.traffic.cars) {
        if (c.wrecked) continue;
        const dx = c.pos.x - t.x;
        const dz = c.pos.z - t.z;
        const d = Math.hypot(dx, dz);
        if (d > 4.2 || d < 2.2) continue;
        const rel = Math.hypot(lv.x - Math.sin(c.yaw) * c.speed, lv.z - Math.cos(c.yaw) * c.speed);
        if (rel < 9) continue;
        const last = this.passed.get(c.id) ?? -10;
        if (this.t - last < 3) continue;
        this.passed.set(c.id, this.t);
        this.combo++;
        this.comboT = 3;
        this.comboCash += BALANCE.freeRoam.nearMissCash * Math.min(10, this.combo);
        v.boost = Math.min(v.boostCapacity, v.boost + BALANCE.boost.nearMissGain);
        g.audio.nearMiss();
      }
    }
    if (this.combo > 0) {
      this.comboT -= dt;
      g.hud.setCombo(`NEAR MISS x${this.combo} <span class="muted">+${formatMoney(this.comboCash)}</span>`);
      if (this.comboT <= 0) this.endCombo(true);
    }
    // stunt jumps
    const airborne = v.wheels.every((w) => !w.contact);
    const landed = v.wheels.some((w) => w.contact);
    if (!this.jump) {
      for (const r of this.ramps) {
        if (Math.hypot(r.x - p.x, r.z - p.z) < 8 && v.kmh > 50) {
          this.jump = { ramp: r, start: p.clone(), air: 0, done: false, t: 0 };
          break;
        }
      }
    } else {
      const j = this.jump;
      j.t += dt;
      if (airborne) {
        j.air += dt;
        this.slowMo = j.air > 0.25 ? 0.4 : 1;
      } else if (j.air > 0.25 && landed) {
        const dist = Math.hypot(p.x - j.start.x, p.z - j.start.z);
        this.slowMo = 1;
        const first = !g.profile.stuntJumps.includes(j.ramp.id);
        if (dist > 25) {
          const cash = Math.round(BALANCE.freeRoam.stuntJumpCash * (first ? 1 : 0.25) * (dist / 40));
          g.profile.cash += cash;
          if (first) g.profile.stuntJumps.push(j.ramp.id);
          g.hud.center(`STUNT JUMP ${Math.round(dist)} m`, 2.4, 'good');
          g.hud.toast(`+${formatMoney(cash)}${first ? ` · stunt jumps ${g.profile.stuntJumps.length}/${this.ramps.length}` : ''}`);
          g.audio.cash();
          g.save();
        }
        this.jump = null;
      } else if (j.t > 4) {
        this.slowMo = 1;
        this.jump = null;
      }
    }
  }

  /** Park at a meetup spot (night) and the crowd gathers to rate your build. */
  private updateMeet(dt: number): void {
    const g = this.game;
    const v = g.player.vehicle;
    const p = g.playerFocus();
    const meet = g.city!.data.pois.find((q) => (q.kind === 'meetup' || q.kind === 'viewpoint') && Math.hypot(q.x - p.x, q.z - p.z) < 30);
    const owned = g.player.owned;
    if (!meet || !owned || Math.abs(v.speed) > 1 || !g.isNight() || (g.police?.stars ?? 0) > 0) {
      this.meetT = 0;
      return;
    }
    const last = this.meetDone.get(meet.id) ?? -1e9;
    if (this.t - last < 240) return;
    this.meetT += dt;
    if (this.meetT > 0.1 && this.meetT - dt <= 0.1) {
      g.peds?.crowd(p.x, p.z, 12, 9);
      g.hud.toast(`People wander over to look at your car...`, 3);
    }
    if (this.meetT > 4) {
      this.meetT = 0;
      this.meetDone.set(meet.id, this.t);
      const r = rateBuild(owned, computePI(v.spec));
      this.lastRating = r;
      const rep = Math.round(r.score * 1.5);
      const cash = Math.round(r.score * 6);
      g.profile.repXp += rep;
      g.profile.cash += cash;
      g.hud.center(`CAR MEET: ${r.score}/100`, 3, r.score >= 60 ? 'good' : '');
      g.hud.toast(`${r.notes.slice(0, 2).join(' ')}<br>+${rep} REP · +${formatMoney(cash)}`, 6);
      g.audio.cash();
      g.save();
    }
  }

  /** A crash ends the combo without paying. */
  crash(): void {
    if (this.combo > 0) {
      this.game.hud.setCombo('<span style="color:#ff3355">COMBO LOST</span>');
      setTimeout(() => this.game.hud.setCombo(''), 1200);
    }
    this.combo = 0;
    this.comboCash = 0;
  }

  private endCombo(pay: boolean): void {
    if (this.combo === 0) return;
    if (pay && this.comboCash > 0) {
      this.game.profile.cash += this.comboCash;
      this.game.hud.toast(`Near-miss combo x${this.combo}: +${formatMoney(this.comboCash)}`);
      this.game.audio.cash();
    }
    this.combo = 0;
    this.comboCash = 0;
    this.game.hud.setCombo('');
  }
}

/** Car meet rating out of 100 for a build. Pure, so it can be tested. */
export function rateBuild(o: { upgrades: Record<string, number | undefined>; finish: string; underglow: string | null; rimDark: boolean; plate: string; damage: number; spoiler?: string }, pi: number): { score: number; notes: string[] } {
  const notes: string[] = [];
  let s = 10 + Math.min(35, Math.max(0, (pi - 150) / 15));
  const ups = Object.values(o.upgrades).reduce<number>((a, b) => a + (b ?? 0), 0);
  s += Math.min(25, ups * 2.5);
  if (ups >= 6) notes.push('"That thing is built, not bought."');
  if (o.finish !== 'metallic') {
    s += 8;
    notes.push(`"${o.finish[0]!.toUpperCase() + o.finish.slice(1)} paint? Clean."`);
  }
  if (o.underglow) {
    s += 7;
    notes.push('"The underglow, though!"');
  }
  if (o.rimDark) s += 4;
  if (o.spoiler && o.spoiler !== 'none') s += 5;
  if (!/^APX \d{3}$/.test(o.plate)) {
    s += 4;
    notes.push(`"Plate says ${o.plate}. Respect."`);
  }
  s -= o.damage * 0.25;
  if (o.damage > 30) notes.push('"Bro, wash it. And fix it."');
  if (pi > 700) notes.push('"Is that even street legal?"');
  if (notes.length === 0) notes.push('"Nice ride."');
  return { score: Math.max(0, Math.min(100, Math.round(s))), notes };
}
