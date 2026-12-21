import { describe, expect, test } from 'vitest';
import { GhostRecorder, ghostPose } from '../src/gameplay/ghost';

describe('ghost runs', () => {
  test('records at 10 Hz and interpolates between samples', () => {
    const r = new GhostRecorder();
    for (let i = 0; i <= 100; i++) {
      const t = i / 60;
      r.sample(t, t * 20, 0, 0, 0);
    }
    const run = r.finish(1.6, 'x', '#fff');
    expect(run.f.length / 4).toBeGreaterThanOrEqual(16);
    expect(run.f.length / 4).toBeLessThanOrEqual(18);
    const p = ghostPose(run, 0.55);
    expect(p.x).toBeGreaterThan(10);
    expect(p.x).toBeLessThan(12);
    // clamps past the end
    expect(ghostPose(run, 99).x).toBeCloseTo(run.f[run.f.length - 4]!, 5);
  });
  test('yaw takes the short way round', () => {
    const run = { time: 1, carId: 'x', color: '#fff', hz: 10, f: [0, 0, 0, 3.1, 0, 0, 0, -3.1] };
    const y = ghostPose(run, 0.05).yaw;
    expect(Math.abs(Math.abs(y) - Math.PI)).toBeLessThan(0.1);
  });
});
