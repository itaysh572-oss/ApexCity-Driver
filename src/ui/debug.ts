import { CARS } from '../data/cars';
import type { WeatherKind } from '../world/environment';

/** F3 debug menu: stats + teleport, spawn car, money, time/weather, rivals, AI debug lines. */
export interface DebugHost {
  stats(): Record<string, string | number>;
  teleport(x: number, z: number): void;
  spawnPlayerCar(id: string): void;
  addMoney(n: number): void;
  addRep(n: number): void;
  setHour(h: number): void;
  setWeather(w: WeatherKind): void;
  setTimeScale(s: number): void;
  jumpToRival(i: number): void;
  toggleAiLines(): void;
  setHeat(stars: number): void;
  startRace(kind: string): void;
  offerJob(kind: string): void;
}

export const TELEPORTS: [string, number, number][] = [
  ['Downtown (The Spire)', 30, 40],
  ['Harbor', -800, 560],
  ['Old Town', -820, -260],
  ['Sunset Beach', 400, 712],
  ['Canyon start', -260, -770],
  ['Canyon viewpoint', 90, -1160],
  ['Airstrip', 920, -200],
  ['Ring Expressway', 640, -100],
  ['Apex Motors', 120, 110],
  ["Dex's Garage", -760, 380],
];

export class DebugMenu {
  root: HTMLDivElement;
  private statsEl: HTMLDivElement;
  visible = false;
  constructor(parent: HTMLElement, host: DebugHost, rivalNames: string[]) {
    this.root = document.createElement('div');
    this.root.className = 'debug hidden';
    const tp = TELEPORTS.map((t, i) => `<button data-tp="${i}">${t[0]}</button>`).join('');
    const cars = CARS.map((c) => `<option value="${c.id}">${c.cls} ${c.brand} ${c.model}</option>`).join('');
    const rivals = rivalNames.map((n, i) => `<button data-rival="${i}">${n}</button>`).join('');
    this.root.innerHTML = `
      <b>APEX CITY DEBUG (F3)</b>
      <div class="dbg-stats"></div>
      <h4>Teleport</h4>${tp}
      <h4>Car</h4><select class="dbg-car">${cars}</select><button class="dbg-spawn">Spawn</button>
      <h4>Money / Rep</h4>
      <button data-money="1000">+$1k</button><button data-money="25000">+$25k</button><button data-money="1000000">+$1M</button>
      <button data-rep="500">+500 rep</button><button data-rep="5000">+5000 rep</button>
      <h4>Time</h4>
      <button data-hour="7">07:00</button><button data-hour="12">12:00</button><button data-hour="18.6">18:36 golden</button><button data-hour="20">20:00 blue</button><button data-hour="23">23:00</button><button data-hour="3">03:00</button>
      <button data-ts="0">freeze</button><button data-ts="1">x1</button><button data-ts="20">x20</button>
      <h4>Weather</h4>
      <button data-w="clear">clear</button><button data-w="cloudy">cloudy</button><button data-w="rain">rain</button><button data-w="fog">fog</button>
      <h4>Heat</h4>
      <button data-heat="0">0★</button><button data-heat="1">1★</button><button data-heat="3">3★</button><button data-heat="5">5★</button>
      <h4>Races</h4>
      <button data-race="sprint">Sprint</button><button data-race="circuit">Circuit</button><button data-race="drag">Drag</button><button data-race="drift">Drift</button><button data-race="touge">Touge</button><button data-race="highway">Highway</button><button data-race="timetrial">Time trial</button>
      <h4>Jobs (text offer, accept with E)</h4>
      <button data-job="courier">Courier</button><button data-job="hotcar">Hot car</button><button data-job="rush">Rush</button><button data-job="taxi">Taxi</button><button data-job="valet">Valet</button>
      <h4>Rivals</h4>${rivals}
      <h4>AI</h4><button class="dbg-ai">toggle AI debug lines</button>`;
    parent.appendChild(this.root);
    this.statsEl = this.root.querySelector('.dbg-stats')!;
    this.root.addEventListener('click', (e) => {
      const b = e.target as HTMLElement;
      if (b.dataset.tp) {
        const t = TELEPORTS[Number(b.dataset.tp)]!;
        host.teleport(t[1], t[2]);
      }
      if (b.dataset.money) host.addMoney(Number(b.dataset.money));
      if (b.dataset.rep) host.addRep(Number(b.dataset.rep));
      if (b.dataset.hour) host.setHour(Number(b.dataset.hour));
      if (b.dataset.ts) host.setTimeScale(Number(b.dataset.ts));
      if (b.dataset.w) host.setWeather(b.dataset.w as WeatherKind);
      if (b.dataset.heat) host.setHeat(Number(b.dataset.heat));
      if (b.dataset.rival) host.jumpToRival(Number(b.dataset.rival));
      if (b.dataset.race) host.startRace(b.dataset.race);
      if (b.dataset.job) host.offerJob(b.dataset.job);
      if (b.classList.contains('dbg-spawn')) host.spawnPlayerCar((this.root.querySelector('.dbg-car') as HTMLSelectElement).value);
      if (b.classList.contains('dbg-ai')) host.toggleAiLines();
      b.blur();
    });
    this.host = host;
  }
  private host: DebugHost;

  toggle(): void {
    this.visible = !this.visible;
    this.root.classList.toggle('hidden', !this.visible);
  }

  update(): void {
    if (!this.visible) return;
    const s = this.host.stats();
    this.statsEl.innerHTML = Object.entries(s)
      .map(([k, v]) => `${k}: <b>${v}</b>`)
      .join('<br>');
  }
}
