import { RIVALS, type Rival } from '../data/rivals';
import { getCar } from '../data/cars';
import { makeCar, repInfo, type Profile } from './state';

/** Pure Apex List rules (no DOM, no three.js) so they can be unit tested. */
export type RivalState = 'beaten' | 'locked' | 'crew' | 'ready';

export function challenger(p: Profile): Rival | null {
  return RIVALS.find((r) => !p.apex.beaten.includes(r.rank)) ?? null;
}

export function crewWins(p: Profile, r: Rival): number {
  return p.apex.crewWins[r.rank] ?? 0;
}

export function rivalState(p: Profile, r: Rival): RivalState {
  if (p.apex.beaten.includes(r.rank)) return 'beaten';
  if (challenger(p) !== r) return 'locked';
  if (crewWins(p, r) < r.crewWinsNeeded || repInfo(p).level < r.minRep) return 'crew';
  return 'ready';
}

/** Human-readable requirement line for the phone's Apex List. */
export function requirementText(p: Profile, r: Rival): string {
  const st = rivalState(p, r);
  if (st === 'beaten') return 'Beaten';
  if (st === 'locked') return `Beat #${r.rank + 1} first`;
  const parts: string[] = [];
  if (crewWins(p, r) < r.crewWinsNeeded) parts.push(`Win ${r.crewWinsNeeded - crewWins(p, r)} more ${r.crew} race${r.crewWinsNeeded - crewWins(p, r) > 1 ? 's' : ''}`);
  if (repInfo(p).level < r.minRep) parts.push(`reach REP ${r.minRep}`);
  if (st === 'ready') return r.race.night ? 'Ready. Find them at night.' : 'Ready. Find them on the map.';
  return parts.join(' and ');
}

export interface PhoneMessage {
  from: string;
  text: string;
}

/** Call after any race win. Counts crew wins for the current challenger. */
export function recordRaceWin(p: Profile, raceId: string): void {
  const r = challenger(p);
  if (r && (r.crewRaces.includes(raceId) || raceId.startsWith(`crew-${r.rank}-`))) p.apex.crewWins[r.rank] = crewWins(p, r) + 1;
}

/** Messages that should arrive now (challenge unlocked). Marks them as sent. */
export function pendingMessages(p: Profile): PhoneMessage[] {
  const out: PhoneMessage[] = [];
  const r = challenger(p);
  if (r && rivalState(p, r) === 'ready' && !p.apex.notified.includes(r.rank)) {
    p.apex.notified.push(r.rank);
    out.push({ from: r.name, text: r.intro });
  }
  return out;
}

export function pushMessage(p: Profile, m: PhoneMessage, time: number): void {
  p.messages.unshift({ from: m.from, text: m.text, time, read: false });
  if (p.messages.length > 40) p.messages.length = 40;
}

/** Reward choice after beating a rival: their car (pink slip) or a cash payout. */
export function pinkSlipCash(r: Rival): number {
  return Math.round(getCar(r.carId).price * 0.35);
}

export function beatRival(p: Profile, r: Rival, take: 'car' | 'cash'): { ok: boolean; reason?: string } {
  if (p.apex.beaten.includes(r.rank)) return { ok: false, reason: 'Already beaten' };
  if (take === 'car' && p.garage.length >= p.garageSlots) return { ok: false, reason: 'Garage full. Take the cash or buy a slot.' };
  p.apex.beaten.push(r.rank);
  if (take === 'car') {
    const c = makeCar(r.carId, r.color);
    c.plate = r.name.replace(/[^A-Z]/g, '').slice(0, 4).padEnd(3, 'X') + ' ' + r.rank;
    p.garage.push(c);
    p.apex.pinkSlips.push(r.carId);
  } else {
    p.cash += pinkSlipCash(r);
  }
  return { ok: true };
}

export function apexComplete(p: Profile): boolean {
  return RIVALS.every((r) => p.apex.beaten.includes(r.rank));
}
