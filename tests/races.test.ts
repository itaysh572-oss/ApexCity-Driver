import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, test } from 'vitest';
import { RouteDriver } from '../src/ai/driver';
import { Rng } from '../src/core/rng';
import { getCar } from '../src/data/cars';
import { RACES } from '../src/data/races';
import { RIVALS } from '../src/data/rivals';
import { advanceCheckpoint, buildRoute, rankRacers, skillForLevel } from '../src/gameplay/races';
import { applyUpgrades } from '../src/vehicles/upgrades';
import { Vehicle } from '../src/vehicles/vehicle';
import { buildPhysicsOnly } from '../src/world/city';
import { generateCity } from '../src/world/cityGen';

beforeAll(async () => {
  await RAPIER.init();
});

describe('race logic', () => {
  test('ranking: finished racers by time, then by progress', () => {
    const r = rankRacers([
      { n: 'a', finishTime: null, progress: 500 },
      { n: 'b', finishTime: 61, progress: 900 },
      { n: 'c', finishTime: 58, progress: 900 },
      { n: 'd', finishTime: null, progress: 800 },
    ]);
    expect(r.map((x) => x.n).join('')).toBe('cbda');
  });
  test('checkpoints must be passed in order', () => {
    const cps = [10, 20, 30];
    expect(advanceCheckpoint(0, 5, cps)).toBe(0);
    expect(advanceCheckpoint(0, 12, cps)).toBe(1);
    expect(advanceCheckpoint(1, 31, cps)).toBe(3);
  });
  test('every race event builds a valid route', () => {
    const city = generateCity();
    for (const ev of [...RACES, ...RIVALS.map((x) => x.race)]) {
      const r = buildRoute(city, ev);
      expect(r.points.length, ev.id).toBeGreaterThan(20);
      expect(r.checkpoints.length, ev.id).toBeGreaterThan(0);
      expect(r.lapLength, ev.id).toBeGreaterThan(300);
    }
  });
});

describe('AI race', () => {
  test('a 4-bot race finishes with nobody stuck', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = 1 / 60;
    const { data } = buildPhysicsOnly(world);
    world.step();
    const ev = RACES.find((r) => r.id === 'oldtown-sprint')!;
    const { points } = buildRoute(data, ev);
    const rng = new Rng(1);
    const cars = ['kurogane-kitsune', 'rapace-furet', 'bellamy-ashford', 'ironhide-bulldog'];
    const yaw = Math.atan2(points[1]!.x - points[0]!.x, points[1]!.z - points[0]!.z);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const racers = cars.map((id, k) => {
      const back = Math.floor(k / 2) * 9 + 4;
      const lat = (k % 2 ? -1 : 1) * 2;
      const pos = new THREE.Vector3(points[0]!.x - fx * back - fz * lat, points[0]!.y + 0.7, points[0]!.z - fz * back + fx * lat);
      const v = new Vehicle(world, applyUpgrades(getCar(id)), pos, yaw);
      v.assists = { abs: true, tc: true, stability: true, steerAssist: 0.3, autoGear: true };
      const d = new RouteDriver(points, skillForLevel(3 + k, rng));
      d.onHardStuck = (pt, nx) => v.reset(new THREE.Vector3(pt.x, pt.y + 0.8, pt.z), Math.atan2(nx.x - pt.x, nx.z - pt.z));
      return { v, d, finish: -1 };
    });
    let t = 0;
    for (; t < 200 && racers.some((r) => r.finish < 0); t += 1 / 60) {
      for (const r of racers) {
        r.v.step(1 / 60, r.d.update(1 / 60, r.v));
        if (r.finish < 0 && r.d.finished) r.finish = t;
      }
      world.step();
      for (const r of racers) r.v.postStep(1 / 60);
    }
    for (const r of racers) { const p = r.v.body.translation(); console.log('racer', p.x.toFixed(0), p.y.toFixed(1), p.z.toFixed(0), 'idx', r.d.idx, '/', points.length, 'kmh', r.v.kmh.toFixed(0), 'upside', r.v.isUpsideDown(), 'wheels', r.v.wheelsOnGround); }
    console.log('finish times', racers.map((r) => r.finish.toFixed(1)).join(', '));
    for (const r of racers) {
      expect(r.finish).toBeGreaterThan(0);
      expect(r.v.hasNaN()).toBe(false);
    }
  }, 120000);
});

import { acceptChance } from '../src/gameplay/streetRace';
describe('street challenges', () => {
  test('sports cars at night accept more often; buses and police never', () => {
    expect(acceptChance(['jdm'], 1)).toBeGreaterThan(acceptChance(['jdm'], 0));
    expect(acceptChance(['jdm'], 0)).toBeGreaterThan(acceptChance(['traffic'], 0));
    expect(acceptChance(['bus', 'heavy'], 1)).toBe(0);
    expect(acceptChance(['police'], 1)).toBe(0);
    expect(acceptChance(['super'], 1)).toBeLessThanOrEqual(1);
  });
});
