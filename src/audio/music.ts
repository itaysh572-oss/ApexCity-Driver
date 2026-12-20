import { Rng } from '../core/rng';

/**
 * Pure music helpers for the procedural radio: scales, chords, patterns and fictional track names.
 * No Web Audio here so it can be unit tested.
 */
export const midiToHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

export interface Chord {
  root: number; // midi
  notes: number[]; // midi, root position
}

/** Build a chord from a root and quality. */
export function chord(root: number, quality: 'min' | 'maj' | 'min7' | 'maj7' | 'dom7' | 'sus2'): Chord {
  const iv = { min: [0, 3, 7], maj: [0, 4, 7], min7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], dom7: [0, 4, 7, 10], sus2: [0, 2, 7] }[quality];
  return { root, notes: iv.map((i) => root + i) };
}

export const SCALES = {
  minorPent: [0, 3, 5, 7, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
};

export type StationId = 'neon' | 'harbor' | 'canyon';

export interface StationDef {
  id: StationId;
  name: string;
  freq: string; // dial label
  bpm: number;
  swing: number; // 0..0.3 (delay of odd 16ths as a fraction of a step)
  progression: Chord[]; // one chord per bar
  scale: number[];
  tonic: number; // midi of the scale root for melodies
  artists: string[];
  words: [string[], string[]];
  jingles: string[];
}

export const STATIONS: StationDef[] = [
  {
    id: 'neon',
    name: 'Neon FM',
    freq: '101.9',
    bpm: 104,
    swing: 0,
    progression: [chord(45, 'min'), chord(41, 'maj'), chord(48, 'maj'), chord(43, 'maj')],
    scale: SCALES.minorPent,
    tonic: 57,
    artists: ['Nightdrive Syndicate', 'Laser Lagoon', 'Chrome Atlas', 'Vector Bloom', 'Midnight Arcade'],
    words: [['Chrome', 'Neon', 'Velvet', 'Electric', 'Midnight', 'Crystal', 'Sunset'], ['Horizon', 'Boulevard', 'Skyline', 'Overdrive', 'Dreams', 'Pulse', 'Highway']],
    jingles: ['Neon FM, the sound of the night shift.', 'You are cruising with Neon FM, one oh one point nine.', 'Neon FM. Keep your lights on.'],
  },
  {
    id: 'harbor',
    name: 'Harbor Bass',
    freq: '94.2',
    bpm: 172,
    swing: 0,
    progression: [chord(41, 'min'), chord(37, 'maj'), chord(44, 'maj'), chord(39, 'maj')],
    scale: SCALES.minorPent,
    tonic: 53,
    artists: ['Dockyard Ghosts', 'Subframe', 'Tidal Unit', 'Rust & Rain', 'Low Tide Crew'],
    words: [['Heavy', 'Deep', 'Rusted', 'Concrete', 'Cold', 'Night', 'Steel'], ['Water', 'Cargo', 'Pressure', 'Signal', 'Engine', 'Fog', 'Crane']],
    jingles: ['Harbor Bass. Ninety four point two. Turn it up.', 'Straight from the docks, this is Harbor Bass.', 'Harbor Bass. Heavy cargo only.'],
  },
  {
    id: 'canyon',
    name: 'Canyon Lo-Fi',
    freq: '88.7',
    bpm: 78,
    swing: 0.22,
    progression: [chord(51, 'maj7'), chord(48, 'min7'), chord(44, 'maj7'), chord(46, 'dom7')],
    scale: SCALES.major,
    tonic: 63,
    artists: ['Quiet Switchbacks', 'Dust Motel', 'Paper Lanterns', 'Slow Gravel', 'Sundial Tapes'],
    words: [['Slow', 'Warm', 'Dusty', 'Golden', 'Sleepy', 'Soft', 'Faded'], ['Canyon', 'Polaroid', 'Morning', 'Porch', 'Cassette', 'Breeze', 'Postcard']],
    jingles: ['Canyon Lo-Fi. Take the long way home.', 'You are tuned to Canyon Lo-Fi, eighty eight point seven.', 'Canyon Lo-Fi. No hurry.'],
  },
];

export interface Track {
  title: string;
  artist: string;
  seed: number;
  bars: number;
}

/** Deterministic fictional track for a station and index. */
export function makeTrack(st: StationDef, index: number): Track {
  const rng = new Rng(hashStr(st.id) + index * 7919);
  return {
    title: `${rng.pick(st.words[0])} ${rng.pick(st.words[1])}`,
    artist: rng.pick(st.artists),
    seed: rng.int(1, 1e6),
    bars: 16 + rng.int(0, 2) * 8,
  };
}

export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h % 1000003;
}

/** A 16-step pattern: velocity per step (0 = rest). */
export type Pattern = number[];

export interface TrackPatterns {
  kick: Pattern;
  snare: Pattern;
  hat: Pattern;
  bass: Pattern; // 1 = play root, 2 = play fifth, 3 = octave
  arp: Pattern; // index into chord tones (+1); 0 = rest
  melody: number[]; // scale degree per step, -1 = rest (one bar, repeated with variation)
}

/** Generate per-track patterns in the style of the station. Deterministic for a seed. */
export function makePatterns(st: StationDef, seed: number): TrackPatterns {
  const r = new Rng(seed);
  const z = () => new Array<number>(16).fill(0);
  const kick = z();
  const snare = z();
  const hat = z();
  const bass = z();
  const arp = z();
  if (st.id === 'neon') {
    for (const s of [0, 4, 8, 12]) kick[s] = 1;
    for (const s of [4, 12]) snare[s] = 1;
    for (let s = 0; s < 16; s += 2) hat[s] = s % 4 === 2 ? 0.9 : 0.5;
    for (let s = 0; s < 16; s += 2) bass[s] = s === 6 || s === 14 ? 3 : 1;
    const shape = r.pick([[1, 2, 3, 2], [1, 3, 2, 3], [1, 2, 3, 4]]);
    for (let s = 0; s < 16; s++) arp[s] = shape[s % shape.length]!;
  } else if (st.id === 'harbor') {
    kick[0] = 1;
    kick[10] = 0.9;
    if (r.chance(0.5)) kick[7] = 0.6;
    snare[4] = 1;
    snare[12] = 1;
    if (r.chance(0.6)) snare[15] = 0.35;
    for (let s = 0; s < 16; s++) hat[s] = s % 2 === 0 ? 0.6 : r.chance(0.5) ? 0.25 : 0;
    bass[0] = 1;
    bass[8] = r.chance(0.5) ? 1 : 2;
    bass[11] = r.chance(0.4) ? 3 : 0;
    for (const s of [3, 6, 14]) if (r.chance(0.5)) arp[s] = 1 + r.int(0, 2);
  } else {
    kick[0] = 1;
    kick[7] = 0.6;
    kick[10] = r.chance(0.5) ? 0.8 : 0;
    snare[4] = 0.8;
    snare[12] = 0.8;
    for (let s = 0; s < 16; s += 2) hat[s] = 0.35 + (s % 4 === 0 ? 0.1 : 0);
    bass[0] = 1;
    bass[6] = 2;
    bass[10] = r.chance(0.5) ? 1 : 0;
    // chords are played by the keys; arp marks comping hits
    for (const s of [0, 3, 8, 11]) arp[s] = 1;
  }
  const melody: number[] = [];
  let deg = r.int(0, st.scale.length - 1);
  for (let s = 0; s < 16; s++) {
    if (r.chance(st.id === 'harbor' ? 0.15 : st.id === 'canyon' ? 0.3 : 0.45) && s % 2 === 0) {
      deg = Math.max(0, Math.min(st.scale.length * 2 - 1, deg + r.int(-2, 2)));
      melody.push(deg);
    } else melody.push(-1);
  }
  return { kick, snare, hat, bass, arp, melody };
}

/** Scale degree (can exceed one octave) to midi. */
export function degreeToMidi(st: StationDef, degree: number): number {
  const n = st.scale.length;
  const oct = Math.floor(degree / n);
  return st.tonic + oct * 12 + st.scale[((degree % n) + n) % n]!;
}

/** Engine firing frequency for a 4-stroke engine. */
export function firingHz(rpm: number, cylinders: number): number {
  return (rpm / 60) * (cylinders / 2);
}
