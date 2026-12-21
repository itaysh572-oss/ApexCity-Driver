import { describe, expect, test } from 'vitest';
import { roundaboutArc } from '../src/ai/pathfinding';
import { generateCity } from '../src/world/cityGen';

describe('roundabout', () => {
  test('city has exactly one roundabout, without traffic lights', () => {
    const c = generateCity();
    const r = c.nodes.filter((n) => n.roundabout);
    expect(r.length).toBe(1);
    expect(r[0]!.light).toBe(false);
  });
  test('cars keep right: going straight through passes on the right-hand side of the island', () => {
    const c = { x: 0, y: 0, z: 0 };
    // heading +z (yaw 0); the driver convention puts "right" at -x
    const pts = roundaboutArc({ x: -2, y: 0, z: -12 }, { x: 2, y: 0, z: 12 }, c, 7.8, 0);
    const mid = pts[Math.floor(pts.length / 2)]!;
    expect(mid.x).toBeLessThan(-5);
    // every arc point sits on the ring, clear of the island
    for (const p of pts.slice(1, -1)) expect(Math.hypot(p.x, p.z)).toBeCloseTo(7.8, 1);
  });
  test('a right turn is short and a left turn goes most of the way round', () => {
    const c = { x: 0, y: 0, z: 0 };
    const right = roundaboutArc({ x: -2, y: 0, z: -12 }, { x: -12, y: 0, z: 2 }, c, 7.8, 0);
    const left = roundaboutArc({ x: -2, y: 0, z: -12 }, { x: 12, y: 0, z: -2 }, c, 7.8, 0);
    expect(left.length).toBeGreaterThan(right.length * 2);
  });
});
