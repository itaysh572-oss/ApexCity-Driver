import { describe, expect, it } from 'vitest';
import { pursuitAim } from '../src/ai/police';

describe('pursuitAim', () => {
  const player = { x: 0, z: 0 };
  const fwd = { x: 0, z: 1 };
  const vel = { x: 0, z: 25 };

  it('chases where the player is heading at low heat', () => {
    const a = pursuitAim({ x: 2, z: -3 }, player, vel, fwd, 2, false);
    expect(a.kind).toBe('chase');
    expect(a.z).toBeGreaterThan(0);
  });

  it('goes for a PIT from 3 stars when beside the rear quarter', () => {
    // unit on the player's right (+lat means right: right vector = (-fwd.z, fwd.x) = (-1, 0))
    const a = pursuitAim({ x: -2.5, z: -2 }, player, vel, fwd, 3, false);
    expect(a.kind).toBe('pit');
    // aims across the player's line, behind the centre
    expect(a.x).toBeGreaterThan(0);
    expect(a.z - vel.z * 0.25).toBeLessThan(0);
  });

  it('does not PIT a slow or far-off player', () => {
    expect(pursuitAim({ x: -2.5, z: -2 }, player, { x: 0, z: 5 }, fwd, 4, false).kind).toBe('chase');
    expect(pursuitAim({ x: -2.5, z: -20 }, player, vel, fwd, 4, false).kind).toBe('chase');
  });

  it('every second unit cuts the player off from 4 stars', () => {
    const a = pursuitAim({ x: 0, z: -15 }, player, vel, fwd, 4, true);
    expect(a.kind).toBe('block');
    expect(a.z).toBeGreaterThan(40);
  });
});
