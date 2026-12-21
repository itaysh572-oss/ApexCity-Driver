import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import * as THREE from 'three';

const frag = /* glsl */ `
uniform float strength;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec2 dir = uv - vec2(0.5);
  float amt = strength * smoothstep(0.12, 0.75, length(dir));
  if (amt < 0.0005) { outputColor = inputColor; return; }
  vec4 acc = inputColor;
  for (int i = 1; i < 8; i++) acc += texture2D(inputBuffer, uv - dir * amt * float(i) / 7.0);
  outputColor = acc / 8.0;
}`;

/**
 * Radial speed blur: streaks toward the screen edges at high speed, the centre stays sharp.
 * strength 0 is a no-op per pixel; the pass is disabled entirely when the strength is zero.
 */
export class SpeedBlurEffect extends Effect {
  constructor() {
    super('SpeedBlurEffect', frag, {
      attributes: EffectAttribute.CONVOLUTION,
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map([['strength', new THREE.Uniform(0)]]),
    });
  }
  get strength(): number {
    return (this.uniforms.get('strength')!.value as number) ?? 0;
  }
  set strength(v: number) {
    this.uniforms.get('strength')!.value = v;
  }
}

/** Blur strength for a speed (km/h) and nitro use: nothing below 110 km/h, gentle above. */
export function speedBlurAmount(kmh: number, boosting: boolean): number {
  const base = Math.min(1, Math.max(0, (Math.abs(kmh) - 110) / 190));
  return (base * 0.03 + (boosting && Math.abs(kmh) > 60 ? 0.012 : 0)) ;
}
