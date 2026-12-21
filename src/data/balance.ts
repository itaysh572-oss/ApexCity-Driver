/** Every tunable gameplay number lives here so balance can be tweaked in one place. */
export const BALANCE = {
  startCash: 600,
  startCar: 'rapace-moineau',
  startRep: 0,

  // Reputation: XP needed to go from level L to L+1 = repBase * L^repExp
  repBase: 120,
  repExp: 1.2,
  maxRepLevel: 50,

  // Race payouts (scaled by PI class multiplier and position)
  racePayout: { base: 900, perPiPoint: 2.2, positionMult: [1, 0.55, 0.3, 0.15, 0.05, 0, 0, 0] },
  raceRep: { base: 100, positionMult: [1, 0.6, 0.35, 0.2, 0.1, 0.05, 0, 0] },
  streetBetDefault: 250,

  freeRoam: { driftCashPerPoint: 0.02, nearMissCash: 8, stuntJumpCash: 400, tokenCash: 1000, billboardCash: 750 },

  // Repairs and services
  repairCostPerDamage: 6, // per damage point (0..100)
  paperCleanFeeFraction: 0.2, // keep a stolen car: pay this fraction of its price
  chopShopFraction: 0.12, // sell a stolen car at the chop shop
  sellFraction: 0.6, // sell an owned car
  garageSlotCost: 15000,
  startGarageSlots: 3,
  impoundFee: 1500,
  bustedCashLossFraction: 0.1,
  bribePerStar: 1200,
  sprayShopCost: 500,

  heat: {
    stealParked: 1,
    carjack: 1.4,
    hitPolice: 1.2,
    ramTraffic: 0.25,
    speedingNearCop: 0.6,
    streetRaceChance: 0.25,
    cooldownSeconds: 25, // time out of the search circle to lose all stars
    searchRadiusPerStar: 120,
    bustSeconds: 4,
    bustSpeed: 4, // m/s: boxed in and barely moving (being shoved by a cop still counts)
  },

  boost: { capacity: 100, drainPerSec: 30, driftGainPerSec: 14, nearMissGain: 12, draftGainPerSec: 8, force: 0.45 },

  dayLengthMinutes: 24,
};

export type Balance = typeof BALANCE;

/** REP XP required to complete level `level` (1-based). */
export function repForLevel(level: number): number {
  return Math.round(BALANCE.repBase * Math.pow(level, BALANCE.repExp));
}

/** Convert total rep XP into a level and progress within that level. */
export function repLevelFromXp(xp: number): { level: number; into: number; need: number } {
  let level = 1;
  let remaining = Math.max(0, xp);
  while (level < BALANCE.maxRepLevel && remaining >= repForLevel(level)) {
    remaining -= repForLevel(level);
    level++;
  }
  return { level, into: remaining, need: repForLevel(level) };
}

/** Cash for finishing a race at `position` (0-based) with entry PI. */
export function racePayout(position: number, pi: number, mult = 1): number {
  const pm = BALANCE.racePayout.positionMult[position] ?? 0;
  return Math.round((BALANCE.racePayout.base + pi * BALANCE.racePayout.perPiPoint) * pm * mult);
}

export function raceRep(position: number, mult = 1): number {
  const pm = BALANCE.raceRep.positionMult[position] ?? 0;
  return Math.round(BALANCE.raceRep.base * pm * mult);
}
