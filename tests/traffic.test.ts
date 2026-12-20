import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, test } from 'vitest';
import { TrafficSystem } from '../src/ai/traffic';
import { signalAt, TrafficLights } from '../src/ai/trafficLights';
import { buildPhysicsOnly } from '../src/world/city';

beforeAll(async () => {
  await RAPIER.init();
});

describe('traffic lights', () => {
  test('north-south and east-west are never green at the same time', () => {
    for (let t = 0; t < 200; t += 0.25) {
      const ns = signalAt(t, 3, 'ns');
      const ew = signalAt(t, 3, 'ew');
      expect(ns === 'green' && ew === 'green').toBe(false);
      expect(ns !== 'red' && ew !== 'red').toBe(false);
    }
  });
});

describe('traffic simulation', () => {
  test('runs 3 minutes downtown without deadlocks, NaN or runaway cars', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = 1 / 60;
    const { data } = buildPhysicsOnly(world);
    const scene = new THREE.Scene();
    const lights = new TrafficLights(data);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 500, 0);
    camera.lookAt(0, 1000, 1); // look at the sky so spawning is not blocked by the view check
    camera.updateMatrixWorld();
    const player = new THREE.Vector3(30, 0, 40);
    const tr = new TrafficSystem({
      physics: world,
      scene,
      city: data,
      lights,
      camera,
      playerPos: () => player,
      playerVel: () => new THREE.Vector3(),
      playerHeading: () => 0,
      obstacles: () => [],
      sirensNear: () => false,
      night: () => 0,
    });
    tr.maxCars = 45;
    let maxStuck = 0;
    let moved = 0;
    const startPos = new Map<number, THREE.Vector3>();
    for (let i = 0; i < 60 * 180; i++) {
      tr.update(1 / 60);
      world.step();
      if (i === 60 * 20) for (const c of tr.cars) startPos.set(c.id, c.pos.clone());
      maxStuck = Math.max(maxStuck, tr.stuckCount());
      for (const c of tr.cars) {
        expect(Number.isFinite(c.pos.x) && Number.isFinite(c.pos.z)).toBe(true);
        expect(c.speed).toBeLessThan(40);
      }
    }
    for (const c of tr.cars.filter((c) => c.stoppedTime > 25).slice(0, 8)) {
      const n = data.nodes[c.to]!;
      console.log('stuck', c.id, 'onJ', c.onJunction, 'idx', c.pathIdx, '/', c.path.length, 'light', n.light, 'busy', tr.junctionBusy.get(c.to), 'wait', c.waitTime.toFixed(1), 'pos', c.pos.x.toFixed(0), c.pos.z.toFixed(0), 'speed', c.speed.toFixed(2), 'desired', c.desired.toFixed(1));
    }
    for (const c of tr.cars) {
      const s = startPos.get(c.id);
      if (s && s.distanceTo(c.pos) > 30) moved++;
    }
    console.log('cars', tr.cars.length, 'moved', moved, 'of', startPos.size, 'stats', JSON.stringify(tr.stats), 'maxStuck', maxStuck);
    expect(tr.cars.length).toBeGreaterThan(20);
    expect(maxStuck).toBeLessThan(4);
  }, 180000);
});
