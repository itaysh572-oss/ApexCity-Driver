import { describe, expect, it } from 'vitest';
import { Heat, unitsForStars } from '../src/gameplay/heat';
import { BALANCE } from '../src/data/balance';

describe('Heat', () => {
  it('stars come from the continuous level and cap at 5', () => {
    const h = new Heat();
    h.add(0.6, 0, 0);
    expect(h.stars).toBe(0);
    expect(h.mode).toBe('none');
    h.add(0.6, 10, 20);
    expect(h.stars).toBe(1);
    expect(h.mode).toBe('chase');
    expect(h.lastSeen).toEqual({ x: 10, z: 20 });
    h.add(99, 0, 0);
    expect(h.stars).toBe(5);
  });

  it('minor heat fades without stars', () => {
    const h = new Heat();
    h.add(0.5, 0, 0);
    for (let i = 0; i < 30 * 60; i++) h.update(1 / 60, false, 0, 0);
    expect(h.level).toBe(0);
  });

  it('a long chase escalates', () => {
    const h = new Heat();
    h.set(1, 0, 0);
    for (let i = 0; i < 50 * 60; i++) h.update(1 / 60, true, i, 0);
    expect(h.stars).toBe(2);
    expect(h.lastSeen.x).toBeGreaterThan(2000);
  });

  it('evading outside the search circle loses the police, inside is slower', () => {
    const a = new Heat();
    a.set(2, 0, 0);
    let t = 0;
    while (a.stars > 0 && t < 120) {
      a.update(0.1, false, t < Heat.DISPATCH_SECONDS ? 0 : 5000, 0);
      t += 0.1;
    }
    expect(a.stars).toBe(0);
    expect(t).toBeCloseTo(Heat.DISPATCH_SECONDS + 10 + 2 * 5, -1);
    const b = new Heat();
    b.set(2, 0, 0);
    let tb = 0;
    while (b.stars > 0 && tb < 300) {
      b.update(0.1, false, 10, 0);
      tb += 0.1;
    }
    expect(tb - Heat.DISPATCH_SECONDS).toBeGreaterThan((t - Heat.DISPATCH_SECONDS) * 2);
    // being seen again resets the evade timer
    const c = new Heat();
    c.set(3, 0, 0);
    for (let i = 0; i < 200; i++) c.update(0.1, false, 5000, 0);
    expect(c.evadeT).toBeGreaterThan(0);
    c.update(0.1, true, 5000, 0);
    expect(c.evadeT).toBe(0);
    expect(c.mode).toBe('chase');
  });

  it('busted only when stopped next to a cop long enough', () => {
    const h = new Heat();
    expect(h.updateBust(10, true, 0)).toBe(false); // no stars, no bust
    h.set(1, 0, 0);
    let busted = false;
    for (let i = 0; i < (BALANCE.heat.bustSeconds - 0.5) * 60; i++) busted = h.updateBust(1 / 60, true, 1);
    expect(busted).toBe(false);
    for (let i = 0; i < 60; i++) busted = h.updateBust(1 / 60, true, 1) || busted;
    expect(busted).toBe(true);
    const k = new Heat();
    k.set(1, 0, 0);
    for (let i = 0; i < 600; i++) expect(k.updateBust(1 / 60, true, 20)).toBe(false);
  });

  it('more stars mean more units', () => {
    for (let s = 1; s <= 5; s++) expect(unitsForStars(s)).toBeGreaterThan(unitsForStars(s - 1));
  });
});
