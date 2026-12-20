import { BALANCE } from '../data/balance';
import { getCar, type CarClass, type CarDef } from '../data/cars';
import { UPGRADES, upgradeCost, type UpgradeKey } from '../vehicles/upgrades';
import { makeCar, repInfo, type OwnedCar, type Profile } from './state';

/** Pure economy rules (no DOM). Every function returns a result instead of throwing. */
export interface TxResult {
  ok: boolean;
  reason?: string;
}

/** REP level needed before the dealership sells a class. */
export const CLASS_REP: Record<CarClass, number> = { D: 1, C: 2, B: 4, A: 7, S: 11, X: 15 };

export function dealerUnlocked(p: Profile, def: CarDef): boolean {
  return repInfo(p).level >= CLASS_REP[def.cls];
}

export function buyCar(p: Profile, def: CarDef, color: string): TxResult & { car?: OwnedCar } {
  if (def.price <= 0 || def.tags.includes('police')) return { ok: false, reason: 'Not for sale' };
  if (!dealerUnlocked(p, def)) return { ok: false, reason: `Requires REP ${CLASS_REP[def.cls]}` };
  if (p.cash < def.price) return { ok: false, reason: 'Not enough cash' };
  if (p.garage.length >= p.garageSlots) return { ok: false, reason: 'Garage full: sell a car or buy a slot' };
  p.cash -= def.price;
  const car = makeCar(def.id, color);
  p.garage.push(car);
  p.currentCar = car.uid;
  return { ok: true, car };
}

export function carValue(c: OwnedCar): number {
  const def = getCar(c.id);
  let invested = 0;
  for (const u of UPGRADES) {
    const lv = c.upgrades[u.key] ?? 0;
    for (let l = 1; l <= lv; l++) invested += upgradeCost(def, u.key, l);
  }
  return Math.round((def.price + invested * 0.5) * (1 - c.damage / 250));
}

export function sellCar(p: Profile, uid: string): TxResult & { cash?: number } {
  if (p.garage.length <= 1) return { ok: false, reason: "You can't sell your last car" };
  const i = p.garage.findIndex((c) => c.uid === uid);
  if (i < 0) return { ok: false, reason: 'Car not found' };
  const c = p.garage[i]!;
  const cash = Math.round(carValue(c) * BALANCE.sellFraction);
  p.cash += cash;
  p.garage.splice(i, 1);
  if (p.currentCar === uid) p.currentCar = p.garage[0]!.uid;
  return { ok: true, cash };
}

export function buyUpgrade(p: Profile, car: OwnedCar, key: UpgradeKey, level: number): TxResult & { cost?: number } {
  const info = UPGRADES.find((u) => u.key === key);
  if (!info || level < 0 || level >= info.levels.length) return { ok: false, reason: 'Invalid upgrade' };
  const current = car.upgrades[key] ?? 0;
  if (current === level) return { ok: false, reason: 'Already installed' };
  // Tires and drift tires are a choice, everything else must be bought in order
  if (key !== 'tires' && level > current + 1) return { ok: false, reason: 'Install the previous stage first' };
  const cost = level === 0 ? 0 : upgradeCost(getCar(car.id), key, level);
  if (p.cash < cost) return { ok: false, reason: 'Not enough cash' };
  p.cash -= cost;
  car.upgrades = { ...car.upgrades, [key]: level };
  return { ok: true, cost };
}

export function repairCost(car: OwnedCar): number {
  return Math.round(car.damage * BALANCE.repairCostPerDamage * Math.max(1, Math.sqrt(getCar(car.id).price / 20000)));
}

export function repair(p: Profile, car: OwnedCar): TxResult & { cost?: number } {
  const cost = repairCost(car);
  if (cost <= 0) return { ok: false, reason: 'Nothing to repair' };
  if (p.cash < cost) return { ok: false, reason: 'Not enough cash' };
  p.cash -= cost;
  car.damage = 0;
  return { ok: true, cost };
}

export function papersFee(car: OwnedCar): number {
  return Math.round(getCar(car.id).price * BALANCE.paperCleanFeeFraction);
}

/** Keep a stolen car: pay to clean the papers, then it joins the garage. */
export function cleanPapers(p: Profile, car: OwnedCar): TxResult & { cost?: number } {
  if (!car.stolen) return { ok: false, reason: 'This car is clean' };
  const cost = papersFee(car);
  if (p.cash < cost) return { ok: false, reason: 'Not enough cash' };
  if (p.garage.length >= p.garageSlots) return { ok: false, reason: 'Garage full' };
  p.cash -= cost;
  car.stolen = false;
  p.garage.push(car);
  p.currentCar = car.uid;
  return { ok: true, cost };
}

export function chopValue(car: OwnedCar): number {
  return Math.round(getCar(car.id).price * BALANCE.chopShopFraction * (1 - car.damage / 200));
}

export function buyGarageSlot(p: Profile): TxResult {
  const cost = BALANCE.garageSlotCost * (p.garageSlots - BALANCE.startGarageSlots + 1);
  if (p.cash < cost) return { ok: false, reason: 'Not enough cash' };
  p.cash -= cost;
  p.garageSlots++;
  return { ok: true };
}

export function garageSlotCost(p: Profile): number {
  return BALANCE.garageSlotCost * (p.garageSlots - BALANCE.startGarageSlots + 1);
}

/** Pay the impound fee to get a car back after being busted. */
export function releaseImpound(p: Profile, uid: string): TxResult {
  const c = p.garage.find((x) => x.uid === uid);
  if (!c || !c.impounded) return { ok: false, reason: 'That car is not impounded' };
  if (p.cash < BALANCE.impoundFee) return { ok: false, reason: 'Not enough cash' };
  p.cash -= BALANCE.impoundFee;
  c.impounded = false;
  return { ok: true };
}
