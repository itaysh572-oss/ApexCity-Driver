import * as THREE from 'three';
import type { Game } from '../game';
import { Rng } from '../core/rng';
import { adTexture } from '../world/landmarks';
import { nearestRoadPoint, type Block } from '../world/cityGen';
import { BALANCE } from '../data/balance';
import { formatMoney } from '../core/math';

/**
 * Smashable billboards: 16 roadside ad boards on breakaway posts, off the tarmac in the open parts
 * of the city (and four past the airstrip jumps). Drive through one fast and it shatters.
 * Smashed boards are saved in the profile and stay gone.
 */
export interface Billboard {
  id: number;
  x: number;
  z: number;
  y: number;
  yaw: number; // the board faces this direction
  group: THREE.Group;
}

interface Shard {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  t: number;
}

const W = 9; // board width
const H = 4; // board height
const LIFT = 0.7; // gap between ground and the board's lower edge

export function pointInPoly(x: number, z: number, poly: { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Signed distance of p from the board plane and position along it. */
export function boardHit(b: { x: number; z: number; yaw: number }, px: number, pz: number, halfWidth: number): { across: number; along: number; hit: boolean } {
  const nx = Math.sin(b.yaw);
  const nz = Math.cos(b.yaw);
  const dx = px - b.x;
  const dz = pz - b.z;
  const across = dx * nx + dz * nz;
  const along = dx * nz - dz * nx;
  return { across, along, hit: Math.abs(across) < 1.6 && Math.abs(along) < W / 2 + halfWidth };
}

export class Billboards {
  boards: Billboard[] = [];
  private shards: Shard[] = [];
  private t = 0;

  constructor(private game: Game) {
    this.place();
    const got = new Set(game.profile.billboards);
    for (const b of this.boards) b.group.visible = !got.has(b.id);
  }

  private place(): void {
    const g = this.game;
    const city = g.city!.data;
    const terrain = g.city!.terrain;
    const rng = new Rng(4242);
    const blocked: Block[] = city.blocks.filter((b) => b.kind === 'buildings' || b.kind === 'poi');
    const edges = city.edges.filter((e) => !e.removed && e.points.length > 1 && e.kind !== 'alley');
    const spots: { x: number; z: number; y: number; yaw: number }[] = [];
    // four on the airstrip, a little past each jump
    const fr = g.freeRoam;
    if (fr) {
      for (const r of fr.ramps) {
        const x = r.x + Math.sin(r.yaw) * 30;
        const z = r.z + Math.cos(r.yaw) * 30;
        spots.push({ x, z, y: terrain.heightAt(x, z), yaw: r.yaw + Math.PI });
      }
    }
    let guard = 0;
    while (spots.length < 16 && guard++ < 6000) {
      const e = rng.pick(edges);
      if (e.kind === 'highway' && rng.chance(0.5)) continue;
      const i = rng.int(0, e.points.length - 2);
      const a = e.points[i]!;
      const b = e.points[i + 1]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const L = Math.hypot(dx, dz) || 1;
      const side = rng.chance(0.5) ? 1 : -1;
      const off = e.width / 2 + 9;
      const x = (a.x + b.x) / 2 + (-dz / L) * off * side;
      const z = (a.z + b.z) / 2 + (dx / L) * off * side;
      const y = terrain.heightAt(x, z);
      const roadY = (a.y + b.y) / 2;
      if (Math.abs(y - roadY) > 1.2) continue; // embankment or cliff
      // the ground has to be flat enough to drive on between the road and the board
      const mx = (a.x + b.x) / 2 + (-dz / L) * (e.width / 2 + 4) * side;
      const mz = (a.z + b.z) / 2 + (dx / L) * (e.width / 2 + 4) * side;
      if (Math.abs(terrain.heightAt(mx, mz) - roadY) > 1) continue;
      if (blocked.some((bl) => pointInPoly(x, z, bl.poly) || pointInPoly(mx, mz, bl.poly))) continue;
      const near = nearestRoadPoint(city.nodes, city.edges, x, z);
      if (Math.hypot(near.x - x, near.z - z) < off - 1.5) continue; // another road runs here
      if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < 260)) continue;
      if (city.pois.some((p) => Math.hypot(p.x - x, p.z - z) < 40)) continue;
      // angled 35 degrees to the road so it reads from a car and can be lined up from the road
      const roadYaw = Math.atan2(dx, dz);
      spots.push({ x, z, y, yaw: roadYaw + side * 0.6 });
    }
    const post = new THREE.MeshStandardMaterial({ color: 0x6b6f75, metalness: 0.6, roughness: 0.5 });
    const back = new THREE.MeshStandardMaterial({ color: 0x24262b, roughness: 0.8 });
    spots.forEach((s, id) => {
      const tex = adTexture(id + 3);
      const face = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.35, roughness: 0.5 });
      const group = new THREE.Group();
      const panel = new THREE.Mesh(new THREE.BoxGeometry(W, H, 0.18), [back, back, back, back, face, face]);
      panel.position.y = LIFT + H / 2;
      panel.userData.face = face;
      group.add(panel);
      for (const px of [-W / 2 + 0.6, W / 2 - 0.6]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.22, LIFT + 0.2, 0.22), post);
        p.position.set(px, (LIFT + 0.2) / 2, 0);
        group.add(p);
      }
      group.position.set(s.x, s.y, s.z);
      group.rotation.y = s.yaw;
      g.scene.add(group);
      this.boards.push({ id, ...s, group });
    });
  }

  /** Called every frame after physics. */
  update(dt: number, night: number): void {
    this.t += dt;
    const g = this.game;
    for (const b of this.boards) {
      const face = (b.group.children[0] as THREE.Mesh).userData.face as THREE.MeshStandardMaterial;
      face.emissiveIntensity = 0.3 + night * 1.6;
    }
    if (g.mode === 'car' && !g.race) {
      const v = g.player.vehicle;
      if (v.kmh > 35) {
        const p = v.body.translation();
        for (const b of this.boards) {
          if (!b.group.visible) continue;
          if (Math.abs(p.x - b.x) > 12 || Math.abs(p.z - b.z) > 12) continue;
          if (p.y > b.y + LIFT + H + 0.8) continue; // flew over it
          if (boardHit(b, p.x, p.z, v.spec.body.width / 2).hit) this.smash(b);
        }
      }
    }
    // shards
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i]!;
      s.t += dt;
      s.vel.y -= 9.81 * dt;
      s.mesh.position.addScaledVector(s.vel, dt);
      const ground = g.city!.terrain.heightAt(s.mesh.position.x, s.mesh.position.z) + 0.1;
      if (s.mesh.position.y < ground) {
        s.mesh.position.y = ground;
        s.vel.multiplyScalar(0.35);
        s.vel.y = Math.abs(s.vel.y) * 0.3;
        s.spin.multiplyScalar(0.5);
      }
      s.mesh.rotation.x += s.spin.x * dt;
      s.mesh.rotation.y += s.spin.y * dt;
      s.mesh.rotation.z += s.spin.z * dt;
      if (s.t > 6) {
        g.scene.remove(s.mesh);
        s.mesh.geometry.dispose();
        this.shards.splice(i, 1);
      }
    }
  }

  smash(b: Billboard): void {
    const g = this.game;
    b.group.visible = false;
    if (!g.profile.billboards.includes(b.id)) g.profile.billboards.push(b.id);
    const v = g.player.vehicle;
    const lv = v.body.linvel();
    // slow the car a bit: a board is not nothing
    v.body.setLinvel({ x: lv.x * 0.85, y: lv.y, z: lv.z * 0.85 }, true);
    const panel = b.group.children[0] as THREE.Mesh;
    const mats = panel.material as THREE.Material[];
    // 4 x 3 shards that keep the ad texture
    const cols = 4;
    const rows = 3;
    const cy = Math.cos(b.yaw);
    const sy = Math.sin(b.yaw);
    for (let cx = 0; cx < cols; cx++) {
      for (let ry = 0; ry < rows; ry++) {
        const geo = new THREE.BoxGeometry(W / cols, H / rows, 0.18);
        // map this piece of the texture onto its front and back faces
        const uv = geo.attributes.uv as THREE.BufferAttribute;
        for (let k = 16; k < 24; k++) {
          uv.setXY(k, (cx + uv.getX(k)) / cols, (ry + uv.getY(k)) / rows);
        }
        const m = new THREE.Mesh(geo, mats);
        const lx = (cx + 0.5) * (W / cols) - W / 2;
        const ly = LIFT + (ry + 0.5) * (H / rows);
        m.position.set(b.x + lx * cy, b.y + ly, b.z - lx * sy);
        m.rotation.y = b.yaw;
        const vel = new THREE.Vector3(lv.x * (0.5 + Math.random() * 0.5) + (Math.random() - 0.5) * 6, 2 + Math.random() * 5, lv.z * (0.5 + Math.random() * 0.5) + (Math.random() - 0.5) * 6);
        const spin = new THREE.Vector3((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10);
        g.scene.add(m);
        this.shards.push({ mesh: m, vel, spin, t: 0 });
      }
    }
    g.audio.impact(0.6);
    const n = g.profile.billboards.length;
    const all = n === this.boards.length;
    const cash = BALANCE.freeRoam.billboardCash + (all ? 10000 : 0);
    g.profile.cash += cash;
    g.addRep(60);
    g.hud.center(`BILLBOARD ${n}/${this.boards.length}`, 2.2, 'good');
    g.hud.toast(`Billboard smashed: +${formatMoney(cash)} · +60 REP${all ? '<br>Every billboard in Apex City is down. The ad agencies are furious.' : ''}`);
  }

  /** Debug and tests: put everything back. */
  restore(): void {
    this.game.profile.billboards = [];
    for (const b of this.boards) b.group.visible = true;
  }
}
