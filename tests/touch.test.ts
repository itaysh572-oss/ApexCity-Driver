import { describe, expect, test } from 'vitest';
import { stickFromDrag } from '../src/ui/touch';

describe('touch stick', () => {
  test('dead zone, full deflection and up is positive', () => {
    expect(stickFromDrag(2, -2, 70)).toEqual({ x: 0, y: -0 });
    expect(stickFromDrag(200, 0, 70).x).toBe(1);
    expect(stickFromDrag(-35, 0, 70).x).toBeLessThan(-0.4);
    expect(stickFromDrag(0, -70, 70).y).toBe(1);
  });
});
