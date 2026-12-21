import { describe, expect, it } from 'vitest';
import { speedBlurAmount } from '../src/core/speedBlur';

describe('speed blur', () => {
  it('is off at town speeds and grows gently with speed', () => {
    expect(speedBlurAmount(80, false)).toBe(0);
    expect(speedBlurAmount(200, false)).toBeGreaterThan(0);
    expect(speedBlurAmount(300, false)).toBeGreaterThan(speedBlurAmount(200, false));
    expect(speedBlurAmount(400, false)).toBeLessThanOrEqual(0.03);
  });
  it('nitro adds a touch, reversing counts by magnitude', () => {
    expect(speedBlurAmount(150, true)).toBeGreaterThan(speedBlurAmount(150, false));
    expect(speedBlurAmount(-200, false)).toBe(speedBlurAmount(200, false));
  });
});
