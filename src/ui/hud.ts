import { clamp, formatMoney } from '../core/math';

/** Driving HUD: tachometer + speed + gear, boost bar, cash/rep, heat stars, objective, toasts. */
export class Hud {
  root: HTMLDivElement;
  private tach: HTMLCanvasElement;
  private tctx: CanvasRenderingContext2D;
  private cashEl: HTMLDivElement;
  private repEl: HTMLDivElement;
  private starsEl: HTMLDivElement;
  private objectiveEl: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private centerEl: HTMLDivElement;
  private comboEl: HTMLDivElement;
  private raceEl: HTMLDivElement;
  private promptEl: HTMLDivElement;
  private radioEl: HTMLDivElement;
  private assistEl: HTMLDivElement;
  private phoneEl: HTMLDivElement;
  private toastTimer = 0;
  private centerTimer = 0;
  private radioTimer = 0;
  units: 'kmh' | 'mph' = 'kmh';

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud';
    this.root.innerHTML = `
      <div class="hud-tl"><div class="hud-cash"></div><div class="hud-rep"></div><div class="hud-stars"></div></div>
      <div class="hud-objective"></div>
      <div class="hud-race"></div>
      <div class="hud-center"></div>
      <div class="hud-combo"></div>
      <div class="hud-prompt"></div>
      <div class="hud-radio"></div>
      <div class="hud-toast"></div>
      <div class="hud-assist"></div>
      <div class="hud-draft">SLIPSTREAM</div>
      <div class="hud-phone"></div>
      <canvas class="hud-tach" width="440" height="440"></canvas>`;
    parent.appendChild(this.root);
    this.tach = this.root.querySelector('.hud-tach')!;
    this.tctx = this.tach.getContext('2d')!;
    this.cashEl = this.root.querySelector('.hud-cash')!;
    this.repEl = this.root.querySelector('.hud-rep')!;
    this.starsEl = this.root.querySelector('.hud-stars')!;
    this.objectiveEl = this.root.querySelector('.hud-objective')!;
    this.toastEl = this.root.querySelector('.hud-toast')!;
    this.centerEl = this.root.querySelector('.hud-center')!;
    this.comboEl = this.root.querySelector('.hud-combo')!;
    this.raceEl = this.root.querySelector('.hud-race')!;
    this.promptEl = this.root.querySelector('.hud-prompt')!;
    this.radioEl = this.root.querySelector('.hud-radio')!;
    this.assistEl = this.root.querySelector('.hud-assist')!;
    this.phoneEl = this.root.querySelector('.hud-phone')!;
    this.draftEl = this.root.querySelector('.hud-draft')!;
  }
  private draftEl: HTMLDivElement;
  private draftOn = false;
  setDraft(on: boolean): void {
    if (on === this.draftOn) return;
    this.draftOn = on;
    this.draftEl.classList.toggle('on', on);
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? '' : 'none';
  }

  setDrivingVisible(v: boolean): void {
    this.tach.style.display = v ? '' : 'none';
  }

  update(dt: number): void {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.classList.remove('show');
    }
    if (this.centerTimer > 0) {
      this.centerTimer -= dt;
      if (this.centerTimer <= 0) this.centerEl.classList.remove('show');
    }
    if (this.radioTimer > 0) {
      this.radioTimer -= dt;
      if (this.radioTimer <= 0) this.radioEl.classList.remove('show');
    }
  }

  private lastStats = '';
  setStats(cash: number, repLevel: number, repProgress: number): void {
    const key = `${cash}|${repLevel}|${(repProgress * 100).toFixed(0)}`;
    if (key === this.lastStats) return;
    this.lastStats = key;
    this.cashEl.textContent = formatMoney(cash);
    this.repEl.innerHTML = `REP ${repLevel}<span class="bar"><i style="width:${(repProgress * 100).toFixed(0)}%"></i></span>`;
  }

  private lastHeat = '';
  setHeat(stars: number, flashing: boolean): void {
    const key = `${stars}|${flashing}`;
    if (key === this.lastHeat) return;
    this.lastHeat = key;
    let s = '';
    for (let i = 0; i < 5; i++) s += `<span class="${i < stars ? 'on' : ''} ${flashing && i < stars ? 'flash' : ''}">★</span>`;
    this.starsEl.innerHTML = stars > 0 ? s : '';
  }

  private lastObjective: string | null = null;
  private lastRace: string | null = null;
  private lastPrompt: string | null = null;
  private lastCombo: string | null = null;

  setObjective(text: string): void {
    if (text === this.lastObjective) return;
    this.lastObjective = text;
    this.objectiveEl.innerHTML = text;
    this.objectiveEl.style.display = text ? 'block' : 'none';
  }

  setRace(html: string): void {
    if (html === this.lastRace) return;
    this.lastRace = html;
    this.raceEl.innerHTML = html;
    this.raceEl.style.display = html ? 'block' : 'none';
  }

  setPrompt(text: string): void {
    if (text === this.lastPrompt) return;
    this.lastPrompt = text;
    this.promptEl.innerHTML = text;
    this.promptEl.style.display = text ? 'block' : 'none';
  }

  /** Unread phone messages badge. */
  setPhoneBadge(unread: number): void {
    const t = unread > 0 ? `✉ ${unread} <kbd>Tab</kbd>` : '';
    if (this.phoneEl.innerHTML !== t) this.phoneEl.innerHTML = t;
  }

  setAssist(text: string): void {
    this.assistEl.textContent = text;
  }

  setCombo(text: string): void {
    if (text === this.lastCombo) return;
    this.lastCombo = text;
    this.comboEl.innerHTML = text;
    this.comboEl.style.opacity = text ? '1' : '0';
  }

  toast(text: string, seconds = 3): void {
    this.toastEl.innerHTML = text;
    this.toastEl.classList.add('show');
    this.toastTimer = seconds;
  }

  hideToast(): void {
    this.toastEl.classList.remove('show');
    this.toastTimer = 0;
  }

  center(text: string, seconds = 1.5, cls = ''): void {
    this.centerEl.className = 'hud-center show ' + cls;
    this.centerEl.innerHTML = text;
    this.centerTimer = seconds;
  }

  radio(text: string): void {
    this.radioEl.innerHTML = text;
    this.radioEl.classList.add('show');
    this.radioTimer = 3;
  }

  drawTach(rpm: number, redline: number, speedMs: number, gear: number, boost: number, boostCap: number, boosting: boolean, ev: boolean): void {
    const c = this.tctx;
    const W = 440;
    const cx = 220;
    const cy = 230;
    const R = 170;
    c.clearRect(0, 0, W, W);
    const start = Math.PI * 0.75;
    const sweep = Math.PI * 1.5;
    const maxRpm = Math.ceil((redline * 1.05) / 1000) * 1000;
    // Background ring
    c.lineCap = 'butt';
    c.lineWidth = 16;
    c.strokeStyle = 'rgba(10,12,20,0.55)';
    c.beginPath();
    c.arc(cx, cy, R, start, start + sweep);
    c.stroke();
    // Redline zone
    c.strokeStyle = 'rgba(255,40,80,0.55)';
    c.beginPath();
    c.arc(cx, cy, R, start + sweep * (redline * 0.92) / maxRpm, start + sweep);
    c.stroke();
    // RPM fill
    const t = clamp(rpm / maxRpm, 0, 1);
    const grad = c.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, '#29f0ff');
    grad.addColorStop(0.7, '#b04bff');
    grad.addColorStop(1, '#ff2b6a');
    c.strokeStyle = grad;
    c.lineWidth = 12;
    c.beginPath();
    c.arc(cx, cy, R, start, start + sweep * t);
    c.stroke();
    // Ticks and labels
    c.fillStyle = 'rgba(255,255,255,0.75)';
    c.font = '600 20px Rajdhani, system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const step = maxRpm > 12000 ? 2000 : 1000;
    for (let r = 0; r <= maxRpm; r += step) {
      const a = start + sweep * (r / maxRpm);
      c.strokeStyle = 'rgba(255,255,255,0.6)';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(cx + Math.cos(a) * (R - 22), cy + Math.sin(a) * (R - 22));
      c.lineTo(cx + Math.cos(a) * (R - 10), cy + Math.sin(a) * (R - 10));
      c.stroke();
      c.fillText(String(r / 1000), cx + Math.cos(a) * (R - 42), cy + Math.sin(a) * (R - 42));
    }
    // Needle
    const na = start + sweep * t;
    c.strokeStyle = '#ffffff';
    c.lineWidth = 4;
    c.shadowColor = '#29f0ff';
    c.shadowBlur = 12;
    c.beginPath();
    c.moveTo(cx + Math.cos(na) * 30, cy + Math.sin(na) * 30);
    c.lineTo(cx + Math.cos(na) * (R - 14), cy + Math.sin(na) * (R - 14));
    c.stroke();
    c.shadowBlur = 0;
    // Speed
    const spd = this.units === 'kmh' ? Math.abs(speedMs) * 3.6 : Math.abs(speedMs) * 2.237;
    c.fillStyle = '#fff';
    c.font = '700 84px Rajdhani, system-ui, sans-serif';
    c.fillText(String(Math.round(spd)), cx, cy + 6);
    c.font = '600 20px Rajdhani, system-ui, sans-serif';
    c.fillStyle = 'rgba(255,255,255,0.6)';
    c.fillText(this.units === 'kmh' ? 'KM/H' : 'MPH', cx, cy + 56);
    // Gear
    const g = ev ? 'E' : gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear);
    c.font = '700 38px Rajdhani, system-ui, sans-serif';
    c.fillStyle = rpm > redline * 0.92 && !ev ? '#ff2b6a' : '#29f0ff';
    c.fillText(g, cx, cy - 62);
    // Boost bar
    const bw = 220;
    const bx = cx - bw / 2;
    const by = cy + 100;
    c.fillStyle = 'rgba(10,12,20,0.6)';
    c.fillRect(bx, by, bw, 12);
    const bt = clamp(boost / boostCap, 0, 1);
    const bg = c.createLinearGradient(bx, 0, bx + bw, 0);
    bg.addColorStop(0, '#ff8a00');
    bg.addColorStop(1, boosting ? '#ffffff' : '#ffd000');
    c.fillStyle = bg;
    c.fillRect(bx, by, bw * bt, 12);
    c.font = '600 15px Rajdhani, system-ui, sans-serif';
    c.fillStyle = 'rgba(255,255,255,0.7)';
    c.fillText('NITRO', cx, by + 28);
  }
}
