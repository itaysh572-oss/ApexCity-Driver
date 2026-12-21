import * as THREE from 'three';
import type { Game } from '../game';
import { Rng } from '../core/rng';
import { formatMoney, formatTime } from '../core/math';
import { CARS, type CarDef } from '../data/cars';
import { densify, nearestNode, randomRoute, rightLane, routePoints } from '../ai/pathfinding';
import { pushMessage } from './apex';
import { makeCar, repInfo, type OwnedCar } from './state';
import type { Ped } from '../ai/pedestrians';

/**
 * Dynamic free-roam events. Every couple of minutes of free driving, someone texts a job:
 * - courier: get a package across town before the clock runs out; dents cost you
 * - hot car: a rare car is parked somewhere for a few minutes; steal it and bring it to the chop shop
 * - checkpoint rush: a string of rings along the streets ahead, against the clock
 * - taxi fare: pick someone up nearby and drive them across town; a smooth ride earns a tip
 * - valet delivery: drive a client's expensive car across town; every dent comes off the pay
 * The player accepts with E (or ignores it, and the offer expires).
 */
export type EventKind = 'courier' | 'hotcar' | 'rush' | 'taxi' | 'valet';

export interface Offer {
  kind: EventKind;
  from: string;
  title: string;
  text: string;
  reward: number;
  expires: number;
}

/** Time allowed for a courier run over a straight-line distance (m). Roads wind, traffic exists. */
export function courierTime(dist: number): number {
  return Math.round(25 + (dist * 1.4) / 17);
}
/** Courier pay: base plus distance, minus 1.5% per point of damage taken on the way. */
export function courierPay(dist: number, damageTaken: number): number {
  const base = 500 + dist * 1.3;
  return Math.max(0, Math.round((base * Math.max(0, 1 - damageTaken * 0.015)) / 10) * 10);
}
/** Rush time over a route length (m). */
export function rushTime(len: number): number {
  return Math.round(12 + len / 19);
}
/** Taxi fare over a straight-line distance (m). */
export function taxiFare(dist: number): number {
  return Math.round((350 + dist * 1.1) / 10) * 10;
}
/** Tip: up to 40% of the fare for a smooth ride; every scare (crash, flight, flat-out speeding) and every point of damage cuts it. */
export function taxiTip(fare: number, damageTaken: number, scares: number): number {
  const t = fare * 0.4 * Math.max(0, 1 - damageTaken * 0.03) - scares * fare * 0.12;
  return Math.max(0, Math.round(t / 10) * 10);
}
/** Tip by passenger mood: a rushed rider pays up to 25% extra for time left over and ignores bumps; a nervous one doubles every scare. */
export function taxiTipFor(mood: TaxiMood, fare: number, damageTaken: number, scares: number, timeLeftFrac: number): number {
  if (mood === 'rushed') return Math.round((taxiTip(fare, damageTaken * 0.5, 0) * 0.5 + fare * 0.25 * Math.min(1, Math.max(0, timeLeftFrac) / 0.4)) / 10) * 10;
  if (mood === 'nervous') return Math.round(taxiTip(fare, damageTaken, scares * 2) * 1.25 / 10) * 10;
  return taxiTip(fare, damageTaken, scares);
}
/** Time allowed for a fare: generous, a passenger is not a race. */
export function taxiTime(dist: number): number {
  return Math.round(40 + (dist * 1.5) / 14);
}
/** Valet pay: 1.2% of the car's price plus distance; 6% off per point of damage, a 25% bonus for a spotless car. */
export function valetPay(price: number, dist: number, damageTaken: number): number {
  const base = price * 0.012 + dist * 0.8;
  const mult = damageTaken < 0.5 ? 1.25 : Math.max(0, 1 - damageTaken * 0.06);
  return Math.max(0, Math.round((base * mult) / 10) * 10);
}
/**
 * Job rating, 1 to 3 stars. Pay-judged jobs (courier, taxi, valet) compare what was paid with the
 * best possible pay; clock-judged jobs (rush, hot car) look at the share of time left.
 */
export function jobStars(kind: EventKind, payRatio: number, timeLeftFrac: number): number {
  const q = kind === 'rush' ? Math.min(1, timeLeftFrac * 2.5) : kind === 'hotcar' ? Math.min(1, timeLeftFrac * 1.6) : payRatio;
  return 1 + (q >= 0.6 ? 1 : 0) + (q >= 0.9 ? 1 : 0);
}
export function starText(n: number): string {
  return '★'.repeat(n) + '☆'.repeat(Math.max(0, 3 - n));
}
export function hotCarBonus(price: number): number {
  return Math.round((price * 0.06) / 50) * 50;
}

interface Active {
  kind: EventKind;
  deadline: number; // game time
  target: THREE.Vector3;
  reward: number;
  damage0: number;
  rings?: THREE.Vector3[];
  ring?: number;
  spotId?: number;
  car?: CarDef;
  phase?: 'steal' | 'deliver' | 'pickup' | 'ride';
  label: string;
  dest?: THREE.Vector3;
  scares?: number;
  scareCd?: number;
  fastT?: number;
  passenger?: Ped | null;
  startT?: number;
  bestPay?: number;
  mood?: TaxiMood;
  timeAllowed?: number;
  prevCar?: OwnedCar;
  dist?: number;
  footT?: number;
  lastDamage?: number;
  airT?: number;
}

const COURIER_FROM = ['Mira (Harbor Deli)', 'Old Kenji', 'Tess at the print shop', 'Pockets Pell'];
const TAXI_FROM = ['Dispatch (Gold Line Cabs)', 'Dispatch (Night Owl Rides)'];
export type TaxiMood = 'normal' | 'rushed' | 'nervous';
const TAXI_RIDERS: [string, TaxiMood][] = [
  ['a nurse going home', 'normal'],
  ['two tourists with a map', 'normal'],
  ['a guy with a cello', 'nervous'],
  ['a grandmother with a cake', 'nervous'],
  ['a chef running late for service', 'rushed'],
  ['a groom who overslept', 'rushed'],
];
const MOOD_LINE: Record<TaxiMood, string> = {
  normal: 'Smooth ride, big tip.',
  rushed: "They're late: get there fast and the tip goes up. Bumps are forgiven.",
  nervous: 'Nervous passenger: every scare counts double, but a gentle ride tips 50%.',
};
const TAXI_SCARED = ['Whoa! Easy!', 'I want to get there alive!', 'Is this a taxi or a rocket?', 'My coffee!', 'Please, slower!'];

const VALET_FROM = ['Mr. Okonkwo (concierge)', 'Ilsa at the Harbor Grand', 'A very polite assistant'];

const COURIER_GOODS = ['a box of cold cuts', 'a sealed envelope', 'a crate of vinyl', 'a cake. A big one', 'spare parts for a race car'];

export class Events {
  offer: Offer | null = null;
  active: Active | null = null;
  private t = 0;
  private nextOffer = 120;
  private rng = new Rng((Date.now() & 0xffff) ^ 0x5151);
  private beam: THREE.Mesh;
  private ringMesh: THREE.Mesh;
  completed = 0;
  lastResult = '';
  lastStars = 0;

  constructor(private game: Game) {
    const beamMat = new THREE.MeshBasicMaterial({ color: 0xffd000, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 120, 16, 1, true), beamMat);
    this.beam.visible = false;
    game.scene.add(this.beam);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x5ff6ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
    this.ringMesh = new THREE.Mesh(new THREE.TorusGeometry(5.5, 0.5, 10, 48), ringMat);
    this.ringMesh.visible = false;
    game.scene.add(this.ringMesh);
  }

  private free(): boolean {
    const g = this.game;
    return g.mode === 'car' && !g.race && !g.screens.isOpen && (g.police?.stars ?? 0) === 0 && !!g.profile.tutorial.done && !g.testDriveActive();
  }

  update(dt: number): void {
    const g = this.game;
    this.t += dt;
    if (this.active) return this.updateActive(dt);
    if (this.offer) {
      if (this.t > this.offer.expires || g.race) {
        this.offer = null;
        this.nextOffer = this.t + 90 + this.rng.range(0, 60);
      }
      return;
    }
    if (this.free() && this.t > this.nextOffer && !this.makeOffer()) this.nextOffer = this.t + 15; // nothing fits here: try again later
  }

  makeOffer(kind?: EventKind): Offer | null {
    const g = this.game;
    const k: EventKind = kind ?? (['courier', 'hotcar', 'rush', 'taxi', 'valet'] as const)[this.rng.int(0, 4)]!;
    const p = g.playerFocus();
    let o: Offer;
    if (k === 'courier') {
      const tgt = this.pickPoint(p, 700, 1500);
      if (!tgt) return null;
      const d = Math.hypot(tgt.x - p.x, tgt.z - p.z);
      o = { kind: k, from: this.rng.pick(COURIER_FROM), title: 'Courier job', text: `I need ${this.rng.pick(COURIER_GOODS)} delivered. You have ${formatTime(courierTime(d))}. Don't scratch it.`, reward: courierPay(d, 0), expires: this.t + 25 };
      this.pending = { target: tgt };
    } else if (k === 'hotcar') {
      const spot = this.pickSpot(p);
      if (!spot) return null;
      const lvl = repInfo(g.profile).level;
      const pool = CARS.filter((c) => !c.tags.includes('police') && !c.tags.includes('bus') && !c.tags.includes('joke') && c.price >= 40000 + lvl * 5000 && c.price <= 90000 + lvl * 25000);
      const car = pool.length ? this.rng.pick(pool) : CARS[0]!;
      spot.def = car;
      spot.color = car.colors[0]!;
      o = { kind: k, from: 'Rook', title: 'Hot car', text: `Someone left a ${car.brand} ${car.model} parked across town. It's yours for four minutes if you can get it to the chop shop.`, reward: hotCarBonus(car.price), expires: this.t + 25 };
      this.pending = { target: new THREE.Vector3(spot.x, 0, spot.z), spotId: spot.id, car };
    } else if (k === 'valet') {
      if (g.testDriveActive()) return null;
      const pick = this.pickNode(p, 80, 260);
      if (!pick) return null;
      const dest = this.pickPoint(pick, 700, 1500);
      if (!dest) return null;
      const lvl = repInfo(g.profile).level;
      const pool = CARS.filter((c) => !c.tags.includes('police') && !c.tags.includes('bus') && !c.tags.includes('joke') && !c.tags.includes('truck') && c.price >= 60000 + lvl * 5000);
      const car = pool.length ? this.rng.pick(pool) : CARS[CARS.length - 1]!;
      const d = Math.hypot(dest.x - pick.x, dest.z - pick.z);
      o = { kind: k, from: this.rng.pick(VALET_FROM), title: 'Valet delivery', text: `A client's ${car.brand} ${car.model} needs to get across town. Not. A. Scratch. Spotless pays 25% extra.`, reward: valetPay(car.price, d, 0), expires: this.t + 25 };
      this.pending = { target: pick, dest, car };
    } else if (k === 'taxi') {
      const pick = this.pickNode(p, 90, 320);
      if (!pick) return null;
      const dest = this.pickPoint(pick, 600, 1400);
      if (!dest) return null;
      const d = Math.hypot(dest.x - pick.x, dest.z - pick.z);
      const [who, mood] = this.rng.pick(TAXI_RIDERS);
      o = { kind: k, from: this.rng.pick(TAXI_FROM), title: 'Taxi fare', text: `Pickup close to you: ${who}. ${MOOD_LINE[mood]}`, reward: taxiFare(d), expires: this.t + 25 };
      this.pending = { target: pick, dest, mood };
    } else {
      const city = g.city!.data;
      const start = nearestNode(city, p.x, p.z);
      let rings: THREE.Vector3[] = [];
      let len = 0;
      // a few tries: some starting points (dead ends, the canyon) give short routes
      for (let attempt = 0; attempt < 5 && rings.length < 5; attempt++) {
        const path = randomRoute(city, start, 1100, () => this.rng.next());
        const pts = densify(routePoints(city, path, (e) => rightLane(e)), 10);
        rings = [];
        len = 0;
        for (let i = 1; i < pts.length; i++) {
          len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z);
          if (len > 140 * (rings.length + 1) && rings.length < 7) rings.push(new THREE.Vector3(pts[i]!.x, pts[i]!.y, pts[i]!.z));
        }
      }
      if (rings.length < 5) return null;
      o = { kind: k, from: 'Juno Vasquez', title: 'Checkpoint rush', text: `${rings.length} rings through the streets near you. ${formatTime(rushTime(len))} on the clock. Show me.`, reward: 300 + rings.length * 120, expires: this.t + 25 };
      this.pending = { target: rings[0]!, rings, len };
    }
    this.offer = o;
    pushMessage(g.profile, { from: o.from, text: `${o.title}: ${o.text} Pays ${formatMoney(o.reward)}.` }, Date.now());
    g.hud.toast(`<b>${o.title}</b> from ${o.from}: ${formatMoney(o.reward)}. Press <kbd>E</kbd> to accept.`, 6);
    g.audio.message();
    return o;
  }
  private pending: { target: THREE.Vector3; mood?: TaxiMood; dest?: THREE.Vector3; spotId?: number; car?: CarDef; rings?: THREE.Vector3[]; len?: number } | null = null;

  /** E with an offer on the table. */
  accept(): void {
    const g = this.game;
    const o = this.offer;
    const pd = this.pending;
    if (!o || !pd) return;
    this.offer = null;
    const p = g.playerFocus();
    const d = Math.hypot(pd.target.x - p.x, pd.target.z - p.z);
    if (o.kind === 'courier') {
      this.active = { kind: 'courier', deadline: this.t + courierTime(d), target: pd.target, reward: o.reward, damage0: g.player.vehicle.damage, label: 'Deliver the package' };
    } else if (o.kind === 'hotcar') {
      this.active = { kind: 'hotcar', deadline: this.t + 240, target: pd.target, reward: o.reward, damage0: 0, spotId: pd.spotId, car: pd.car, phase: 'steal', label: `Steal the ${pd.car!.model}` };
    } else if (o.kind === 'valet') {
      this.active = { kind: 'valet', deadline: this.t + 60 + d / 8, target: pd.target, dest: pd.dest, car: pd.car, reward: o.reward, damage0: 0, phase: 'pickup', label: `Collect the ${pd.car!.model}` };
    } else if (o.kind === 'taxi') {
      const passenger = g.peds ? g.peds.create(pd.target.clone(), [pd.target, pd.target, pd.target, pd.target], 0) : null;
      if (passenger) {
        passenger.state = 'cheer'; // waving the cab down
        passenger.stateTime = -1e6;
      }
      this.active = { kind: 'taxi', deadline: this.t + 60 + d / 8, target: pd.target, dest: pd.dest, reward: o.reward, damage0: 0, phase: 'pickup', scares: 0, scareCd: 0, fastT: 0, passenger, mood: pd.mood ?? 'normal', label: 'Pick up the passenger' };
    } else {
      this.active = { kind: 'rush', deadline: this.t + rushTime(pd.len ?? 1000), target: pd.target, reward: o.reward, damage0: 0, rings: pd.rings, ring: 0, label: 'Checkpoint rush' };
    }
    this.active.startT = this.t;
    g.setWaypoint(this.active.target.x, this.active.target.z);
    g.hud.center(o.title.toUpperCase(), 2, 'good');
  }

  private updateActive(dt: number): void {
    const g = this.game;
    const a = this.active!;
    const left = a.deadline - this.t;
    const p = g.playerFocus();
    // marker
    if (a.kind === 'rush') {
      const r = a.rings![a.ring!]!;
      this.ringMesh.visible = true;
      this.ringMesh.position.set(r.x, g.city!.terrain.heightAt(r.x, r.z) + 5.4, r.z);
      const nx = a.rings![a.ring! + 1] ?? r;
      this.ringMesh.rotation.set(0, Math.atan2(nx.x - r.x, nx.z - r.z), 0);
      this.beam.visible = false;
    } else {
      this.beam.visible = true;
      this.beam.position.set(a.target.x, g.city!.terrain.heightAt(a.target.x, a.target.z) + 60, a.target.z);
      this.ringMesh.visible = false;
    }
    if (left <= 0) return this.finish(false, 'Out of time.');
    if (g.race) return this.finish(false, 'Job dropped for the race.');
    let line = `${a.label}: ${formatTime(left)}`;
    if (a.kind === 'courier') {
      line += ` · ${formatMoney(Math.round((a.reward * Math.max(0, 1 - (g.player.vehicle.damage - a.damage0) * 0.015)) / 10) * 10)}`;
      if (g.mode === 'car' && Math.hypot(a.target.x - p.x, a.target.z - p.z) < 15) {
        const taken = g.player.vehicle.damage - a.damage0;
        const paid = Math.round((a.reward * Math.max(0, 1 - taken * 0.015)) / 10) * 10;
        return this.finish(true, taken > 3 ? `Delivered, a little bruised (${Math.round(taken)}% damage).` : 'Delivered without a scratch.', paid);
      }
    } else if (a.kind === 'valet') {
      if (a.phase === 'pickup') {
        if (g.mode === 'car' && Math.hypot(a.target.x - p.x, a.target.z - p.z) < 12 && Math.abs(g.player.vehicle.kmh) < 10) {
          // the valet hands over the keys: the client's car takes the place of yours, yours waits at the destination
          a.prevCar = g.player.owned ?? g.currentOwned();
          g.respawnPlayerCar(makeCar(a.car!.id, a.car!.colors[0]!));
          a.phase = 'ride';
          a.target = a.dest!;
          a.dist = Math.hypot(a.target.x - p.x, a.target.z - p.z);
          a.damage0 = g.player.vehicle.damage;
          a.deadline = this.t + taxiTime(a.dist) + 20;
          a.footT = 0;
          a.label = `Deliver the ${a.car!.model}`;
          g.setWaypoint(a.target.x, a.target.z);
          g.hud.center('KEYS IN HAND', 2, 'good');
        } else line = `Collect the ${a.car!.model}: ${formatTime(left)}`;
      } else {
        const v = g.player.vehicle;
        a.footT = g.mode === 'foot' ? a.footT! + dt : 0;
        if (a.footT! > 20) return this.finish(false, `You walked away from the ${a.car!.model}. The client is not amused.`);
        const taken = v.damage - a.damage0;
        const pay = valetPay(a.car!.price, a.dist!, taken);
        line = g.mode === 'foot' ? `Get back in the ${a.car!.model}: ${formatTime(Math.max(0, 20 - a.footT!))}` : `Deliver the ${a.car!.model}: ${formatTime(left)} · ${formatMoney(pay)}${taken < 0.5 ? ' (spotless)' : ''}`;
        if (g.mode === 'car' && Math.hypot(a.target.x - p.x, a.target.z - p.z) < 15 && Math.abs(v.kmh) < 15) {
          return this.finish(true, taken < 0.5 ? 'Spotless. The client tips the full bonus.' : `Delivered with ${Math.round(taken)}% damage. The client notices.`, pay);
        }
      }
    } else if (a.kind === 'taxi') {
      const v = g.player.vehicle;
      if (g.mode !== 'car') return this.finish(false, a.phase === 'ride' ? 'Your passenger got out and walked.' : 'Fare cancelled: no cab showed up.');
      if (a.phase === 'pickup') {
        if (a.passenger && g.peds && !g.peds.peds.includes(a.passenger)) a.passenger = null; // despawned far away
        if (Math.hypot(a.target.x - p.x, a.target.z - p.z) < 9 && Math.abs(v.kmh) < 8) {
          if (a.passenger && g.peds) g.peds.peds.splice(g.peds.peds.indexOf(a.passenger), 1);
          a.passenger = null;
          a.phase = 'ride';
          a.target = a.dest!;
          a.damage0 = v.damage;
          a.timeAllowed = taxiTime(Math.hypot(a.target.x - p.x, a.target.z - p.z)) * (a.mood === 'rushed' ? 0.8 : 1);
          a.deadline = this.t + a.timeAllowed;
          a.label = 'Drive your passenger';
          g.setWaypoint(a.target.x, a.target.z);
          g.hud.center('PASSENGER ON BOARD', 2, 'good');
        } else line = `Pick up the passenger: ${formatTime(left)}${Math.hypot(a.target.x - p.x, a.target.z - p.z) < 30 ? ' · stop next to them' : ''}`;
      } else {
        // scares: a fresh dent, leaving the ground, or flat out for a few seconds
        a.scareCd = Math.max(0, a.scareCd! - dt);
        const dentNow = v.damage - a.damage0 - (a.lastDamage ?? 0);
        a.fastT = Math.abs(v.kmh) > 135 ? a.fastT! + dt : 0;
        a.airT = v.wheelsOnGround === 0 ? (a.airT ?? 0) + dt : 0;
        const scared = dentNow > 1.5 || a.airT! > 0.5 || a.fastT! > 2.5;
        a.lastDamage = v.damage - a.damage0;
        if (scared && a.scareCd! <= 0 && !(a.mood === 'rushed' && a.fastT! > 2.5)) {
          a.scares!++;
          a.scareCd = 4;
          a.fastT = 0;
          g.hud.toast(`<b>Passenger:</b> ${this.rng.pick(TAXI_SCARED)}`, 2.5);
        }
        const taken = v.damage - a.damage0;
        const tip = taxiTipFor(a.mood ?? 'normal', a.reward, taken, a.scares!, left / (a.timeAllowed ?? left));
        line = `Drive your passenger: ${formatTime(left)} · fare ${formatMoney(a.reward)} + tip ${formatMoney(tip)}`;
        if (Math.hypot(a.target.x - p.x, a.target.z - p.z) < 15 && Math.abs(v.kmh) < 25) {
          return this.finish(true, tip > a.reward * 0.3 ? `"Best ride I've had all year." Tip ${formatMoney(tip)}.` : tip > 0 ? `"Thanks, I guess." Tip ${formatMoney(tip)}.` : '"Never again." No tip.', a.reward + tip);
        }
      }
    } else if (a.kind === 'hotcar') {
      const spot = g.parked?.spots.find((s) => s.id === a.spotId);
      if (a.phase === 'steal') {
        if (spot?.taken && g.player.owned?.id === a.car!.id) {
          a.phase = 'deliver';
          a.deadline = Math.max(a.deadline, this.t + 150);
          const chop = g.city!.data.pois.find((q) => q.kind === 'chop');
          if (chop) {
            a.target = new THREE.Vector3(chop.x, 0, chop.z);
            g.setWaypoint(chop.x, chop.z);
          }
          a.label = `Bring the ${a.car!.model} to the chop shop`;
          g.hud.center('GOT IT. NOW THE CHOP SHOP', 2, 'good');
        } else if (spot?.taken) return this.finish(false, 'Someone else got to it first.');
      } else {
        if (g.player.owned?.id !== a.car!.id) return this.finish(false, 'You left the car behind.');
        if ((g.police?.stars ?? 0) > 0) line = `Lose the police before the chop shop: ${formatTime(left)}`;
        else if (Math.hypot(a.target.x - p.x, a.target.z - p.z) < 25) return this.finish(true, `Rook's buyer takes a look at the ${a.car!.model}. Nice.`);
      }
    } else {
      const r = a.rings![a.ring!]!;
      if (Math.hypot(r.x - p.x, r.z - p.z) < 7) {
        a.ring!++;
        g.audio.checkpoint();
        if (a.ring! >= a.rings!.length) return this.finish(true, `Rush complete with ${formatTime(left)} to spare.`);
        const nx = a.rings![a.ring!]!;
        a.target = nx;
        g.setWaypoint(nx.x, nx.z);
      }
      line = `Checkpoint rush ${a.ring}/${a.rings!.length}: ${formatTime(left)}`;
    }
    if ((g.police?.stars ?? 0) === 0 || a.kind === 'hotcar') g.hud.setObjective(line);
  }

  private finish(ok: boolean, why: string, pay?: number): void {
    const g = this.game;
    const a = this.active!;
    this.active = null;
    if (a.passenger && g.peds) {
      a.passenger.state = 'walk';
      a.passenger.stateTime = 0;
    }
    if (a.kind === 'valet' && a.prevCar) {
      // the client's people take their car; yours was brought over
      g.respawnPlayerCar(a.prevCar);
    }
    this.beam.visible = false;
    this.ringMesh.visible = false;
    g.clearWaypoint();
    g.hud.setObjective('');
    this.nextOffer = this.t + 120 + this.rng.range(0, 90);
    if (ok) {
      const cash = pay ?? a.reward;
      g.profile.cash += cash;
      g.profile.stats.jobsDone++;
      g.profile.stats.jobEarnings += cash;
      g.addRep(Math.round(30 + cash / 40));
      g.audio.cash();
      this.completed++;
      // rating: best possible pay for the pay-judged jobs, the clock for the others
      const best = a.kind === 'taxi' ? a.reward * (a.mood === 'nervous' ? 1.5 : a.mood === 'rushed' ? 1.45 : 1.4) : a.reward;
      const timeFrac = Math.max(0, a.deadline - this.t) / Math.max(1, a.deadline - (a.startT ?? this.t));
      const stars = jobStars(a.kind, best > 0 ? cash / best : 1, timeFrac);
      const rec = (g.profile.stats.jobStars ??= {});
      const newBest = stars > (rec[a.kind] ?? 0);
      rec[a.kind] = Math.max(rec[a.kind] ?? 0, stars);
      this.lastStars = stars;
      g.hud.center(`JOB DONE ${starText(stars)}`, 2.2, 'good');
      g.hud.toast(`${why} +${formatMoney(cash)}${newBest && stars === 3 ? ' · Best rating for this job!' : ''}`, 5);
    } else {
      g.hud.center('JOB FAILED', 2);
      g.hud.toast(why, 4);
    }
    this.lastResult = `${a.kind} ${ok ? 'ok' : 'fail'}`;
  }

  cancel(): void {
    if (this.active) this.finish(false, 'Job cancelled.');
    this.offer = null;
  }

  private pickPoint(p: THREE.Vector3, min: number, max: number): THREE.Vector3 | null {
    const city = this.game.city!.data;
    const cands = city.pois.filter((q) => q.kind !== 'landmark').map((q) => new THREE.Vector3(q.x, q.y, q.z));
    for (const n of city.nodes) if (this.rng.chance(0.08)) cands.push(new THREE.Vector3(n.x, n.y, n.z));
    const ok = cands.filter((c) => {
      const d = Math.hypot(c.x - p.x, c.z - p.z);
      return d > min && d < max;
    });
    return ok.length ? this.rng.pick(ok) : null;
  }

  /** A road node (kerbside pickup) in a distance ring around p. */
  private pickNode(p: THREE.Vector3, min: number, max: number): THREE.Vector3 | null {
    const ok = this.game.city!.data.nodes.filter((n) => {
      const d = Math.hypot(n.x - p.x, n.z - p.z);
      return d > min && d < max && !n.roundabout;
    });
    if (!ok.length) return null;
    const n = this.rng.pick(ok);
    return new THREE.Vector3(n.x, n.y, n.z);
  }

  private pickSpot(p: THREE.Vector3) {
    const pk = this.game.parked;
    if (!pk) return null;
    const ok = pk.spots.filter((s) => {
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      return !s.taken && d > pk.radius + 40 && d < 1100;
    });
    return ok.length ? this.rng.pick(ok) : null;
  }
}
