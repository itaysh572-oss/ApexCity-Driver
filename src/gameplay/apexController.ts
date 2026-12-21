import * as THREE from 'three';
import type { Game } from '../game';
import { RIVALS, RIVAL_BY_RACE, type Rival } from '../data/rivals';
import { getCar } from '../data/cars';
import { nearestNode } from '../ai/pathfinding';
import { apexComplete, beatRival, challenger, pendingMessages, pinkSlipCash, pushMessage, recordRaceWin, rivalState } from './apex';
import type { RaceResult } from './races';
import { escapeHtml } from '../ui/screens';
import { formatMoney } from '../core/math';
import { repForLevel } from '../data/balance';
import { repInfo } from './state';

/** World-side glue for the Apex List: rival marker, challenge screen, pink slips, phone messages. */
export class ApexController {
  private marker: THREE.Mesh;
  private ring: THREE.Mesh;
  private markerRival: Rival | null = null;
  private t = 0;
  private tags = new THREE.Group();
  private tagged = new Set<number>();

  constructor(private game: Game) {
    const geo = new THREE.CylinderGeometry(7, 7, 60, 32, 1, true);
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 0.5, 0.2), transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false });
    this.marker = new THREE.Mesh(geo, mat);
    this.marker.visible = false;
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(7, 0.35, 8, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.2, 0.2) }));
    this.ring.rotation.x = Math.PI / 2;
    this.marker.add(this.ring);
    game.scene.add(this.marker);
    game.scene.add(this.tags);
    this.refreshTags();
    this.deliverMessages();
  }

  /**
   * A spray-painted APEX tag on the road at the start line of every rival the player has beaten: the city remembers.
   * Built from the save, so it is there after a reload.
   */
  tagCount(): number {
    return this.tags.children.length;
  }

  refreshTags(): void {
    const g = this.game;
    const city = g.city?.data;
    if (!city) return;
    for (const r of RIVALS) {
      if (!g.profile.apex.beaten.includes(r.rank) || this.tagged.has(r.rank)) continue;
      const at = this.markerPos(r);
      if (!at) continue;
      this.tagged.add(r.rank);
      // paint the tag on the asphalt at their start line, reading along the road
      const n = city.nodes[nearestNode(city, at.x, at.z)]!;
      const e = city.edges.find((q) => !q.removed && (q.a === n.id || q.b === n.id));
      let yaw = 0;
      if (e) {
        const o = city.nodes[e.a === n.id ? e.b : e.a]!;
        yaw = Math.atan2(o.x - n.x, o.z - n.z);
      }
      const geo = new THREE.PlaneGeometry(11, 3.7);
      geo.rotateX(-Math.PI / 2);
      const decal = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({ map: tagTexture(r.rank, r.name), transparent: true, roughness: 0.7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }),
      );
      // 12 m along the road from the node, so it is not under the junction
      const px = n.x + Math.sin(yaw) * 12;
      const pz = n.z + Math.cos(yaw) * 12;
      decal.position.set(px, n.y + 0.08, pz);
      decal.rotation.y = yaw + Math.PI; // text across the lane, its top pointing down the road: readable when driving toward it
      decal.renderOrder = 2;
      decal.receiveShadow = true;
      this.tags.add(decal);
    }
  }

  /** Start of the rival's race, snapped to the road graph. */
  markerPos(r: Rival): { x: number; y: number; z: number } | null {
    const city = this.game.city?.data;
    if (!city) return null;
    const [x, z] = r.race.via[0]!;
    const n = city.nodes[nearestNode(city, x, z)]!;
    return { x: n.x, y: n.y, z: n.z };
  }

  private available(r: Rival): boolean {
    return rivalState(this.game.profile, r) === 'ready' && (!r.race.night || this.game.isNight());
  }

  /** Rival currently waiting at their marker (or null). */
  activeRival(): Rival | null {
    const r = challenger(this.game.profile);
    return r && this.available(r) ? r : null;
  }

  update(dt: number): void {
    this.t += dt;
    const r = this.game.race ? null : this.activeRival();
    if (r !== this.markerRival) {
      this.markerRival = r;
      const at = r && this.markerPos(r);
      if (at) this.marker.position.set(at.x, at.y + 30, at.z);
    }
    this.marker.visible = !!this.markerRival;
    if (this.marker.visible) {
      this.ring.position.y = -30 + 1 + (Math.sin(this.t * 2) * 0.5 + 0.5) * 6;
    }
    this.game.hud.setPhoneBadge(this.game.profile.messages.filter((m) => !m.read).length);
  }

  near(): Rival | null {
    const r = this.markerRival;
    if (!r || this.game.mode !== 'car') return null;
    const p = this.game.playerFocus();
    return Math.hypot(this.marker.position.x - p.x, this.marker.position.z - p.z) < 11 ? r : null;
  }

  blip(): { x: number; z: number } | null {
    return this.markerRival ? { x: this.marker.position.x, z: this.marker.position.z } : null;
  }

  /** E at the rival marker: challenge screen. */
  challenge(r: Rival): void {
    const g = this.game;
    const car = getCar(r.carId);
    g.screens.open(
      `<h2>APEX LIST #${r.rank}</h2>
       <h3 style="margin:0 0 6px">${escapeHtml(r.name)}</h3>
       <div class="muted">${escapeHtml(r.crew)} · ${escapeHtml(r.district)}</div>
       <p style="font-size:20px;font-style:italic">"${escapeHtml(r.taunt)}"</p>
       <div class="row"><span>Their car</span><b>${escapeHtml(car.brand)} ${escapeHtml(car.model)} <span class="badge">${car.cls}</span></b></div>
       <div class="row"><span>Race</span><b>${escapeHtml(r.race.name)} · ${r.race.type}${r.race.laps && r.race.laps > 1 ? ` · ${r.race.laps} laps` : ''}</b></div>
       <div class="row"><span>Stakes</span><b>Their pink slip</b></div>`,
      [
        { label: 'Race', primary: true, onClick: () => (g.screens.close(), g.beginRace(r.race, { rival: { name: r.name, carId: r.carId, color: r.color, level: r.level } })) },
        { label: 'Not now', onClick: () => g.screens.close() },
      ],
      { onClose: () => g.screens.close() },
    );
  }

  isRivalRace(r: RaceResult): Rival | null {
    return RIVAL_BY_RACE[r.event.id] ?? null;
  }

  /** Called from Game.applyRaceRewards. */
  onRaceRewards(r: RaceResult): void {
    if (r.won && !this.isRivalRace(r)) recordRaceWin(this.game.profile, r.event.id);
    this.deliverMessages();
  }

  /** After a rival race result screen: pink slip choice (if won). */
  afterRivalRace(r: RaceResult): void {
    const g = this.game;
    const rival = this.isRivalRace(r)!;
    g.endRace();
    if (!r.won) {
      g.hud.toast(`${rival.name}: "Come back when you can keep up."`);
      return;
    }
    const car = getCar(rival.carId);
    const p = g.profile;
    const full = p.garage.length >= p.garageSlots;
    const take = (what: 'car' | 'cash') => {
      const res = beatRival(p, rival, what);
      if (!res.ok) return g.hud.toast(res.reason!);
      g.screens.close();
      pushMessage(p, { from: rival.name, text: rival.defeat }, Date.now());
      g.hud.toast(what === 'car' ? `The ${car.brand} ${car.model} is in your garage.` : `+${formatMoney(pinkSlipCash(rival))}`);
      if (rival.rank === 1 || apexComplete(p)) this.ending();
      else {
        const next = challenger(p);
        if (next) pushMessage(p, { from: 'Dex', text: `You just took #${rival.rank}. Next on the list is #${next.rank}, ${next.name}. Win ${next.crewWinsNeeded} of the ${next.crew} races and they'll call you.` }, Date.now());
      }
      this.deliverMessages();
      this.refreshTags();
      g.save();
    };
    g.screens.open(
      `<h2>PINK SLIP</h2><p>${escapeHtml(rival.name)}: "${escapeHtml(rival.defeat)}"</p>
       <div class="row"><span>${escapeHtml(car.brand)} ${escapeHtml(car.model)}</span><b class="badge">${car.cls}</b></div>
       ${full ? '<p class="muted">Your garage is full. Buy a slot at a safehouse to keep their car.</p>' : ''}`,
      [
        { label: `Take their car`, primary: !full, disabled: full, onClick: () => take('car') },
        { label: `Take ${formatMoney(pinkSlipCash(rival))} instead`, primary: full, onClick: () => take('cash') },
      ],
      {},
    );
  }

  private ending(): void {
    const g = this.game;
    g.screens.open(
      `<h2>YOU ARE #1</h2><p style="font-size:20px">GHOST is gone. The Apex List has one name left on it, and it's yours.</p>
       <p class="muted">Thanks for playing Apex City. Free roam continues: collect the Apex Tokens, find the stunt jumps, and keep the police busy.</p>`,
      [{ label: 'Keep driving', primary: true, onClick: () => g.screens.close() }],
      {},
    );
  }

  /** Push any newly unlocked challenge messages to the phone. */
  deliverMessages(): void {
    const p = this.game.profile;
    if (!p.messages.length) {
      pushMessage(p, { from: 'Dex', text: "Welcome to Apex City. I'm Dex, I run the garage at the harbor. Win street races to earn cash and REP. The ten best drivers in town are on the Apex List. Beat their crews, and they'll come to you. Press Tab any time to check your phone." }, Date.now());
    }
    for (const m of pendingMessages(p)) {
      pushMessage(p, m, Date.now());
      this.game.hud.toast(`New message from <b>${escapeHtml(m.from)}</b> <kbd>Tab</kbd>`, 5);
      this.game.audio.message();
    }
  }

  /** Debug: unlock everything below rival index i and jump to their marker. */
  debugJump(i: number): void {
    const g = this.game;
    const p = g.profile;
    const r = RIVALS[i]!;
    p.apex.beaten = RIVALS.slice(0, i).map((x) => x.rank);
    p.apex.crewWins[r.rank] = r.crewWinsNeeded;
    let xp = 0;
    for (let l = 1; l < r.minRep; l++) xp += repForLevel(l);
    p.repXp = Math.max(p.repXp, xp);
    if (r.race.night && !g.isNight()) g.setHour(23);
    this.deliverMessages();
    const at = this.markerPos(r)!;
    g.teleport(at.x, at.z);
    g.hud.toast(`Debug: ${r.name} ready (REP ${repInfo(p).level})`);
  }
}

/** Spray-paint style tag: the rank crossed out, the rival's name struck through, "APEX" over it. */
function tagTexture(rank: number, name: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 172;
  const x = c.getContext('2d')!;
  x.lineJoin = 'round';
  x.font = '900 92px Impact, "Arial Black", sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  // drips
  x.fillStyle = 'rgba(255,43,214,0.8)';
  for (let i = 0; i < 14; i++) {
    const dx = 60 + ((i * 137) % 400);
    x.fillRect(dx, 110, 3, 20 + ((i * 53) % 40));
  }
  x.lineWidth = 10;
  x.strokeStyle = '#141018';
  x.strokeText('APEX', 256, 80);
  const grad = x.createLinearGradient(0, 30, 0, 130);
  grad.addColorStop(0, '#29f0ff');
  grad.addColorStop(1, '#ff2bd6');
  x.fillStyle = grad;
  x.fillText('APEX', 256, 80);
  x.font = '700 30px "Arial Black", sans-serif';
  x.fillStyle = '#ffe600';
  x.fillText(`#${rank} ${name.toUpperCase()}`, 256, 148);
  x.strokeStyle = '#ffe600';
  x.lineWidth = 5;
  x.beginPath();
  x.moveTo(90, 150);
  x.lineTo(422, 144);
  x.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
