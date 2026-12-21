import type { Game } from '../game';
import { RACE_BY_ID } from '../data/races';

/**
 * First-time hints from Dex the mechanic, shown as the HUD objective. Each step has a goal check;
 * the step index lives in the save so it survives reloads. Skippable in Settings.
 */
interface Step {
  text: string;
  enter?: (g: Game) => void;
  done: (g: Game) => boolean;
}

const STEPS: Step[] = [
  {
    text: 'Dex: Welcome to Apex City. Hold <kbd class="key">W</kbd> to drive, <kbd class="key">A</kbd>/<kbd class="key">D</kbd> to steer, <kbd class="key">S</kbd> to brake. Get her up to 60 km/h.',
    done: (g) => g.mode === 'car' && g.player.vehicle.kmh >= 60,
  },
  {
    text: "Dex: Not bad. Come see me at my garage by the harbor, the yellow square on the map. I've set your GPS.",
    enter: (g) => {
      const poi = g.city?.data.pois.find((p) => p.kind === 'tuning');
      if (poi) g.setWaypoint(poi.x, poi.z);
    },
    done: (g) => {
      const poi = g.city?.data.pois.find((p) => p.kind === 'tuning');
      const p = g.playerFocus();
      return !!poi && Math.hypot(poi.x - p.x, poi.z - p.z) < 35;
    },
  },
  {
    text: 'Dex: Press <kbd class="key">E</kbd> at a shop to go in. Upgrades cost money, so go win some: my Shakedown Run starts at the purple marker. Drive in and press <kbd class="key">E</kbd>.',
    enter: (g) => {
      const ev = RACE_BY_ID['tutorial'];
      const m = g.raceMarkers.find((x) => x.ev === ev);
      if (m) g.setWaypoint(m.x, m.z);
    },
    done: (g) => g.profile.stats.racesWon >= 1,
  },
  {
    text: 'Dex: You can drive! Open your phone with <kbd class="key">Tab</kbd> and look at the Apex List. That is who runs this city.',
    done: (g) => g.phoneOpened,
  },
];

export class Tutorial {
  private t = 0;
  private entered = -1;
  active = false;

  constructor(private game: Game) {}

  begin(): void {
    const tut = this.game.profile.tutorial;
    // returning racers don't need the basics
    if (!tut.done && this.game.profile.stats.racesWon > 0 && tut.step < 3) tut.step = 3;
    this.active = !tut.done;
  }

  update(dt: number): void {
    const g = this.game;
    const tut = g.profile.tutorial;
    if (!this.active || tut.done) {
      if (this.entered >= 0) {
        this.entered = -1;
        g.hud.setObjective('');
      }
      return;
    }
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.3;
    const step = STEPS[tut.step];
    if (!step) {
      tut.done = true;
      g.hud.setObjective('');
      g.save();
      return;
    }
    if (this.entered !== tut.step) {
      this.entered = tut.step;
      step.enter?.(g);
    }
    // police and races own the objective line while they run
    const busy = !!g.race || (g.police?.stars ?? 0) > 0;
    if (!busy) g.hud.setObjective(document.body.classList.contains('touch') ? touchText(step.text) : step.text);
    else if (g.race) g.hud.setObjective('');
    if (step.done(g)) {
      tut.step++;
      g.audio.checkpoint();
      if (tut.step >= STEPS.length) {
        tut.done = true;
        g.hud.setObjective('');
        g.hud.toast("Dex: That's the basics. Call me if you need anything.", 4);
      }
      g.save();
    }
  }
}

/** The same hint for the on-screen controls. */
export function touchText(html: string): string {
  return html
    .replace('Hold <kbd class="key">W</kbd> to drive, <kbd class="key">A</kbd>/<kbd class="key">D</kbd> to steer, <kbd class="key">S</kbd> to brake', 'Hold GAS to drive, drag on the left side to steer, BRAKE to slow down')
    .replace(/<kbd class="key">Tab<\/kbd>/g, 'the ✉ button');
}
