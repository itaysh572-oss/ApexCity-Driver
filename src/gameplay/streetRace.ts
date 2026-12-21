import type { Game } from '../game';
import type { TrafficCar } from '../ai/traffic';
import type { RaceEvent } from '../data/races';
import { RACER_NAMES } from '../data/races';
import { BALANCE } from '../data/balance';
import { nearestNode } from '../ai/pathfinding';
import { Rng } from '../core/rng';
import { formatMoney } from '../core/math';
import { escapeHtml } from '../ui/screens';

/**
 * Street challenges: drive alongside a traffic car and flash your lights (H). Sports cars at night
 * are the most likely to accept. The race goes to a random spot about a kilometre away, for a bet.
 */
const SPORTY = ['jdm', 'muscle', 'super', 'hot-hatch', 'grip', 'drift', 'gt', 'hyper'];

export function acceptChance(tags: string[], night: number): number {
  const sporty = tags.some((t) => SPORTY.includes(t));
  if (tags.includes('heavy') || tags.includes('bus') || tags.includes('taxi') || tags.includes('police') || tags.includes('joke')) return 0;
  return (sporty ? 0.45 : 0.12) + night * (sporty ? 0.4 : 0.15);
}

export class StreetRaces {
  private rng = new Rng(Date.now() & 0xffff);
  private cooldown = 0;
  private declined = new Set<number>();
  active: { bet: number; ev: RaceEvent } | null = null;
  count = 0;

  constructor(private game: Game) {}

  /** The traffic car the player is currently driving alongside, if any. */
  candidate(): TrafficCar | null {
    const g = this.game;
    if (g.mode !== 'car' || g.race || !g.traffic || (g.police?.stars ?? 0) > 0) return null;
    const v = g.player.vehicle;
    if (v.kmh < 15) return null;
    const t = v.body.translation();
    const lv = v.body.linvel();
    const sp = Math.hypot(lv.x, lv.z) || 1;
    for (const c of g.traffic.cars) {
      if (c.wrecked || this.declined.has(c.id)) continue;
      const dx = c.pos.x - t.x;
      const dz = c.pos.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d > 9) continue;
      // same direction, roughly side by side
      const same = (Math.sin(c.yaw) * lv.x + Math.cos(c.yaw) * lv.z) / sp;
      if (same < 0.8) continue;
      if (acceptChance(c.def.tags, g.env.night) <= 0) continue;
      return c;
    }
    return null;
  }

  update(dt: number): void {
    this.cooldown -= dt;
  }

  /** H pressed: try to challenge the car alongside. Returns true if a challenge happened. */
  challenge(force: TrafficCar | null = null): boolean {
    const g = this.game;
    const c = force ?? this.candidate();
    if (!c || this.cooldown > 0) return false;
    this.cooldown = 3;
    if (!force && this.rng.next() > acceptChance(c.def.tags, g.env.night)) {
      this.declined.add(c.id);
      g.hud.toast(this.rng.pick(['They ignore you.', 'The driver shakes their head.', '"Not tonight."', 'They speed off.']));
      return true;
    }
    const city = g.city!.data;
    // destination: a road node 900-1400 m away
    let dest = city.nodes[0]!;
    for (let i = 0; i < 40; i++) {
      const n = this.rng.pick(city.nodes);
      const d = Math.hypot(n.x - c.pos.x, n.z - c.pos.z);
      if (d > 900 && d < 1400) {
        dest = n;
        break;
      }
    }
    const start = city.nodes[nearestNode(city, c.pos.x, c.pos.z)]!;
    const level = Math.max(1, Math.min(9, Math.round(2 + this.rng.range(0, 4) + g.env.night * 2)));
    const bet = Math.min(BALANCE.streetBetDefault * (1 + Math.floor(level / 3)), Math.max(0, g.profile.cash));
    const ev: RaceEvent = { id: `street-${++this.count}`, name: 'Street Race', type: 'sprint', via: [[start.x, start.z], [dest.x, dest.z]], opponents: 1, level: [level, level], minRep: 0, payoutMult: 0.5 };
    const color = '#' + c.visual.bodyMat.color.getHexString();
    const def = c.def;
    const name = this.rng.pick(RACER_NAMES);
    g.traffic!.removeCar(c);
    this.active = { bet, ev };
    g.hud.toast(`<b>${escapeHtml(name)}</b> accepts! ${bet > 0 ? `Bet: ${formatMoney(bet)}` : 'For pride.'}`, 4);
    g.beginRace(ev, { opponentCar: { def, color, level, name }, bet });
    return true;
  }

  /** After a street race: maybe someone called the police. */
  finished(won: boolean): void {
    if (!this.active) return;
    this.active = null;
    if (this.rng.next() < BALANCE.heat.streetRaceChance) setTimeout(() => this.game.addHeat(1.2, 'street racing'), 2500);
    void won;
  }
}
