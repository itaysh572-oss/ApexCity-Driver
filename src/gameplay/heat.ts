import { BALANCE } from '../data/balance';

/**
 * Wanted level ("heat"). Pure logic, no three.js: the police system feeds it whether a unit can
 * see the player and how close the nearest cop is, and it answers with stars, search circle,
 * evade progress and busted.
 *
 * - `level` is continuous; stars = floor(level), max 5.
 * - While seen, the chase escalates slowly (+1 star per ~45 s, never above 5).
 * - A fresh wanted level gives dispatch the player's position for a few seconds.
 * - Out of sight, the police search around the last seen point. Leave the circle and stay hidden
 *   for `evadeNeeded` seconds and you lose them. Hiding inside the circle works too, but slower.
 * - Stopped (or nearly) with a cop alongside for `bustSeconds` = busted.
 */
export type HeatMode = 'none' | 'chase' | 'search';

export class Heat {
  level = 0;
  mode: HeatMode = 'none';
  lastSeen = { x: 0, z: 0 };
  evadeT = 0;
  bustT = 0;
  chaseT = 0;
  /** seconds left in which dispatch still knows where the player is (fresh wanted level) */
  dispatchT = 0;
  static DISPATCH_SECONDS = 12;

  get stars(): number {
    return Math.max(0, Math.min(5, Math.floor(this.level)));
  }

  get searchRadius(): number {
    return BALANCE.heat.searchRadiusPerStar * (0.6 + this.stars * 0.4);
  }

  get evadeNeeded(): number {
    return 10 + this.stars * 5;
  }

  add(amount: number, x: number, z: number): void {
    const before = this.stars;
    this.level = Math.min(5.99, this.level + amount);
    if (this.stars >= 1) {
      this.lastSeen = { x, z };
      this.evadeT = 0;
      if (before === 0 || this.mode === 'none') {
        this.mode = 'chase';
        this.dispatchT = Heat.DISPATCH_SECONDS;
      }
    }
  }

  /** Set the wanted level directly (debug). */
  set(stars: number, x: number, z: number): void {
    this.level = stars > 0 ? stars + 0.01 : 0;
    this.mode = stars > 0 ? 'chase' : 'none';
    this.lastSeen = { x, z };
    this.evadeT = 0;
    this.dispatchT = stars > 0 ? Heat.DISPATCH_SECONDS : 0;
  }

  clear(): void {
    this.level = 0;
    this.mode = 'none';
    this.evadeT = 0;
    this.bustT = 0;
    this.chaseT = 0;
    this.dispatchT = 0;
  }

  /** Advance. Returns 'evaded' on the frame the player loses the police. */
  update(dt: number, seen: boolean, px: number, pz: number): 'evaded' | null {
    if (this.stars === 0) {
      // fractional heat (minor offences) fades away
      this.level = Math.max(0, this.level - dt * 0.02);
      this.mode = 'none';
      this.evadeT = 0;
      return null;
    }
    this.dispatchT = Math.max(0, this.dispatchT - dt);
    if (seen || this.dispatchT > 0) {
      this.mode = 'chase';
      this.lastSeen = { x: px, z: pz };
      this.evadeT = 0;
      this.chaseT += dt;
      this.level = Math.min(5.99, this.level + dt / 45);
      return null;
    }
    this.mode = 'search';
    const inside = Math.hypot(px - this.lastSeen.x, pz - this.lastSeen.z) < this.searchRadius;
    this.evadeT += inside ? dt * 0.35 : dt;
    if (this.evadeT >= this.evadeNeeded) {
      this.clear();
      return 'evaded';
    }
    return null;
  }

  /** Busted check: a cop within reach while the player is (almost) stopped. */
  updateBust(dt: number, copNear: boolean, speed: number): boolean {
    if (this.stars > 0 && copNear && Math.abs(speed) < BALANCE.heat.bustSpeed) this.bustT += dt;
    else this.bustT = Math.max(0, this.bustT - dt * 2);
    return this.bustT >= BALANCE.heat.bustSeconds;
  }

  get bustProgress(): number {
    return Math.min(1, this.bustT / BALANCE.heat.bustSeconds);
  }
}

/** Number of chasing units for a wanted level. */
export function unitsForStars(stars: number): number {
  return [0, 2, 3, 4, 5, 6][Math.max(0, Math.min(5, stars))]!;
}
