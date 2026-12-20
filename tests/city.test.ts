import { describe, expect, test } from 'vitest';
import { activeEdges, generateCity, insetQuad } from '../src/world/cityGen';

describe('city generator', () => {
  const a = generateCity();
  test('is deterministic for the fixed seed', () => {
    const b = generateCity();
    expect(b.nodes.length).toBe(a.nodes.length);
    expect(b.edges.map((e) => e.removed ? 1 : 0).join('')).toBe(a.edges.map((e) => e.removed ? 1 : 0).join(''));
    expect(b.nodes[42]!.x).toBe(a.nodes[42]!.x);
  });
  test('has a sensible size and all districts', () => {
    const edges = activeEdges(a);
    console.log('nodes', a.nodes.length, 'edges', edges.length, 'blocks', a.blocks.length, 'lights', a.nodes.filter((n) => n.light).length);
    expect(edges.length).toBeGreaterThan(300);
    const ds = new Set(a.blocks.map((b) => b.district));
    for (const d of ['downtown', 'harbor', 'oldtown', 'beach', 'industrial']) expect(ds.has(d as never)).toBe(true);
    const total = edges.reduce((s, e) => s + e.length, 0);
    console.log('road km', (total / 1000).toFixed(1));
  });
  test('graph is connected', () => {
    const seen = new Set<number>();
    const stack = [a.edges[0]!.a];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const eid of a.nodes[id]!.edges) {
        const e = a.edges[eid]!;
        if (e.removed) continue;
        stack.push(e.a === id ? e.b : e.a);
      }
    }
    const used = a.nodes.filter((n) => n.edges.some((id) => !a.edges[id]!.removed)).length;
    expect(seen.size).toBe(used);
  });
  test('POIs exist', () => {
    for (const id of ['safehouse_oldtown', 'dealer', 'tuning', 'spire', 'meet_view']) expect(a.pois.find((p) => p.id === id), id).toBeTruthy();
  });
  test('insetQuad shrinks a square', () => {
    const q = insetQuad([{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 100 }], [10, 10, 10, 10])!;
    const xs = q.map((p) => p.x).sort((x, y) => x - y);
    expect(xs[0]).toBeCloseTo(10);
    expect(xs[3]).toBeCloseTo(90);
  });
});
