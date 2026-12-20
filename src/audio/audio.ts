import type { EngineSound } from '../data/cars';
import { clamp } from '../core/math';
import { Radio } from './radio';

/**
 * All game audio, synthesised with Web Audio (no sample files):
 * engine per sound profile, turbo, exhaust crackle, tyres, wind, sirens, impacts, horn, UI blips,
 * and the procedural radio. The context is created on the first user gesture (browser rule).
 */
interface EngineProfile {
  cyl: number;
  wave: OscillatorType;
  sub: number; // gain of the half-frequency layer (V8 burble)
  buzz: number; // gain of the double-frequency layer
  rumble: number; // amplitude modulation depth at half firing frequency (uneven firing)
  lp: number; // base low-pass cutoff (Hz)
  noise: number; // intake/exhaust noise amount
  gain: number;
}

const PROFILES: Record<EngineSound, EngineProfile> = {
  v8: { cyl: 8, wave: 'sawtooth', sub: 0.6, buzz: 0.1, rumble: 0.55, lp: 500, noise: 0.25, gain: 0.55 },
  v6: { cyl: 6, wave: 'sawtooth', sub: 0.35, buzz: 0.15, rumble: 0.3, lp: 650, noise: 0.2, gain: 0.5 },
  i4: { cyl: 4, wave: 'sawtooth', sub: 0.15, buzz: 0.3, rumble: 0.15, lp: 900, noise: 0.25, gain: 0.45 },
  v12: { cyl: 12, wave: 'sawtooth', sub: 0.2, buzz: 0.35, rumble: 0.05, lp: 1100, noise: 0.15, gain: 0.45 },
  flat6: { cyl: 6, wave: 'square', sub: 0.3, buzz: 0.25, rumble: 0.25, lp: 800, noise: 0.2, gain: 0.4 },
  diesel: { cyl: 4, wave: 'square', sub: 0.5, buzz: 0.1, rumble: 0.45, lp: 380, noise: 0.45, gain: 0.5 },
  tiny: { cyl: 2, wave: 'square', sub: 0.1, buzz: 0.35, rumble: 0.3, lp: 1300, noise: 0.15, gain: 0.35 },
  ev: { cyl: 0, wave: 'sine', sub: 0, buzz: 0.4, rumble: 0, lp: 6000, noise: 0.05, gain: 0.3 },
};

export interface AudioFrame {
  inCar: boolean;
  rpm: number;
  redline: number;
  throttle: number;
  speed: number; // m/s
  tireSlip: number; // 0..1 skid intensity
  boosting: boolean;
  turbo: number; // upgrade level 0..2
  exhaust: number; // upgrade level 0..2
  siren: { dist: number; pan: number } | null;
  paused: boolean;
}

export class AudioSystem {
  ctx: AudioContext | null = null;
  master!: GainNode;
  sfx!: GainNode;
  music!: GainNode;
  private noise!: AudioBuffer;
  private eng: {
    sound: EngineSound;
    p: EngineProfile;
    o1: OscillatorNode;
    o2: OscillatorNode;
    o3: OscillatorNode;
    am: GainNode;
    amOsc: OscillatorNode;
    amDepth: GainNode;
    lp: BiquadFilterNode;
    shaper: WaveShaperNode;
    out: GainNode;
    nGain: GainNode;
    nFilter: BiquadFilterNode;
    turbo: OscillatorNode;
    turboGain: GainNode;
  } | null = null;
  private tire!: { f: BiquadFilterNode; g: GainNode };
  private wind!: { f: BiquadFilterNode; g: GainNode };
  private siren!: { o: OscillatorNode; lfo: OscillatorNode; lfoGain: GainNode; g: GainNode; pan: StereoPannerNode };
  radio: Radio | null = null;
  private lastThrottle = 0;
  private lastRpm = 0;
  private crackleT = 0;
  volumes = { master: 0.8, music: 0.6, sfx: 0.8 };
  muted = false;

  /** Call from a user gesture. Safe to call repeatedly. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.music = ctx.createGain();
    this.music.connect(this.master);
    // 2 s of white noise shared by every noise source
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const loopNoise = () => {
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.start();
      return s;
    };
    // tyres
    const tf = ctx.createBiquadFilter();
    tf.type = 'bandpass';
    tf.frequency.value = 1100;
    tf.Q.value = 2.5;
    const tg = ctx.createGain();
    tg.gain.value = 0;
    loopNoise().connect(tf).connect(tg).connect(this.sfx);
    this.tire = { f: tf, g: tg };
    // wind
    const wf = ctx.createBiquadFilter();
    wf.type = 'lowpass';
    wf.frequency.value = 400;
    const wg = ctx.createGain();
    wg.gain.value = 0;
    loopNoise().connect(wf).connect(wg).connect(this.sfx);
    this.wind = { f: wf, g: wg };
    // siren (wail): triangle with a slow LFO on the frequency
    const so = ctx.createOscillator();
    so.type = 'triangle';
    so.frequency.value = 900;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.28;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 380;
    lfo.connect(lfoGain).connect(so.frequency);
    const sg = ctx.createGain();
    sg.gain.value = 0;
    const pan = ctx.createStereoPanner();
    so.connect(sg).connect(pan).connect(this.sfx);
    so.start();
    lfo.start();
    this.siren = { o: so, lfo, lfoGain, g: sg, pan };
    this.radio = new Radio(ctx, this.music, this.noise);
    this.applyVolumes();
  }

  setVolumes(master: number, music: number, sfx: number): void {
    this.volumes = { master, music, sfx };
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volumes.master, t, 0.05);
    this.music.gain.setTargetAtTime(this.volumes.music * 0.7, t, 0.05);
    this.sfx.gain.setTargetAtTime(this.volumes.sfx, t, 0.05);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyVolumes();
  }

  /** Build the engine voice for a car (call when the player changes car). */
  setEngine(sound: EngineSound): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.eng?.sound === sound) return;
    this.stopEngine();
    const p = PROFILES[sound];
    const o1 = ctx.createOscillator();
    o1.type = p.wave;
    const o2 = ctx.createOscillator();
    o2.type = 'triangle';
    const o3 = ctx.createOscillator();
    o3.type = p.wave === 'sine' ? 'sine' : 'square';
    const g1 = ctx.createGain();
    g1.gain.value = 1;
    const g2 = ctx.createGain();
    g2.gain.value = p.sub;
    const g3 = ctx.createGain();
    g3.gain.value = p.buzz * 0.5;
    // amplitude modulation (uneven firing burble)
    const am = ctx.createGain();
    am.gain.value = 1 - p.rumble * 0.5;
    const amOsc = ctx.createOscillator();
    amOsc.type = 'sine';
    const amDepth = ctx.createGain();
    amDepth.gain.value = p.rumble * 0.5;
    amOsc.connect(amDepth).connect(am.gain);
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeDrive(2.5);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 3;
    lp.frequency.value = p.lp;
    const out = ctx.createGain();
    out.gain.value = 0;
    o1.connect(g1).connect(am);
    o2.connect(g2).connect(am);
    o3.connect(g3).connect(am);
    am.connect(shaper).connect(lp).connect(out).connect(this.sfx);
    // intake / exhaust noise
    const ns = ctx.createBufferSource();
    ns.buffer = this.noise;
    ns.loop = true;
    const nFilter = ctx.createBiquadFilter();
    nFilter.type = 'bandpass';
    nFilter.Q.value = 1.2;
    const nGain = ctx.createGain();
    nGain.gain.value = 0;
    ns.connect(nFilter).connect(nGain).connect(this.sfx);
    // turbo whistle
    const turbo = ctx.createOscillator();
    turbo.type = 'sine';
    const turboGain = ctx.createGain();
    turboGain.gain.value = 0;
    turbo.connect(turboGain).connect(this.sfx);
    for (const o of [o1, o2, o3, amOsc, turbo]) o.start();
    ns.start();
    this.eng = { sound, p, o1, o2, o3, am, amOsc, amDepth, lp, shaper, out, nGain, nFilter, turbo, turboGain };
    (this.eng as unknown as { ns: AudioBufferSourceNode }).ns = ns;
  }

  private stopEngine(): void {
    const e = this.eng;
    if (!e) return;
    const t = this.ctx!.currentTime;
    e.out.gain.setTargetAtTime(0, t, 0.05);
    e.nGain.gain.setTargetAtTime(0, t, 0.05);
    const nodes = [e.o1, e.o2, e.o3, e.amOsc, e.turbo, (e as unknown as { ns: AudioBufferSourceNode }).ns];
    for (const n of nodes) n.stop(t + 0.3);
    this.eng = null;
  }

  update(dt: number, f: AudioFrame): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const tc = 0.03;
    const live = f.paused ? 0 : 1;
    // engine
    const e = this.eng;
    if (e) {
      const p = e.p;
      const rpm = Math.max(600, f.rpm);
      const load = clamp(f.throttle, 0, 1);
      const r = clamp(rpm / f.redline, 0, 1.1);
      if (p.cyl > 0) {
        const fire = (rpm / 60) * (p.cyl / 2);
        e.o1.frequency.setTargetAtTime(fire, t, tc);
        e.o2.frequency.setTargetAtTime(fire * 0.5, t, tc);
        e.o3.frequency.setTargetAtTime(fire * 2, t, tc);
        e.amOsc.frequency.setTargetAtTime(fire * 0.5, t, tc);
        e.lp.frequency.setTargetAtTime(p.lp * (0.8 + load * 1.6 + r * 1.2) * (1 + f.exhaust * 0.15), t, tc);
        e.nFilter.frequency.setTargetAtTime(fire * 3, t, tc);
        e.nGain.gain.setTargetAtTime(live * (f.inCar ? 1 : 0.4) * p.noise * (0.15 + load * 0.6) * 0.25, t, tc);
      } else {
        // EV: motor whine follows speed, plus an inverter harmonic
        const whine = 120 + Math.abs(f.speed) * 38;
        e.o1.frequency.setTargetAtTime(whine, t, tc);
        e.o2.frequency.setTargetAtTime(whine * 0.5, t, tc);
        e.o3.frequency.setTargetAtTime(whine * 3.02, t, tc);
        e.amOsc.frequency.setTargetAtTime(1, t, tc);
        e.lp.frequency.setTargetAtTime(4000, t, tc);
        e.nGain.gain.setTargetAtTime(0, t, tc);
      }
      const vol = p.gain * (0.22 + load * 0.55 + r * 0.25) * (1 + f.exhaust * 0.15) * (f.inCar ? 1 : 0.35);
      e.out.gain.setTargetAtTime(live * vol * (p.cyl === 0 ? 0.25 + Math.min(1, Math.abs(f.speed) / 30) * 0.5 : 1), t, tc);
      // turbo spool + blow-off
      if (f.turbo > 0 && p.cyl > 0) {
        e.turbo.frequency.setTargetAtTime(1800 + r * 4200, t, 0.1);
        e.turboGain.gain.setTargetAtTime(live * load * r * 0.035 * f.turbo, t, 0.15);
        if (this.lastThrottle > 0.7 && load < 0.2 && r > 0.5) this.blowOff();
      } else e.turboGain.gain.setTargetAtTime(0, t, 0.1);
      // exhaust crackle when lifting at high rpm
      if (p.cyl > 0 && this.lastThrottle > 0.6 && load < 0.1 && r > 0.55) this.crackleT = 0.6 + f.exhaust * 0.4;
      if (this.crackleT > 0) {
        this.crackleT -= dt;
        if (Math.random() < dt * (8 + f.exhaust * 10)) this.pop(0.08 + f.exhaust * 0.05);
      }
      this.lastThrottle = load;
      this.lastRpm = rpm;
    }
    // tyres and wind
    const slip = f.inCar ? clamp(f.tireSlip, 0, 1) : 0;
    this.tire.g.gain.setTargetAtTime(live * slip * slip * 0.35, t, 0.04);
    this.tire.f.frequency.setTargetAtTime(700 + Math.min(40, Math.abs(f.speed)) * 15, t, 0.1);
    const w = clamp(Math.abs(f.speed) / 70, 0, 1);
    this.wind.g.gain.setTargetAtTime(live * w * w * (f.inCar ? 0.18 : 0.08), t, 0.2);
    this.wind.f.frequency.setTargetAtTime(250 + w * 1400, t, 0.2);
    // siren
    if (f.siren && live) {
      const g = clamp(1 / (1 + f.siren.dist / 25), 0, 1) * 0.16;
      this.siren.g.gain.setTargetAtTime(g, t, 0.1);
      this.siren.pan.pan.setTargetAtTime(clamp(f.siren.pan, -1, 1) * 0.8, t, 0.1);
      // close by: faster "yelp"
      this.siren.lfo.frequency.setTargetAtTime(f.siren.dist < 40 ? 3.2 : 0.28, t, 0.3);
    } else this.siren.g.gain.setTargetAtTime(0, t, 0.2);
    // radio: real radio in the car, muffled on foot
    this.radio?.update(f.inCar, f.paused);
  }

  private burst(dur: number, gain: number, f0: number, f1: number, q = 1, type: BiquadFilterType = 'bandpass', when = 0): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime + when;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    s.connect(f).connect(g).connect(this.sfx);
    s.start(t, Math.random() * 1.5);
    s.stop(t + dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', when = 0, slideTo?: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private pop(gain: number): void {
    this.burst(0.06, gain, 900, 200, 0.8, 'lowpass');
    this.tone(70 + Math.random() * 40, 0.06, gain * 0.8, 'sine');
  }

  private blowOff(): void {
    this.burst(0.35, 0.12, 3500, 900, 1.5, 'bandpass');
  }

  // ---------- one shots ----------
  impact(force: number): void {
    const k = clamp(force, 0, 1);
    if (k < 0.05) return;
    this.burst(0.25 + k * 0.3, 0.2 + k * 0.6, 1800, 150, 0.7, 'lowpass');
    this.tone(55 + Math.random() * 20, 0.25, 0.3 * k, 'sine');
    if (k > 0.5) this.burst(0.4, 0.15 * k, 5000, 3000, 2, 'bandpass', 0.03); // glass
  }

  horn(): void {
    this.tone(415, 0.45, 0.12, 'square');
    this.tone(523, 0.45, 0.1, 'square');
  }

  shift(): void {
    this.burst(0.05, 0.05, 1200, 400, 1, 'bandpass');
  }

  countdown(go: boolean): void {
    this.tone(go ? 1320 : 660, go ? 0.5 : 0.15, 0.18, 'square');
  }

  checkpoint(): void {
    this.tone(988, 0.08, 0.12, 'triangle');
    this.tone(1319, 0.12, 0.12, 'triangle', 0.07);
  }

  cash(): void {
    this.tone(1568, 0.07, 0.1, 'square');
    this.tone(2093, 0.15, 0.1, 'square', 0.06);
  }

  message(): void {
    this.tone(1046, 0.09, 0.1, 'sine');
    this.tone(1568, 0.14, 0.1, 'sine', 0.09);
  }

  ui(): void {
    this.tone(1400, 0.03, 0.05, 'triangle');
  }

  busted(): void {
    this.tone(220, 0.6, 0.2, 'sawtooth', 0, 110);
  }

  nearMiss(): void {
    this.burst(0.3, 0.12, 400, 2500, 1, 'bandpass');
  }
}

function makeDrive(k: number): Float32Array<ArrayBuffer> {
  const n = 1024;
  const c = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return c;
}
