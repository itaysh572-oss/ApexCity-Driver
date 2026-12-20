import type { CarClass, CarDef } from '../data/cars';

/** Upgrade categories and their levels. Level 0 = stock. Every level changes real physics parameters. */
export type UpgradeKey =
  | 'engine'
  | 'turbo'
  | 'exhaust'
  | 'transmission'
  | 'tires'
  | 'brakes'
  | 'suspension'
  | 'weight'
  | 'nitro'
  | 'differential';

export interface UpgradeInfo {
  key: UpgradeKey;
  name: string;
  levels: string[]; // level names, index 1.. (index 0 = Stock)
  /** price of each level as a fraction of a reference value (scaled by car price, with a floor) */
  costs: number[];
}

export const UPGRADES: UpgradeInfo[] = [
  { key: 'engine', name: 'Engine', levels: ['Stock', 'Stage 1', 'Stage 2', 'Stage 3'], costs: [0, 900, 3200, 9000] },
  { key: 'turbo', name: 'Forced Induction', levels: ['None', 'Turbo', 'Twin Turbo'], costs: [0, 2500, 7500] },
  { key: 'exhaust', name: 'Exhaust', levels: ['Stock', 'Sport', 'Race'], costs: [0, 500, 1600] },
  { key: 'transmission', name: 'Transmission', levels: ['Stock', 'Sport', 'Race'], costs: [0, 800, 2600] },
  { key: 'tires', name: 'Tires', levels: ['Street', 'Sport', 'Semi-slick', 'Drift'], costs: [0, 700, 2400, 1200] },
  { key: 'brakes', name: 'Brakes', levels: ['Stock', 'Sport', 'Race'], costs: [0, 600, 2000] },
  { key: 'suspension', name: 'Suspension', levels: ['Stock', 'Sport', 'Race'], costs: [0, 900, 2800] },
  { key: 'weight', name: 'Weight Reduction', levels: ['Stock', 'Stage 1', 'Stage 2'], costs: [0, 1200, 4200] },
  { key: 'nitro', name: 'Nitro Capacity', levels: ['Stock', 'Large', 'Huge'], costs: [0, 1000, 3000] },
  { key: 'differential', name: 'Differential', levels: ['Open', 'LSD', 'Race LSD'], costs: [0, 700, 2000] },
];

export type Upgrades = Partial<Record<UpgradeKey, number>>;

/** Free-form tuning sliders (all 0..1, 0.5 = neutral). */
export interface Tuning {
  rideHeight: number;
  brakeBias: number; // 0 = rear, 1 = front
  gripBalance: number; // 0 = drift (loose rear), 1 = grip
  finalDrive: number; // 0 = acceleration, 1 = top speed
}

export const DEFAULT_TUNING: Tuning = { rideHeight: 0.5, brakeBias: 0.6, gripBalance: 0.5, finalDrive: 0.5 };

/** Physics spec actually used by the vehicle simulation (CarDef after upgrades and tuning). */
export interface CarSpec extends CarDef {
  boostCapacityMult: number;
  lsd: number; // 0 open, 1 locked
  brakeBias: number;
  rideHeightOffset: number;
  driftTires: boolean;
  turbo: number; // forced induction level (for the sound)
  exhaustLevel: number;
}

export function upgradeCost(car: CarDef, key: UpgradeKey, level: number): number {
  const info = UPGRADES.find((u) => u.key === key)!;
  const base = info.costs[level] ?? 0;
  // Pricier cars cost more to upgrade, but never less than the base price.
  const scale = Math.max(1, Math.sqrt(car.price / 20000));
  return Math.round((base * scale) / 50) * 50;
}

export function applyUpgrades(def: CarDef, up: Upgrades = {}, tune: Tuning = DEFAULT_TUNING): CarSpec {
  const lv = (k: UpgradeKey) => up[k] ?? 0;
  const s: CarSpec = {
    ...def,
    gears: [...def.gears],
    boostCapacityMult: 1,
    lsd: 0.2,
    brakeBias: 0.6,
    rideHeightOffset: 0,
    driftTires: false,
    turbo: lv('turbo'),
    exhaustLevel: lv('exhaust'),
  };
  const torqueMult = 1 + [0, 0.1, 0.2, 0.32][lv('engine')]! + [0, 0.18, 0.32][lv('turbo')]! + [0, 0.04, 0.08][lv('exhaust')]!;
  s.peakTorque = def.peakTorque * torqueMult;
  if (lv('engine') > 0 && def.sound !== 'ev') s.redline = def.redline + lv('engine') * 250;
  if (lv('turbo') > 0 && def.torquePeakRpm > 0) s.torquePeakRpm = def.torquePeakRpm + 300 * lv('turbo');
  // Transmission: closer ratios (quicker shifts handled in sim via shiftTime)
  const tr = lv('transmission');
  if (tr > 0 && s.gears.length > 1) {
    const top = s.gears[s.gears.length - 1]!;
    s.gears = s.gears.map((g) => top + (g - top) * (1 - 0.06 * tr));
  }
  const tires = lv('tires');
  const gripAdd = [0, 0.06, 0.13, -0.02][tires]!;
  s.gripFront = def.gripFront + gripAdd;
  s.gripRear = def.gripRear + gripAdd - (tires === 3 ? 0.08 : 0);
  s.driftTires = tires === 3;
  s.brakeForce = def.brakeForce * (1 + [0, 0.15, 0.32][lv('brakes')]!);
  const su = lv('suspension');
  s.suspStiffness = def.suspStiffness * (1 + 0.18 * su);
  s.suspDamping = def.suspDamping * (1 + 0.15 * su);
  s.comHeight = def.comHeight * (1 - 0.06 * su);
  s.mass = def.mass * (1 - [0, 0.06, 0.12][lv('weight')]!);
  s.boostCapacityMult = 1 + [0, 0.4, 0.9][lv('nitro')]!;
  s.lsd = [0.2, 0.55, 0.85][lv('differential')]!;
  // Tuning sliders
  s.rideHeightOffset = (tune.rideHeight - 0.5) * 0.08;
  s.comHeight += s.rideHeightOffset * 0.8;
  s.brakeBias = 0.45 + tune.brakeBias * 0.3;
  const gb = tune.gripBalance - 0.5;
  s.gripRear += gb * 0.12;
  s.gripFront -= gb * 0.04;
  s.finalDrive = def.finalDrive * (1 + (0.5 - tune.finalDrive) * 0.2);
  return s;
}

/** Peak engine power in kW, from the simple torque curve used in the sim. */
export function peakPowerKw(spec: Pick<CarDef, 'peakTorque' | 'torquePeakRpm' | 'redline' | 'sound'>): number {
  let best = 0;
  for (let rpm = 1000; rpm <= spec.redline; rpm += 100) {
    const t = torqueAt(spec, rpm);
    best = Math.max(best, (t * rpm * 2 * Math.PI) / 60 / 1000);
  }
  return best;
}

/** Torque curve: rises to peak at torquePeakRpm, then falls ~30% by redline. EVs: flat then falls. */
export function torqueAt(spec: Pick<CarDef, 'peakTorque' | 'torquePeakRpm' | 'redline' | 'sound'>, rpm: number): number {
  const r = Math.max(0, rpm);
  if (spec.sound === 'ev' || spec.torquePeakRpm <= 0) {
    // Constant torque up to the "base speed" (35% of max motor rpm), then constant power.
    const base = spec.redline * 0.35;
    return r <= base ? spec.peakTorque : (spec.peakTorque * base) / r;
  }
  const p = spec.torquePeakRpm;
  if (r <= p) {
    const t = r / p;
    return spec.peakTorque * (0.55 + 0.45 * (1 - (1 - t) * (1 - t)));
  }
  const t = (r - p) / Math.max(1, spec.redline - p);
  return spec.peakTorque * (1 - 0.3 * t * t);
}

/** Estimated top speed (m/s) where drag + rolling resistance equals wheel power, capped by gearing. */
export function estimateTopSpeed(spec: CarDef): number {
  const pw = peakPowerKw(spec) * 1000 * 0.85;
  let v = 10;
  for (let i = 0; i < 60; i++) {
    const resist = spec.drag * v * v + spec.mass * 9.81 * 0.015;
    v = Math.max(5, v + (pw / v - resist) / 400);
  }
  // Gearing cap: redline in top gear
  const top = spec.gears[spec.gears.length - 1]! * spec.finalDrive;
  const r = spec.body.wheelRadius;
  const gearCap = ((spec.redline / top) * 2 * Math.PI * r) / 60;
  return Math.min(v, gearCap);
}

const CLASS_BOUNDS: [CarClass, number][] = [
  ['D', 0],
  ['C', 300],
  ['B', 450],
  ['A', 600],
  ['S', 750],
  ['X', 900],
];

/**
 * Performance Index 100..999 from power-to-weight, grip, braking and top speed.
 * Monotonic in each input so upgrades always raise PI.
 */
export function computePI(spec: CarDef): number {
  const pw = peakPowerKw(spec) / (spec.mass / 1000); // kW per tonne
  const grip = (spec.gripFront + spec.gripRear) / 2 + spec.downforce * 0.08;
  const brake = spec.brakeForce / spec.mass; // m/s^2-ish
  const vmax = estimateTopSpeed(spec) * 3.6;
  const score = 100 + pw * 0.9 + (grip - 0.9) * 450 + brake * 4 + Math.max(0, vmax - 150) * 0.6;
  return Math.max(100, Math.min(999, Math.round(score)));
}

export function piClass(pi: number): CarClass {
  let c: CarClass = 'D';
  for (const [k, min] of CLASS_BOUNDS) if (pi >= min) c = k;
  return c;
}

export interface StatBars {
  speed: number;
  accel: number;
  handling: number;
  braking: number;
}

/** 0..10 stat bars for UI. */
export function statBars(spec: CarDef): StatBars {
  const vmax = estimateTopSpeed(spec) * 3.6;
  const pw = peakPowerKw(spec) / (spec.mass / 1000);
  const grip = (spec.gripFront + spec.gripRear) / 2 + spec.downforce * 0.08;
  const clamp10 = (v: number) => Math.max(0, Math.min(10, v));
  return {
    speed: clamp10((vmax - 100) / 25),
    accel: clamp10(pw / 60),
    handling: clamp10((grip - 0.8) * 16),
    braking: clamp10((spec.brakeForce / spec.mass - 4) * 0.9),
  };
}
