import { describe, expect, test } from 'vitest';
import { boardHit, pointInPoly } from '../src/gameplay/billboards';

describe('billboards', () => {
  test('point in polygon', () => {
    const sq = [
      { x: 0, z: 0 },
      { x: 10, z: 0 },
      { x: 10, z: 10 },
      { x: 0, z: 10 },
    ];
    expect(pointInPoly(5, 5, sq)).toBe(true);
    expect(pointInPoly(15, 5, sq)).toBe(false);
  });
  test('hits only when crossing the board inside its width', () => {
    const b = { x: 0, z: 0, yaw: 0 }; // board faces +z, spans x
    expect(boardHit(b, 2, 0.5, 1).hit).toBe(true);
    expect(boardHit(b, 2, 5, 1).hit).toBe(false);
    expect(boardHit(b, 8, 0, 1).hit).toBe(false);
  });
});
