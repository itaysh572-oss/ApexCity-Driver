import { BALANCE, repLevelFromXp } from '../data/balance';
import type { PaintFinish } from '../vehicles/carGenerator';
import { DEFAULT_TUNING, type Tuning, type Upgrades } from '../vehicles/upgrades';

/** Persistent player profile + versioned save/load. Pure logic (no DOM) so it can be unit tested. */
export const SAVE_VERSION = 3;
export const SAVE_KEY = 'apexcity.save';

export interface OwnedCar {
  uid: string;
  id: string; // CarDef id
  color: string;
  finish: PaintFinish;
  upgrades: Upgrades;
  tuning: Tuning;
  rimDark: boolean;
  underglow: string | null;
  tint: number;
  plate: string;
  damage: number;
  stolen: boolean; // needs papers cleaned to keep
  impounded: boolean;
  spoiler?: 'none' | 'lip' | 'wing' | 'ducktail' | 'gt';
}

export interface Settings {
  assistPreset: 'simulation' | 'realistic' | 'sport' | 'arcade';
  units: 'kmh' | 'mph';
  graphics: 'low' | 'medium' | 'high' | 'ultra' | 'auto';
  masterVolume: number;
  musicVolume: number;
  sfxVolume: number;
  manualGears: boolean;
  dayLengthMinutes: number;
  drawDistance: number | null;
  trafficDensity: number | null;
  showFps: boolean;
  touchControls: 'auto' | 'on' | 'off';
  speedBlur: boolean;
  /** Keyboard keys the player changed, by action (others use the defaults). */
  bindings: Record<string, string[]>;
}

export interface Profile {
  version: number;
  cash: number;
  repXp: number;
  garage: OwnedCar[];
  currentCar: string; // uid
  garageSlots: number;
  apex: { beaten: number[]; crewWins: Record<number, number>; notified: number[]; pinkSlips: string[] };
  messages: { from: string; text: string; time: number; read: boolean }[];
  tokens: number[]; // collected token ids
  stuntJumps: number[];
  billboards: number[];
  stats: { racesWon: number; racesEntered: number; distanceKm: number; topSpeed: number; carsStolen: number; bestDrift: number; speedCams: Record<number, number>; jobsDone: number; jobEarnings: number; jobStars: Record<string, number> };
  tutorial: { step: number; done: boolean };
  settings: Settings;
  hour: number;
  position: { x: number; z: number; yaw: number } | null;
  playtime: number;
}

let uidCounter = 0;
export function newUid(): string {
  uidCounter++;
  return Date.now().toString(36) + '-' + uidCounter.toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
}

export function makeCar(id: string, color: string, stolen = false): OwnedCar {
  return {
    uid: newUid(),
    id,
    color,
    finish: 'metallic',
    upgrades: {},
    tuning: { ...DEFAULT_TUNING },
    rimDark: false,
    underglow: null,
    tint: 0.4,
    plate: 'APX ' + Math.floor(100 + Math.random() * 899),
    damage: 0,
    stolen,
    impounded: false,
  };
}

export const DEFAULT_SETTINGS: Settings = {
  assistPreset: 'realistic',
  units: 'kmh',
  graphics: 'auto',
  masterVolume: 0.8,
  musicVolume: 0.6,
  sfxVolume: 0.8,
  manualGears: false,
  dayLengthMinutes: BALANCE.dayLengthMinutes,
  drawDistance: null,
  trafficDensity: null,
  showFps: false,
  touchControls: 'auto',
  speedBlur: true,
  bindings: {},
};

export function newProfile(): Profile {
  const car = makeCar(BALANCE.startCar, '#b8322c');
  car.damage = 18;
  return {
    version: SAVE_VERSION,
    cash: BALANCE.startCash,
    repXp: BALANCE.startRep,
    garage: [car],
    currentCar: car.uid,
    garageSlots: BALANCE.startGarageSlots,
    apex: { beaten: [], crewWins: {}, notified: [], pinkSlips: [] },
    messages: [],
    tokens: [],
    stuntJumps: [],
    billboards: [],
    stats: { racesWon: 0, racesEntered: 0, distanceKm: 0, topSpeed: 0, carsStolen: 0, bestDrift: 0, speedCams: {}, jobsDone: 0, jobEarnings: 0, jobStars: {} },
    tutorial: { step: 0, done: false },
    settings: { ...DEFAULT_SETTINGS },
    hour: 17.6,
    position: null,
    playtime: 0,
  };
}

/** Upgrade older saves to the current version. Unknown future versions are rejected. */
export function migrate(raw: any): Profile {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid save');
  const v = Number(raw.version ?? 1);
  if (v > SAVE_VERSION) throw new Error('Save is from a newer version of the game');
  const p = { ...newProfile(), ...raw } as Profile;
  if (v < 2) {
    // v1 stored cash as `money` and had no garage slots
    if (typeof raw.money === 'number') p.cash = raw.money;
    p.garageSlots = BALANCE.startGarageSlots;
  }
  if (v < 3) {
    p.settings = { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) };
    p.stats = { ...newProfile().stats, ...(raw.stats ?? {}) };
  }
  p.settings = { ...DEFAULT_SETTINGS, ...p.settings };
  p.apex = { ...newProfile().apex, ...(raw.apex ?? {}) };
  p.messages = Array.isArray(p.messages) ? p.messages : [];
  p.garage = (p.garage ?? []).map((c: OwnedCar) => ({ ...makeCar(c.id, c.color), ...c, tuning: { ...DEFAULT_TUNING, ...(c.tuning ?? {}) } }));
  if (!p.garage.length) {
    const c = makeCar(BALANCE.startCar, '#b8322c');
    p.garage.push(c);
    p.currentCar = c.uid;
  }
  if (!p.garage.find((c) => c.uid === p.currentCar)) p.currentCar = p.garage[0]!.uid;
  p.version = SAVE_VERSION;
  return p;
}

export function serialize(p: Profile): string {
  return JSON.stringify({ ...p, version: SAVE_VERSION });
}

export function deserialize(s: string): Profile {
  return migrate(JSON.parse(s));
}

export function repInfo(p: Profile) {
  return repLevelFromXp(p.repXp);
}

/** Thin wrapper around localStorage (absent in tests). */
export const storage = {
  save(p: Profile): boolean {
    try {
      localStorage.setItem(SAVE_KEY, serialize(p));
      return true;
    } catch {
      return false;
    }
  },
  load(): Profile | null {
    try {
      const s = localStorage.getItem(SAVE_KEY);
      return s ? deserialize(s) : null;
    } catch (e) {
      console.warn('Save could not be loaded', e);
      return null;
    }
  },
  has(): boolean {
    try {
      return !!localStorage.getItem(SAVE_KEY);
    } catch {
      return false;
    }
  },
  clear(): void {
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      /* ignore */
    }
  },
};
