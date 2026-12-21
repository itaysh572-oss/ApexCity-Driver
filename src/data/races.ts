/**
 * Fixed race events placed around the city. Routes are described by world-space waypoints that the
 * race system snaps to the road graph, so they survive small changes to the city generator.
 */
export type RaceType = 'sprint' | 'circuit' | 'drag' | 'drift' | 'touge' | 'highway' | 'timetrial' | 'escape';

export interface RaceEvent {
  id: string;
  name: string;
  type: RaceType;
  /** waypoints (x, z) visited in order; circuits loop back to the first */
  via: [number, number][];
  laps?: number;
  opponents: number; // number of AI racers
  level: [number, number]; // opponent skill range 1..10
  minRep: number;
  night?: boolean; // only available at night (meetup races)
  payoutMult: number;
  carClass?: string; // suggested class
  meetup?: string; // POI id of the meetup this race belongs to
  targetScore?: number; // drift
  timeLimit?: number; // seconds (time trial / drift)
}

export const RACES: RaceEvent[] = [
  { id: 'tutorial', name: "Dex's Shakedown Run", type: 'sprint', via: [[-560, -230], [-560, -500], [-250, -500]], opponents: 1, level: [1, 1], minRep: 0, payoutMult: 0.6 },
  { id: 'oldtown-sprint', name: 'Cobblestone Dash', type: 'sprint', via: [[-1150, -650], [-900, -400], [-700, -100], [-450, 150]], opponents: 3, level: [1, 3], minRep: 0, payoutMult: 1 },
  { id: 'downtown-circuit', name: 'Spire Loop', type: 'circuit', via: [[-200, -250], [220, -250], [220, 200], [-200, 200]], laps: 2, opponents: 3, level: [2, 4], minRep: 1, payoutMult: 1.2 },
  { id: 'harbor-drift', name: 'Container Yard Drift', type: 'drift', via: [[-1150, 400], [-700, 400], [-700, 640], [-1150, 640]], laps: 2, opponents: 0, level: [1, 1], minRep: 1, payoutMult: 1, targetScore: 25000, timeLimit: 150 },
  { id: 'airstrip-drag', name: 'Runway 09 Drag', type: 'drag', via: [[920, 260], [920, -160]], opponents: 1, level: [2, 5], minRep: 0, payoutMult: 0.9, meetup: 'meet_airstrip' },
  { id: 'beach-sprint', name: 'Sunset Boulevard Blast', type: 'sprint', via: [[-380, 720], [400, 720], [1100, 720]], opponents: 3, level: [2, 5], minRep: 2, payoutMult: 1.1 },
  { id: 'canyon-touge', name: 'Apex Canyon Touge', type: 'touge', via: [[-260, -770], [90, -1170]], opponents: 1, level: [3, 6], minRep: 3, payoutMult: 1.6, night: false },
  { id: 'canyon-descent', name: 'Canyon Descent', type: 'touge', via: [[90, -1170], [470, -770]], opponents: 1, level: [4, 7], minRep: 5, payoutMult: 1.7 },
  { id: 'ring-highway', name: 'Ring Expressway Battle', type: 'highway', via: [[-640, 300], [-640, -600], [640, -600], [640, 450]], opponents: 1, level: [3, 7], minRep: 4, payoutMult: 1.5 },
  { id: 'industrial-circuit', name: 'Foundry Grand Prix', type: 'circuit', via: [[480, -700], [800, -700], [800, 350], [480, 350]], laps: 2, opponents: 4, level: [3, 6], minRep: 4, payoutMult: 1.4 },
  { id: 'harbor-meet-sprint', name: 'Harbor Midnight Sprint', type: 'sprint', via: [[-820, 600], [-400, 600], [-100, 300], [250, 0]], opponents: 4, level: [4, 7], minRep: 6, payoutMult: 1.8, night: true, meetup: 'meet_harbor' },
  { id: 'city-cross', name: 'Coast to Canyon', type: 'sprint', via: [[1100, 700], [600, 300], [0, 0], [-260, -760]], opponents: 4, level: [5, 8], minRep: 8, payoutMult: 2.2 },
  { id: 'downtown-tt', name: 'Spire Time Attack', type: 'timetrial', via: [[-310, -360], [310, -360], [310, 300], [-310, 300]], laps: 1, opponents: 0, level: [1, 1], minRep: 0, payoutMult: 0.8, timeLimit: 95 },
  { id: 'foundry-tt', name: 'Foundry Time Attack', type: 'timetrial', via: [[620, -300], [900, -300], [900, 100], [620, 100]], laps: 1, opponents: 0, level: [1, 1], minRep: 2, payoutMult: 1, timeLimit: 70 },
  { id: 'oldtown-tt', name: 'Old Town Time Attack', type: 'timetrial', via: [[-1000, -300], [-600, -300], [-600, -650], [-1000, -650]], laps: 1, opponents: 0, level: [1, 1], minRep: 1, payoutMult: 0.9, timeLimit: 85 },
  { id: 'beach-drift', name: 'Pier Parking Drift', type: 'drift', via: [[100, 600], [600, 600], [600, 720], [100, 720]], laps: 3, opponents: 0, level: [1, 1], minRep: 3, payoutMult: 1.2, targetScore: 40000, timeLimit: 120 },
];

export const RACE_BY_ID: Record<string, RaceEvent> = Object.fromEntries(RACES.map((r) => [r.id, r]));

/** Fictional street racer names for AI opponents. */
export const RACER_NAMES = [
  'Juno Vasquez', 'Tariq "Torque" Bell', 'Nikki Ash', 'Ozzie Park', 'Lena Frost', 'Marco Del Rey', 'Priya Kade',
  'Hollis Wren', 'Dmitri Ovan', 'Kai Moana', 'Saffron Lee', 'Benny Two-Gears', 'Ines Calder', 'Rook', 'Mae Okafor',
];
