import type { RaceEvent } from './races';

/**
 * The Apex List: ten fictional street racers, ranked #10 (weakest) to #1 (GHOST).
 * Each rival leads a crew. Win `crewWinsNeeded` of the crew's races (and reach `minRep`)
 * and the rival texts you a challenge. Beat them and you win their pink slip (their car) or cash.
 */
export interface Rival {
  rank: number; // 10 .. 1
  name: string;
  crew: string;
  district: string;
  carId: string;
  color: string;
  level: number; // AI skill 1..10
  minRep: number;
  crewRaces: string[]; // race ids that count as crew wins
  crewWinsNeeded: number;
  race: RaceEvent;
  intro: string; // phone message when the challenge unlocks
  taunt: string; // shown on the challenge screen
  defeat: string; // after you beat them
}

const rv = (id: string, name: string, type: RaceEvent['type'], via: [number, number][], extra: Partial<RaceEvent> = {}): RaceEvent => ({
  id,
  name,
  type,
  via,
  opponents: 3,
  level: [2, 4],
  minRep: 0,
  payoutMult: 2,
  ...extra,
});

export const RIVALS: Rival[] = [
  {
    rank: 10, name: 'Pockets Pell', crew: 'Alley Cats', district: 'Old Town', carId: 'kurogane-kitsune', color: '#f2a81d', level: 2, minRep: 1,
    crewRaces: ['oldtown-sprint', 'tutorial', 'downtown-tt'], crewWinsNeeded: 1,
    race: rv('rival-10', 'Alley Cat Scramble', 'sprint', [[-450, 150], [-700, -100], [-900, -400], [-1150, -650]], { level: [1, 2] }),
    intro: "Heard some new kid is beating my cats in Old Town. Come find me at the old clock tower lot. Bring something faster than a shopping cart.",
    taunt: "Number ten on the list is still on the list, kid.",
    defeat: "Fine. Take the keys. Everybody starts somewhere, right?",
  },
  {
    rank: 9, name: 'Rhea "Static" Volkov', crew: 'Wireheads', district: 'Downtown', carId: 'rapace-furet', color: '#1a6fd9', level: 3, minRep: 2,
    crewRaces: ['downtown-circuit', 'downtown-tt'], crewWinsNeeded: 1,
    race: rv('rival-9', 'Static Shock Circuit', 'circuit', [[220, 200], [220, -250], [-200, -250], [-200, 200]], { laps: 2, level: [2, 3] }),
    intro: "You took Pockets. Cute. Downtown is mine though. Two laps around the Spire, you and my Wireheads.",
    taunt: "I've lapped better drivers than you in a parking garage.",
    defeat: "Okay. You're legit. Don't let it go to your head.",
  },
  {
    rank: 8, name: 'Big Tomas Ruiz', crew: 'Dockers', district: 'Harbor', carId: 'ironhide-bulldog', color: '#c4251c', level: 4, minRep: 3,
    crewRaces: ['harbor-drift', 'harbor-meet-sprint', 'beach-sprint'], crewWinsNeeded: 1,
    race: rv('rival-8', 'Dockside Brawl', 'sprint', [[250, 0], [-100, 300], [-400, 600], [-820, 600], [-1150, 400]], { level: [3, 4] }),
    intro: "My Dockers say you drift like a forklift with ambition. Harbor gates, whenever you're ready. My muscle against your toy.",
    taunt: "This car has more torque than your whole crew has opinions.",
    defeat: "Ha! Good race. The Bulldog is yours, treat her right.",
  },
  {
    rank: 7, name: 'Sunny Okoro', crew: 'Boulevard Kings', district: 'Beachfront', carId: 'kurogane-akuma', color: '#e83aa0', level: 5, minRep: 4,
    crewRaces: ['beach-sprint', 'beach-drift'], crewWinsNeeded: 2,
    race: rv('rival-7', 'Golden Hour Run', 'sprint', [[950, 560], [400, 720], [-380, 720], [-700, 400]], { level: [4, 5] }),
    intro: "The boulevard is for cruising, not for losing. But for you I'll make an exception. Meet me by the pier.",
    taunt: "The sunset is the only thing out here faster than me.",
    defeat: "You owned the boulevard today. Keep the pink one, she likes you.",
  },
  {
    rank: 6, name: 'Iris "Switchback" Calloway', crew: 'Canyon Line', district: 'Apex Canyon', carId: 'kurogane-ronin', color: '#6a7a86', level: 6, minRep: 5,
    crewRaces: ['canyon-touge', 'canyon-descent'], crewWinsNeeded: 1,
    race: rv('rival-6', 'Switchback Duel', 'touge', [[470, -770], [90, -1170], [-260, -770]], { opponents: 1, level: [6, 6] }),
    intro: "The canyon doesn't care about your rep. One on one, up and over the pass. No crew, no excuses.",
    taunt: "Every corner up there has my name scratched in the guardrail.",
    defeat: "Clean lines. Really clean. The Ronin is yours.",
  },
  {
    rank: 5, name: 'Gunnar Vale', crew: 'Iron Foundry', district: 'Industrial', carId: 'ironhide-hellcat', color: '#7a1414', level: 6, minRep: 6,
    crewRaces: ['industrial-circuit', 'ring-highway'], crewWinsNeeded: 1,
    race: rv('rival-5', 'Foundry Fire', 'circuit', [[800, 350], [800, -700], [480, -700], [480, 350]], { laps: 2, level: [5, 6] }),
    intro: "Foundry rules: two laps, no brakes, no tears. My crew will be waiting at the gate.",
    taunt: "Corners are for people without enough horsepower.",
    defeat: "Hmph. Strong. The Hellcat goes with you.",
  },
  {
    rank: 4, name: 'Mika Sato', crew: 'Runway Syndicate', district: 'Airstrip', carId: 'vortex-saetta', color: '#d41a1a', level: 7, minRep: 7,
    crewRaces: ['airstrip-drag', 'city-cross'], crewWinsNeeded: 1,
    race: rv('rival-4', 'Runway Zero', 'drag', [[920, -160], [920, 260]], { opponents: 1, level: [7, 7] }),
    intro: "Quarter mile at the airstrip. Shift light, reaction time, nothing else matters. Don't miss your shifts.",
    taunt: "I've already won. You just haven't seen the replay yet.",
    defeat: "...Rematch never. Here, take the Saetta before I change my mind.",
  },
  {
    rank: 3, name: 'Duke Ashworth', crew: 'Ring Royalty', district: 'Ring Expressway', carId: 'bellamy-phantom', color: '#dcdcdc', level: 8, minRep: 8,
    crewRaces: ['ring-highway', 'industrial-circuit'], crewWinsNeeded: 2,
    race: rv('rival-3', "The Duke's Lap", 'highway', [[640, 450], [640, -600], [-640, -600], [-640, 300]], { opponents: 1, level: [8, 8] }),
    intro: "One does not simply race on the Ring. One is invited. Consider this your invitation.",
    taunt: "My grandfather built half of this expressway. I intend to own the other half.",
    defeat: "Remarkable. The Phantom deserves a driver like you.",
  },
  {
    rank: 2, name: 'Nova Reyes', crew: 'Spire Elite', district: 'Downtown', carId: 'vortex-tempesta', color: '#5a1ad1', level: 9, minRep: 9,
    crewRaces: ['city-cross', 'harbor-meet-sprint', 'canyon-descent'], crewWinsNeeded: 2,
    race: rv('rival-2', 'Coast to Spire', 'sprint', [[-80, -560], [0, 0], [600, 300], [1100, 700]], { level: [8, 9] }),
    intro: "Everyone on the list is scared of me, except GHOST. Beat me and GHOST will find you. Coast to coast, tonight.",
    taunt: "Number two. Not for long, but for you? Forever.",
    defeat: "Okay. GHOST is going to call you. Good luck, honestly.",
  },
  {
    rank: 1, name: 'GHOST', crew: 'nobody', district: 'everywhere', carId: 'zenith-eclipse', color: '#0a0a0c', level: 10, minRep: 10,
    crewRaces: [], crewWinsNeeded: 0,
    race: rv('rival-1', 'The GHOST Run', 'sprint', [[-900, 150], [-1150, -650], [-200, -250], [640, -600], [800, 350], [400, 720], [-380, 720]], { opponents: 1, level: [10, 10], night: true, payoutMult: 4 }),
    intro: "Midnight. West side, past the harbor. Come alone. — G",
    taunt: "...",
    defeat: "You see me now. The city is yours.",
  },
];

export const RIVAL_BY_RACE: Record<string, Rival> = Object.fromEntries(RIVALS.map((r) => [r.race.id, r]));
