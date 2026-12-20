import { STATIONS, degreeToMidi, makePatterns, makeTrack, midiToHz, type StationDef, type Track, type TrackPatterns } from './music';

/**
 * Procedural radio: a step sequencer with Web Audio look-ahead scheduling. Each station has its
 * own tempo, swing, chord progression and instruments; tracks are generated from a seed.
 * Station -1 = radio off.
 */
export class Radio {
  station = 0;
  private bus: GainNode;
  private filter: BiquadFilterNode;
  private delay: DelayNode;
  private track!: Track;
  private pat!: TrackPatterns;
  private trackIndex = 0;
  private step = 0; // 16th steps since track start
  private nextTime = 0;
  onNowPlaying: ((text: string) => void) | null = null;
  private inCar = true;

  constructor(
    private ctx: AudioContext,
    out: GainNode,
    private noise: AudioBuffer,
  ) {
    this.bus = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 18000;
    // a little feedback delay gives the synths some space
    this.delay = ctx.createDelay(1);
    const fb = ctx.createGain();
    fb.gain.value = 0.28;
    const wet = ctx.createGain();
    wet.gain.value = 0.22;
    this.bus.connect(this.filter).connect(out);
    this.bus.connect(this.delay);
    this.delay.connect(fb).connect(this.delay);
    this.delay.connect(wet).connect(this.filter);
    this.trackIndex = Math.floor(Math.random() * 50);
    this.startTrack();
  }

  get def(): StationDef | null {
    return this.station >= 0 ? STATIONS[this.station]! : null;
  }

  /** Q: next station (… → off → first). */
  next(): string {
    this.station = this.station + 1 >= STATIONS.length ? -1 : this.station + 1;
    this.trackIndex++;
    this.startTrack();
    return this.label();
  }

  setStation(i: number): void {
    this.station = i;
    this.startTrack();
  }

  label(): string {
    const d = this.def;
    if (!d) return 'Radio off';
    return `<b>${d.name}</b> ${d.freq}<br><span class="muted">${this.track.artist} · ${this.track.title}</span>`;
  }

  private startTrack(): void {
    const d = this.def;
    this.step = 0;
    this.nextTime = this.ctx.currentTime + 0.15;
    if (!d) return;
    this.track = makeTrack(d, this.trackIndex);
    this.pat = makePatterns(d, this.track.seed);
    this.delay.delayTime.value = (60 / d.bpm) * 0.75;
    this.onNowPlaying?.(this.label());
  }

  update(inCar: boolean, paused: boolean): void {
    // car radio: full sound in the car, muffled and quiet on foot or in menus
    if (inCar !== this.inCar || paused) {
      this.inCar = inCar;
      const t = this.ctx.currentTime;
      this.filter.frequency.setTargetAtTime(inCar && !paused ? 18000 : 700, t, 0.15);
      this.bus.gain.setTargetAtTime(inCar && !paused ? 1 : 0.35, t, 0.15);
    } else if (!paused && this.bus.gain.value < 0.99 && inCar) {
      const t = this.ctx.currentTime;
      this.filter.frequency.setTargetAtTime(18000, t, 0.15);
      this.bus.gain.setTargetAtTime(1, t, 0.15);
    }
    this.schedule();
  }

  /** Schedule notes up to 150 ms ahead. Runs from update() (each frame) — no timers needed. */
  private schedule(): void {
    const d = this.def;
    if (!d) return;
    const ctx = this.ctx;
    if (this.nextTime < ctx.currentTime - 0.5) this.nextTime = ctx.currentTime + 0.05; // after a pause
    const stepDur = 60 / d.bpm / 4;
    while (this.nextTime < ctx.currentTime + 0.15) {
      const s = this.step % 16;
      const swing = s % 2 === 1 ? d.swing * stepDur : 0;
      this.playStep(d, this.step, this.nextTime + swing, stepDur);
      this.nextTime += stepDur;
      this.step++;
      if (this.step >= this.track.bars * 16) {
        this.trackIndex++;
        this.startTrack();
        return;
      }
    }
  }

  private playStep(d: StationDef, step: number, t: number, sd: number): void {
    const s = step % 16;
    const bar = Math.floor(step / 16);
    const p = this.pat;
    const ch = d.progression[bar % d.progression.length]!;
    const intro = bar < 2; // first two bars: no drums
    const breakdown = bar % 8 === 6; // a lighter bar every 8
    if (!intro) {
      if (p.kick[s]) this.kick(t, p.kick[s]!, d.id);
      if (p.snare[s] && !breakdown) this.snare(t, p.snare[s]!, d.id);
      if (p.hat[s]) this.hat(t, p.hat[s]!, d.id);
    }
    if (p.bass[s] && !(intro && d.id !== 'canyon')) {
      const n = p.bass[s] === 2 ? ch.root + 7 : p.bass[s] === 3 ? ch.root + 12 : ch.root;
      this.bass(t, midiToHz(n - 12), sd * (d.id === 'harbor' ? 6 : d.id === 'canyon' ? 3 : 1.8), d.id);
    }
    // chords / pads at the bar start
    if (s === 0) this.pad(t, ch.notes, sd * 16, d.id);
    if (p.arp[s]) {
      if (d.id === 'neon') this.pluck(t, midiToHz(ch.notes[(p.arp[s]! - 1) % ch.notes.length]! + 24), sd * 0.9, 0.05, 'square');
      else if (d.id === 'harbor') this.pluck(t, midiToHz(ch.notes[(p.arp[s]! - 1) % ch.notes.length]! + 12), sd * 1.5, 0.06, 'sawtooth');
      else this.keys(t, ch.notes, sd * 2);
    }
    const m = p.melody[s]!;
    if (m >= 0 && bar % 4 >= 2 && !intro) this.pluck(t, midiToHz(degreeToMidi(d, m + (bar % 8 >= 4 ? 1 : 0))), sd * 2.5, 0.05, d.id === 'canyon' ? 'sine' : 'triangle');
    if (d.id === 'canyon' && Math.random() < 0.25) this.crackle(t);
  }

  // ---------- instruments ----------
  private env(g: GainNode, t: number, peak: number, a: number, dur: number): void {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0005, t + Math.max(a + 0.01, dur));
  }

  private kick(t: number, v: number, style: string): void {
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.frequency.setValueAtTime(style === 'harbor' ? 120 : 150, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    this.env(g, t, 0.9 * v, 0.002, style === 'canyon' ? 0.25 : 0.35);
    o.connect(g).connect(this.bus);
    o.start(t);
    o.stop(t + 0.4);
  }

  private noiseHit(t: number, dur: number, gain: number, type: BiquadFilterType, freq: number, q = 1): void {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.ctx.createGain();
    this.env(g, t, gain, 0.001, dur);
    s.connect(f).connect(g).connect(this.bus);
    s.start(t, Math.random() * 1.5);
    s.stop(t + dur + 0.05);
  }

  private snare(t: number, v: number, style: string): void {
    if (style === 'canyon') {
      this.noiseHit(t, 0.08, 0.18 * v, 'bandpass', 2500, 2); // rim / soft snare
      return;
    }
    this.noiseHit(t, 0.18, 0.35 * v, 'highpass', 1500);
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.frequency.setValueAtTime(220, t);
    o.frequency.exponentialRampToValueAtTime(160, t + 0.08);
    this.env(g, t, 0.25 * v, 0.001, 0.1);
    o.connect(g).connect(this.bus);
    o.start(t);
    o.stop(t + 0.15);
  }

  private hat(t: number, v: number, style: string): void {
    this.noiseHit(t, style === 'harbor' ? 0.03 : 0.05, (style === 'canyon' ? 0.07 : 0.11) * v, 'highpass', 7500);
  }

  private bass(t: number, hz: number, dur: number, style: string): void {
    const o = this.ctx.createOscillator();
    o.type = style === 'canyon' ? 'sine' : 'sawtooth';
    o.frequency.value = hz;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = style === 'harbor' ? 8 : 2;
    f.frequency.setValueAtTime(style === 'harbor' ? 900 : 600, t);
    f.frequency.exponentialRampToValueAtTime(style === 'harbor' ? 150 : 250, t + dur);
    if (style === 'harbor') {
      // wobble
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 4;
      const lg = this.ctx.createGain();
      lg.gain.value = 300;
      lfo.connect(lg).connect(f.frequency);
      lfo.start(t);
      lfo.stop(t + dur + 0.05);
    }
    const g = this.ctx.createGain();
    this.env(g, t, style === 'canyon' ? 0.35 : 0.22, 0.005, dur);
    o.connect(f).connect(g).connect(this.bus);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private pad(t: number, notes: number[], dur: number, style: string): void {
    if (style === 'canyon') return; // the keys carry the harmony
    for (const n of notes) {
      for (const det of [-7, 7]) {
        const o = this.ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = midiToHz(n + 12);
        o.detune.value = det;
        const f = this.ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = style === 'harbor' ? 700 : 1400;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.018, t + dur * 0.3);
        g.gain.linearRampToValueAtTime(0, t + dur);
        o.connect(f).connect(g).connect(this.bus);
        o.start(t);
        o.stop(t + dur + 0.05);
      }
    }
  }

  private pluck(t: number, hz: number, dur: number, gain: number, type: OscillatorType): void {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = hz;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(4000, t);
    f.frequency.exponentialRampToValueAtTime(500, t + dur);
    const g = this.ctx.createGain();
    this.env(g, t, gain, 0.004, dur);
    o.connect(f).connect(g).connect(this.bus);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private keys(t: number, notes: number[], dur: number): void {
    // electric-piano-ish: sine + quiet triangle an octave up, soft attack
    for (const n of notes) {
      const o = this.ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = midiToHz(n + 12);
      const o2 = this.ctx.createOscillator();
      o2.type = 'triangle';
      o2.frequency.value = midiToHz(n + 24);
      const g = this.ctx.createGain();
      this.env(g, t, 0.045, 0.01, dur);
      const g2 = this.ctx.createGain();
      g2.gain.value = 0.25;
      o.connect(g).connect(this.bus);
      o2.connect(g2).connect(g);
      o.start(t);
      o2.start(t);
      o.stop(t + dur + 0.05);
      o2.stop(t + dur + 0.05);
    }
  }

  private crackle(t: number): void {
    this.noiseHit(t + Math.random() * 0.1, 0.01, 0.04, 'highpass', 3000);
  }
}
