import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, test } from 'vitest';
import { RouteDriver } from '../src/ai/driver';
import { findPath, nearestNode, rightLane, routePoints } from '../src/ai/pathfinding';
import { getCar } from '../src/data/cars';
import { Rng } from '../src/core/rng';
import { applyUpgrades } from '../src/vehicles/upgrades';
import { Vehicle } from '../src/vehicles/vehicle';
import { buildPhysicsOnly } from '../src/world/city';

beforeAll(async () => {
  await RAPIER.init();
});

describe('AI driver in the city', () => {
  test('follows a long route across the city without getting stuck', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = 1 / 60;
    const { data } = buildPhysicsOnly(world);
    world.step();
    const rng = new Rng(3);
    const results: string[] = [];
    for (let trial = 0; trial < 3; trial++) {
      const a = nearestNode(data, rng.range(-900, 900), rng.range(-600, 600));
      const b = nearestNode(data, rng.range(-900, 900), rng.range(-600, 600));
      const path = findPath(data, a, b);
      expect(path.length).toBeGreaterThan(1);
      const pts = routePoints(data, path, (e) => rightLane(e));
      const p0 = pts[0]!;
      const p1 = pts[3]!;
      const spec = applyUpgrades(getCar('kurogane-ronin'));
      const v = new Vehicle(world, spec, new THREE.Vector3(p0.x, p0.y + 0.6, p0.z), Math.atan2(p1.x - p0.x, p1.z - p0.z));
      const d = new RouteDriver(pts);
      let t = 0;
      for (; t < 240 && !d.finished; t += 1 / 60) {
        v.step(1 / 60, d.update(1 / 60, v));
        world.step();
        v.postStep(1 / 60);
        expect(v.hasNaN()).toBe(false);
      }
      const total = pts.length * 4;
      results.push(`route ${total.toFixed(0)}m -> ${d.finished ? 'finished' : 'not finished at idx ' + d.idx + '/' + pts.length} in ${t.toFixed(1)}s`);
      expect(d.finished).toBe(true);
      v.dispose();
    }
    console.log(results.join('\n'));
  }, 120000);
});
