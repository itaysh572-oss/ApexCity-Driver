import { describe, expect, test } from 'vitest';
import { BALANCE, racePayout, repLevelFromXp } from '../src/data/balance';
import { CARS, getCar } from '../src/data/cars';
import { buyCar, buyUpgrade, carValue, cleanPapers, repair, sellCar } from '../src/gameplay/economy';
import { deserialize, makeCar, migrate, newProfile, SAVE_VERSION, serialize } from '../src/gameplay/state';
import { applyUpgrades, computePI, statBars, upgradeCost } from '../src/vehicles/upgrades';

describe('economy', () => {
  test('new profile can afford the first upgrade after about two races', () => {
    const p = newProfile();
    const car = p.garage[0]!;
    const pi = computePI(applyUpgrades(getCar(car.id)));
    const twoRaces = racePayout(0, pi) + racePayout(1, pi);
    const firstUpgrade = upgradeCost(getCar(car.id), 'engine', 1);
    expect(p.cash + twoRaces).toBeGreaterThanOrEqual(firstUpgrade);
    expect(p.cash).toBeLessThan(firstUpgrade);
  });
  test('buying a car checks cash, rep tier and garage space', () => {
    const p = newProfile();
    const cheap = getCar('kurogane-kitsune');
    expect(buyCar(p, cheap, '#fff').ok).toBe(false); // no cash
    p.cash = 1e7;
    const hyper = getCar('zenith-eclipse');
    expect(buyCar(p, hyper, '#000').reason).toContain('REP');
    p.repXp = 1e7;
    expect(buyCar(p, cheap, '#fff').ok).toBe(true);
    expect(p.currentCar).toBe(p.garage[1]!.uid);
    expect(buyCar(p, hyper, '#000').ok).toBe(true);
    expect(buyCar(p, cheap, '#fff').reason).toContain('Garage full');
  });
  test('upgrades must be bought in order and raise PI', () => {
    const p = newProfile();
    p.cash = 1e6;
    const car = p.garage[0]!;
    const pi0 = computePI(applyUpgrades(getCar(car.id), car.upgrades));
    expect(buyUpgrade(p, car, 'engine', 2).ok).toBe(false);
    expect(buyUpgrade(p, car, 'engine', 1).ok).toBe(true);
    expect(buyUpgrade(p, car, 'engine', 2).ok).toBe(true);
    expect(buyUpgrade(p, car, 'tires', 2).ok).toBe(true);
    const pi1 = computePI(applyUpgrades(getCar(car.id), car.upgrades));
    expect(pi1).toBeGreaterThan(pi0);
  });
  test('every upgrade category increases PI or changes handling', () => {
    for (const c of CARS.slice(0, 6)) {
      const base = computePI(applyUpgrades(c));
      const maxed = computePI(applyUpgrades(c, { engine: 3, turbo: 2, exhaust: 2, transmission: 2, tires: 2, brakes: 2, suspension: 2, weight: 2 }));
      expect(maxed, c.id).toBeGreaterThan(base);
      const sb = statBars(applyUpgrades(c));
      expect(sb.speed).toBeGreaterThanOrEqual(0);
    }
  });
  test('selling, repairing, cleaning papers', () => {
    const p = newProfile();
    p.cash = 0;
    expect(sellCar(p, p.garage[0]!.uid).ok).toBe(false); // last car
    p.cash = 1e6;
    const r = repair(p, p.garage[0]!);
    expect(r.ok).toBe(true);
    expect(p.garage[0]!.damage).toBe(0);
    const stolen = makeCar('ironhide-bulldog', '#f00', true);
    expect(cleanPapers(p, stolen).ok).toBe(true);
    expect(p.garage.length).toBe(2);
    const v = carValue(stolen);
    const before = p.cash;
    expect(sellCar(p, stolen.uid).ok).toBe(true);
    expect(p.cash - before).toBe(Math.round(v * BALANCE.sellFraction));
  });
  test('rep levels are monotonic', () => {
    let last = 0;
    for (let xp = 0; xp < 100000; xp += 777) {
      const l = repLevelFromXp(xp).level;
      expect(l).toBeGreaterThanOrEqual(last);
      last = l;
    }
  });
});

describe('save / load', () => {
  test('round-trips', () => {
    const p = newProfile();
    p.cash = 12345;
    p.repXp = 999;
    const q = deserialize(serialize(p));
    expect(q.cash).toBe(12345);
    expect(q.garage[0]!.id).toBe(p.garage[0]!.id);
    expect(q.version).toBe(SAVE_VERSION);
  });
  test('migrates a v1 save', () => {
    const v1 = { version: 1, money: 777, garage: [{ uid: 'x', id: 'rapace-moineau', color: '#fff' }], currentCar: 'x' };
    const q = migrate(v1);
    expect(q.cash).toBe(777);
    expect(q.garage[0]!.tuning.brakeBias).toBeDefined();
    expect(q.settings.assistPreset).toBe('realistic');
    expect(q.stats.jobsDone).toBe(0); // stats added later default in
    expect(q.settings.speedBlur).toBe(true);
  });
  test('rejects saves from the future and garbage', () => {
    expect(() => migrate({ version: 999 })).toThrow();
    expect(() => deserialize('not json')).toThrow();
  });
});

import { releaseImpound } from '../src/gameplay/economy';
describe('impound', () => {
  test('releasing an impounded car costs the fee', () => {
    const p = newProfile();
    const c = p.garage[0]!;
    expect(releaseImpound(p, c.uid).ok).toBe(false);
    c.impounded = true;
    p.cash = 100;
    expect(releaseImpound(p, c.uid).ok).toBe(false);
    p.cash = 5000;
    expect(releaseImpound(p, c.uid).ok).toBe(true);
    expect(c.impounded).toBe(false);
    expect(p.cash).toBe(5000 - BALANCE.impoundFee);
  });
});

import { rateBuild } from '../src/gameplay/freeRoam';
describe('car meet rating', () => {
  test('a tuned, customised, clean car scores higher than a stock wreck', () => {
    const stock = rateBuild({ upgrades: {}, finish: 'metallic', underglow: null, rimDark: false, plate: 'APX 123', damage: 60 }, 260);
    const built = rateBuild({ upgrades: { engine: 3, turbo: 2, tires: 2, suspension: 2 }, finish: 'pearl', underglow: '#ff00ff', rimDark: true, plate: 'APEX1', damage: 0, spoiler: 'wing' }, 620);
    expect(built.score).toBeGreaterThan(stock.score + 40);
    expect(built.score).toBeLessThanOrEqual(100);
    expect(stock.score).toBeGreaterThanOrEqual(0);
    expect(stock.notes.join(' ')).toContain('wash');
  });
});
