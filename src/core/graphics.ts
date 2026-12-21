import {
  BloomEffect,
  BrightnessContrastEffect,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  NormalPass,
  SSAOEffect,
  RenderPass,
  SMAAEffect,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import * as THREE from 'three';
import { SpeedBlurEffect } from './speedBlur';

/** Rendering quality presets and the post-processing chain. */
export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export interface GraphicsSettings {
  preset: QualityPreset;
  shadows: boolean;
  shadowRes: number;
  bloom: boolean;
  postFx: boolean;
  drawDistance: number;
  trafficDensity: number;
  pedDensity: number;
  resolutionScale: number;
  antialias: boolean;
  ao: boolean; // screen-space ambient occlusion (extra normal pass, so ultra only)
}

export const PRESETS: Record<QualityPreset, GraphicsSettings> = {
  low: { preset: 'low', ao: false, shadows: false, shadowRes: 1024, bloom: false, postFx: false, drawDistance: 500, trafficDensity: 0.5, pedDensity: 0.5, resolutionScale: 0.75, antialias: false },
  medium: { preset: 'medium', ao: false, shadows: true, shadowRes: 1024, bloom: true, postFx: true, drawDistance: 750, trafficDensity: 0.8, pedDensity: 0.8, resolutionScale: 1, antialias: true },
  high: { preset: 'high', ao: false, shadows: true, shadowRes: 2048, bloom: true, postFx: true, drawDistance: 1000, trafficDensity: 1, pedDensity: 1, resolutionScale: 1, antialias: true },
  ultra: { preset: 'ultra', ao: true, shadows: true, shadowRes: 4096, bloom: true, postFx: true, drawDistance: 1400, trafficDensity: 1.25, pedDensity: 1.25, resolutionScale: 1.25, antialias: true },
};

export function autoPreset(renderer: THREE.WebGLRenderer): QualityPreset {
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const name = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  if (/swiftshader|llvmpipe|software/i.test(name)) return 'low';
  if (/intel|mali|adreno|apple m1|iris/i.test(name)) return 'medium';
  if (/rtx|radeon rx|apple m[2-9]|nvidia/i.test(name)) return 'high';
  return 'medium';
}

export class Graphics {
  composer: EffectComposer;
  bloom: BloomEffect;
  vignette: VignetteEffect;
  hue: HueSaturationEffect;
  bc: BrightnessContrastEffect;
  tone: ToneMappingEffect;
  settings: GraphicsSettings;
  private renderPass: RenderPass;
  private effectPass: EffectPass;
  private plainPass: EffectPass;
  private normalPass: NormalPass | null = null;
  private aoPass: EffectPass | null = null;
  speedBlur = new SpeedBlurEffect();
  private blurPass: EffectPass;
  /** Wanted blur strength (0 = off); applied in render(). */
  blurAmount = 0;

  constructor(
    public renderer: THREE.WebGLRenderer,
    public scene: THREE.Scene,
    public camera: THREE.PerspectiveCamera,
    preset: QualityPreset,
  ) {
    this.settings = { ...PRESETS[preset] };
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);
    this.bloom = new BloomEffect({ intensity: 1.1, luminanceThreshold: 0.82, luminanceSmoothing: 0.25, mipmapBlur: true, radius: 0.7 });
    this.vignette = new VignetteEffect({ offset: 0.3, darkness: 0.55 });
    this.hue = new HueSaturationEffect({ saturation: 0.08 });
    this.bc = new BrightnessContrastEffect({ contrast: 0.06 });
    this.tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    const smaa = new SMAAEffect();
    this.effectPass = new EffectPass(camera, this.bloom, smaa, this.hue, this.bc, this.tone, this.vignette);
    this.plainPass = new EffectPass(camera, this.tone);
    this.blurPass = new EffectPass(camera, this.speedBlur);
    this.blurPass.enabled = false;
    this.composer.addPass(this.blurPass);
    this.composer.addPass(this.effectPass);
    this.composer.addPass(this.plainPass);
    renderer.toneMapping = THREE.NoToneMapping;
    this.apply();
  }

  /** Built the first time AO is switched on: a normal pass and an SSAO pass right after the scene. */
  private ensureAo(): void {
    if (this.aoPass) return;
    this.normalPass = new NormalPass(this.scene, this.camera);
    const ssao = new SSAOEffect(this.camera, this.normalPass.texture, {
      samples: 9,
      rings: 4,
      radius: 0.08,
      intensity: 1.6,
      luminanceInfluence: 0.6,
      distanceScaling: true,
      worldDistanceThreshold: 60,
      worldDistanceFalloff: 20,
      worldProximityThreshold: 1.2,
      worldProximityFalloff: 0.6,
      resolutionScale: 0.5,
    } as ConstructorParameters<typeof SSAOEffect>[2]);
    this.aoPass = new EffectPass(this.camera, ssao);
    this.composer.addPass(this.normalPass, 1);
    this.composer.addPass(this.aoPass, 2);
  }

  /** Dynamic resolution: 1 = the preset's own scale; lowered when frames are slow (auto quality only). */
  dynScale = 1;
  dynamic = false;
  private slowT = 0;
  private fastT = 0;
  /** Called every frame with the smoothed frame rate. Returns true when the resolution changed. */
  adapt(dt: number, fps: number): boolean {
    if (!this.dynamic) return false;
    if (fps < 42) {
      this.slowT += dt;
      this.fastT = 0;
    } else if (fps > 57) {
      this.fastT += dt;
      this.slowT = 0;
    } else {
      this.slowT = Math.max(0, this.slowT - dt);
      this.fastT = Math.max(0, this.fastT - dt);
    }
    let next = this.dynScale;
    if (this.slowT > 2 && this.dynScale > 0.6) next = Math.max(0.6, this.dynScale - 0.1);
    else if (this.fastT > 6 && this.dynScale < 1) next = Math.min(1, this.dynScale + 0.05);
    if (next === this.dynScale) return false;
    this.dynScale = next;
    this.slowT = 0;
    this.fastT = 0;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * this.settings.resolutionScale * this.dynScale);
    this.resize();
    return true;
  }

  apply(): void {
    const s = this.settings;
    if (s.ao) this.ensureAo();
    if (this.normalPass) this.normalPass.enabled = s.ao;
    if (this.aoPass) this.aoPass.enabled = s.ao;
    this.effectPass.enabled = s.postFx;
    this.plainPass.enabled = !s.postFx;
    this.bloom.blendMode.opacity.value = s.bloom ? 1 : 0;
    this.renderer.shadowMap.enabled = s.shadows;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * s.resolutionScale * this.dynScale);
    this.resize();
  }

  setPreset(p: QualityPreset): void {
    this.settings = { ...PRESETS[p] };
    this.apply();
  }

  resize(): void {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.composer.setSize(window.innerWidth, window.innerHeight);
  }

  /** Time-of-day colour grading: warm golden hour, cool blue hour, saturated neon nights. */
  grade(night: number, golden: number, exposure: number, rain: number): void {
    this.hue.saturation = 0.08 + night * 0.12 - rain * 0.15 + golden * 0.08;
    this.bc.contrast = 0.06 + night * 0.02;
    this.bc.brightness = -0.01 + golden * 0.01 + night * 0.035; // lift the shadows at night so cars stay readable
    this.renderer.toneMappingExposure = exposure;
    (this.tone as any).exposure = exposure;
    this.bloom.intensity = 0.7 + night * 1.1;
    // photo-mode filters on top of the time-of-day grade
    const f = this.filter;
    this.vignette.darkness = 0.55 - night * 0.2;
    this.hue.hue = 0;
    if (f === 'bw') this.hue.saturation = -1;
    else if (f === 'vivid') {
      this.hue.saturation += 0.35;
      this.bc.contrast += 0.1;
    } else if (f === 'vintage') {
      this.hue.saturation -= 0.45;
      this.hue.hue = 0.12;
      this.bc.brightness += 0.04;
      this.bc.contrast -= 0.05;
      this.vignette.darkness = 0.8;
    } else if (f === 'noir') {
      this.hue.saturation = -1;
      this.bc.contrast += 0.35;
      this.vignette.darkness = 0.95;
    }
  }

  filter: 'none' | 'bw' | 'vivid' | 'vintage' | 'noir' = 'none';

  /**
   * The composer only marks the last pass *added* as the one that draws to the screen, but which
   * pass is last depends on the settings (full effects vs the plain tone-map pass, optional blur).
   * Without this the full-effects chain rendered into an off-screen buffer and the screen stayed black.
   */
  routeToScreen(): void {
    const passes = (this.composer as unknown as { passes: { enabled: boolean; renderToScreen: boolean }[] }).passes;
    let last = -1;
    for (let i = 0; i < passes.length; i++) if (passes[i]!.enabled) last = i;
    for (let i = 0; i < passes.length; i++) {
      const want = i === last;
      if (passes[i]!.renderToScreen !== want) passes[i]!.renderToScreen = want;
    }
  }

  render(dt: number): void {
    const on = this.settings.postFx && this.blurAmount > 0.0005;
    this.blurPass.enabled = on;
    this.speedBlur.strength = on ? this.blurAmount : 0;
    this.routeToScreen();
    this.composer.render(dt);
  }
}
