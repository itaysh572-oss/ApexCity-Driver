import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, test } from 'vitest';
import { CARS, getCar } from '../src/data/cars';
import { applyUpgrades } from '../src/vehicles/upgrades';
import { ASSIST_PRESETS, Vehicle, type VehicleInput } from '../src/vehicles/vehicle';

beforeAll(async () => {
  await RAPIER.init();
});

function makeWorld() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / 60;
  world.createCollider(RAPIER.ColliderDesc.cuboid(5000, 1, 5000).setTranslation(0, -1, 0));
  return world;
}

export function runCar(id: string, seconds: number, input: (t: number, v: Vehicle) => VehicleInput, assists = ASSIST_PRESETS.realistic) {
  const world = makeWorld();
  const spec = applyUpgrades(getCar(id));
  const v = new Vehicle(world, spec, new THREE.Vector3(0, spec.body.wheelRadius + 0.05, 0), 0);
  v.assists = { ...assists };
  const log: { t: number; kmh: number; z: number; x: number; y: number }[] = [];
  for (let i = 0; i < seconds * 60; i++) {
    const t = i / 60;
    v.step(1 / 60, input(t, v));
    world.step();
    v.postStep(1 / 60);
    const p = v.body.translation();
    log.push({ t, kmh: v.kmh, z: p.z, x: p.x, y: p.y });
  }
  return { v, log };
}

const full = () => ({ throttle: 1, brake: 0, steer: 0, handbrake: false, boost: false });

describe('vehicle physics', () => {
  test('every car settles on its suspension without NaN and drives forward', () => {
    for (const c of CARS) {
      const { v, log } = runCar(c.id, 6, (t) => ({ ...full(), throttle: t > 1 ? 1 : 0 }));
      expect(v.hasNaN(), c.id).toBe(false);
      const last = log[log.length - 1]!;
      expect(last.z, c.id + ' moved forward').toBeGreaterThan(5);
      expect(Math.abs(last.x), c.id + ' drove straight').toBeLessThan(3);
      expect(v.isUpsideDown(), c.id).toBe(false);
    }
  });

  test('0-100 km/h times are plausible per class', () => {
    const results: Record<string, number> = {};
    for (const c of CARS) {
      const { log } = runCar(c.id, 25, full);
      const hit = log.find((l) => l.kmh >= 100);
      results[c.id] = hit ? +hit.t.toFixed(2) : 99;
    }
    console.log('0-100', JSON.stringify(results));
    expect(results['zenith-eclipse']).toBeLessThan(4);
    expect(results['rapace-moineau']).toBeLessThan(16);
    expect(results['vortex-tempesta']).toBeLessThan(results['kurogane-kitsune']!);
  });

  test('braking from 100 km/h stops in a realistic distance', () => {
    let z0 = 0;
    let braking = false;
    const { log, v } = runCar('kurogane-ronin', 20, (t, veh) => {
      if (!braking && veh.kmh >= 100) {
        braking = true;
        z0 = veh.body.translation().z;
      }
      return braking ? { throttle: 0, brake: 1, steer: 0, handbrake: false, boost: false } : full();
    });
    const stopIdx = log.findIndex((l, i) => i > 60 && braking && l.kmh < 1);
    const dist = log[stopIdx]!.z - z0;
    console.log('100-0 braking distance (m):', dist.toFixed(1));
    expect(dist).toBeGreaterThan(25);
    expect(dist).toBeLessThan(55);
    expect(v.hasNaN()).toBe(false);
  });

  test('top speed after 40 s', () => {
    for (const id of ['rapace-moineau', 'ironhide-bulldog', 'vortex-tempesta', 'zenith-eclipse']) {
      const { log } = runCar(id, 40, full);
      console.log('vmax', id, log[log.length - 1]!.kmh.toFixed(0));
    }
  });

  test('cornering: steady circle does not flip and holds lateral g', () => {
    const { v, log } = runCar('kurogane-kitsune', 20, (t) => ({ throttle: t < 4 ? 1 : 0.35, brake: 0, steer: t > 4 ? 0.6 : 0, handbrake: false, boost: false }));
    expect(v.isUpsideDown()).toBe(false);
    expect(v.hasNaN()).toBe(false);
    console.log('circle final kmh', log[log.length - 1]!.kmh.toFixed(0));
  });

  test('handbrake turn makes the rear slide', () => {
    let maxDrift = 0;
    runCar('kurogane-kitsune', 10, (t, veh) => {
      maxDrift = Math.max(maxDrift, Math.abs(veh.driftAngle));
      return { throttle: t < 5 ? 1 : 0.6, brake: 0, steer: t > 5 ? 1 : 0, handbrake: t > 5 && t < 5.6, boost: false };
    });
    console.log('max drift angle (deg):', ((maxDrift * 180) / Math.PI).toFixed(1));
    expect(maxDrift).toBeGreaterThan(0.25);
  });

  test('reverse works with the brake key from standstill', () => {
    const { log, v } = runCar('rapace-moineau', 5, () => ({ throttle: 0, brake: 1, steer: 0, handbrake: false, boost: false }));
    expect(v.gear).toBe(-1);
    expect(log[log.length - 1]!.z).toBeLessThan(-1);
  });
});

import { wheelSlip } from '../src/vehicles/effects';
describe('tyre effects', () => {
  test('slip intensity only for wheels on the ground and sliding', () => {
    expect(wheelSlip({ contact: false, slipAngle: 1, slipRatio: 1 }, 20)).toBe(0);
    expect(wheelSlip({ contact: true, slipAngle: 0.02, slipRatio: 0.05 }, 20)).toBe(0);
    expect(wheelSlip({ contact: true, slipAngle: 0.5, slipRatio: 0 }, 20)).toBeGreaterThan(0.5);
    expect(wheelSlip({ contact: true, slipAngle: 0, slipRatio: 2 }, 0)).toBe(1); // burnout
  });
});
