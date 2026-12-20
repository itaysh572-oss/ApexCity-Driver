import { describe, expect, it } from 'vitest';
import { STATIONS, chord, degreeToMidi, firingHz, makePatterns, makeTrack, midiToHz } from '../src/audio/music';

describe('procedural radio', () => {
  it('pitch helpers', () => {
    expect(midiToHz(69)).toBeCloseTo(440);
    expect(midiToHz(81)).toBeCloseTo(880);
    expect(chord(45, 'min').notes).toEqual([45, 48, 52]);
    expect(firingHz(6000, 8)).toBe(400);
  });
  it('three original stations with tracks that are deterministic', () => {
    expect(STATIONS.map((s) => s.name)).toEqual(['Neon FM', 'Harbor Bass', 'Canyon Lo-Fi']);
    for (const st of STATIONS) {
      const a = makeTrack(st, 3);
      const b = makeTrack(st, 3);
      expect(a).toEqual(b);
      expect(a.title.split(' ').length).toBe(2);
      const p = makePatterns(st, a.seed);
      expect(p).toEqual(makePatterns(st, a.seed));
      for (const k of ['kick', 'snare', 'hat', 'bass', 'arp', 'melody'] as const) expect(p[k]).toHaveLength(16);
      expect(p.kick[0]).toBeGreaterThan(0); // every style lands on the one
      for (const d of p.melody) if (d >= 0) expect(degreeToMidi(st, d)).toBeGreaterThanOrEqual(st.tonic);
    }
  });
  it('tracks differ between stations and indices', () => {
    const titles = new Set(STATIONS.flatMap((st) => [0, 1, 2, 3, 4].map((i) => makeTrack(st, i).title + makeTrack(st, i).seed)));
    expect(titles.size).toBeGreaterThan(12);
  });
});
