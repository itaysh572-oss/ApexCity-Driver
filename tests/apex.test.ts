import { describe, expect, it } from 'vitest';
import { RIVALS } from '../src/data/rivals';
import { RACE_BY_ID } from '../src/data/races';
import { CARS } from '../src/data/cars';
import { apexComplete, beatRival, challenger, pendingMessages, recordRaceWin, rivalState } from '../src/gameplay/apex';
import { deserialize, newProfile, serialize } from '../src/gameplay/state';
import { repForLevel } from '../src/data/balance';

const xpFor = (lvl: number) => {
  let xp = 0;
  for (let l = 1; l < lvl; l++) xp += repForLevel(l);
  return xp;
};

describe('Apex List', () => {
  it('has ten rivals ranked 10 to 1 with valid cars and crew races', () => {
    expect(RIVALS.map((r) => r.rank)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    for (const r of RIVALS) {
      expect(CARS.find((c) => c.id === r.carId)).toBeTruthy();
      for (const id of r.crewRaces) expect(RACE_BY_ID[id]).toBeTruthy();
    }
    expect(RIVALS[9]!.name).toBe('GHOST');
    expect(RIVALS[9]!.race.night).toBe(true);
  });

  it('unlocks rivals in order through crew wins and REP, with phone messages', () => {
    const p = newProfile();
    expect(challenger(p)!.rank).toBe(10);
    expect(rivalState(p, RIVALS[0]!)).toBe('crew');
    expect(rivalState(p, RIVALS[1]!)).toBe('locked');
    expect(pendingMessages(p)).toHaveLength(0);
    recordRaceWin(p, 'oldtown-sprint');
    expect(rivalState(p, RIVALS[0]!)).toBe('ready');
    const msgs = pendingMessages(p);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.from).toBe('Pockets Pell');
    expect(pendingMessages(p)).toHaveLength(0); // only once
    expect(beatRival(p, RIVALS[0]!, 'car').ok).toBe(true);
    expect(p.garage.some((c) => c.id === 'kurogane-kitsune')).toBe(true);
    expect(challenger(p)!.rank).toBe(9);
    // REP gate
    recordRaceWin(p, 'downtown-circuit');
    expect(rivalState(p, RIVALS[1]!)).toBe('crew');
    p.repXp = xpFor(2);
    expect(rivalState(p, RIVALS[1]!)).toBe('ready');
  });

  it('pink slip needs a free garage slot, cash alternative always works', () => {
    const p = newProfile();
    p.garageSlots = p.garage.length;
    expect(beatRival(p, RIVALS[0]!, 'car').ok).toBe(false);
    const before = p.cash;
    expect(beatRival(p, RIVALS[0]!, 'cash').ok).toBe(true);
    expect(p.cash).toBeGreaterThan(before);
    expect(beatRival(p, RIVALS[0]!, 'cash').ok).toBe(false);
  });

  it('completes after beating all ten, and survives a save round-trip', () => {
    const p = newProfile();
    p.garageSlots = 20;
    for (const r of RIVALS) expect(beatRival(p, r, 'car').ok).toBe(true);
    expect(apexComplete(p)).toBe(true);
    const q = deserialize(serialize(p));
    expect(q.apex.beaten).toHaveLength(10);
    expect(q.garage.some((c) => c.id === 'zenith-eclipse')).toBe(true);
  });

  it('old saves without notified/pinkSlips migrate', () => {
    const p = newProfile() as any;
    p.apex = { beaten: [10], crewWins: {} };
    const q = deserialize(JSON.stringify(p));
    expect(q.apex.notified).toEqual([]);
    expect(challenger(q)!.rank).toBe(9);
  });
});

import { generateCity } from '../src/world/cityGen';
import { nearestNode } from '../src/ai/pathfinding';
import { RACES } from '../src/data/races';

describe('Apex List placement', () => {
  it('rival markers do not overlap race markers or each other', () => {
    const city = generateCity();
    const at = (v: [number, number]) => city.nodes[nearestNode(city, v[0], v[1])]!;
    const starts = [...RACES.map((r) => ({ id: r.id, n: at(r.via[0]!) })), ...RIVALS.map((r) => ({ id: r.race.id, n: at(r.race.via[0]!) }))];
    const clashes: string[] = [];
    for (let i = 0; i < starts.length; i++)
      for (let j = i + 1; j < starts.length; j++) {
        const a = starts[i]!;
        const b = starts[j]!;
        if (!a.id.startsWith('rival') && !b.id.startsWith('rival')) continue;
        if (Math.hypot(a.n.x - b.n.x, a.n.z - b.n.z) < 40) clashes.push(`${a.id} vs ${b.id}`);
      }
    expect(clashes).toEqual([]);
  });
});
