/**
 * Keyboard + gamepad input. Produces an abstract control state each frame.
 * Bindings live in DEFAULT_BINDINGS and can be changed at runtime (key rebinding).
 */
export type Action =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'handbrake'
  | 'boost'
  | 'camera'
  | 'enterExit'
  | 'interact'
  | 'horn'
  | 'reset'
  | 'radio'
  | 'map'
  | 'phone'
  | 'pause'
  | 'lookBack'
  | 'debug'
  | 'shiftUp'
  | 'shiftDown';

export const DEFAULT_BINDINGS: Record<Action, string[]> = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  boost: ['ShiftLeft', 'ShiftRight'],
  camera: ['KeyC'],
  enterExit: ['KeyF'],
  interact: ['KeyE'],
  horn: ['KeyH'],
  reset: ['KeyR'],
  radio: ['KeyQ'],
  map: ['KeyM'],
  phone: ['Tab'],
  pause: ['Escape', 'KeyP'],
  lookBack: ['KeyB'],
  debug: ['F3', 'Backquote'],
  shiftUp: ['KeyX'],
  shiftDown: ['KeyZ'],
};

export interface Controls {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. 1 (right)
  handbrake: boolean;
  boost: boolean;
  moveX: number; // on-foot strafe
  moveY: number; // on-foot forward
  lookBack: boolean;
}

export class Input {
  bindings: Record<Action, string[]> = structuredClone(DEFAULT_BINDINGS);
  private down = new Set<string>();
  private pressedThisFrame = new Set<Action>();
  private gpPrev: boolean[] = [];
  /** When set (bot/autopilot or AI), keyboard is ignored for driving. */
  override: Controls | null = null;
  enabled = true;
  lastDevice: 'keyboard' | 'gamepad' = 'keyboard';
  private listeners: ((code: string) => void)[] = [];

  constructor(target: Window = window) {
    target.addEventListener('keydown', (e) => {
      if (e.code === 'Tab' || e.code === 'F3' || e.code === 'Space') e.preventDefault();
      for (const l of this.listeners) l(e.code);
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (!this.down.has(e.code)) {
        for (const a of Object.keys(this.bindings) as Action[]) {
          if (this.bindings[a].includes(e.code)) this.pressedThisFrame.add(a);
        }
      }
      this.down.add(e.code);
      this.lastDevice = 'keyboard';
    });
    target.addEventListener('keyup', (e) => this.down.delete(e.code));
    target.addEventListener('blur', () => this.down.clear());
  }

  /** Touch steering / on-foot stick: -1..1 on each axis, or null when no finger is down. */
  touchStick: { x: number; y: number } | null = null;

  /** On-screen buttons press virtual keys, so every binding and edge trigger works unchanged. */
  virtualDown(code: string): void {
    if (!this.down.has(code)) {
      for (const a of Object.keys(this.bindings) as Action[]) if (this.bindings[a].includes(code)) this.pressedThisFrame.add(a);
      for (const l of this.listeners) l(code);
    }
    this.down.add(code);
  }
  virtualUp(code: string): void {
    this.down.delete(code);
  }

  onAnyKey(cb: (code: string) => void): () => void {
    this.listeners.push(cb);
    return () => (this.listeners = this.listeners.filter((l) => l !== cb));
  }

  isDown(a: Action): boolean {
    if (!this.enabled) return false;
    return this.bindings[a].some((c) => this.down.has(c));
  }

  /** True once per key press (edge-triggered). Consumed by `endFrame`. */
  pressed(a: Action): boolean {
    return this.enabled && this.pressedThisFrame.has(a);
  }

  private gamepad(): Gamepad | null {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  /** Poll gamepad buttons into edge-triggered actions. Call once per frame before reading. */
  poll(): void {
    const gp = this.gamepad();
    if (!gp) return;
    const map: [number, Action][] = [
      [3, 'enterExit'], // Y
      [2, 'interact'], // X
      [15, 'camera'], // D-pad right
      [9, 'pause'], // Start
      [8, 'map'], // Back/View
      [12, 'radio'], // D-pad up
      [13, 'phone'], // D-pad down
      [10, 'horn'], // L3
      [11, 'reset'], // R3
      [5, 'shiftUp'],
      [4, 'shiftDown'],
    ];
    for (const [idx, action] of map) {
      const b = !!gp.buttons[idx]?.pressed;
      if (b && !this.gpPrev[idx]) {
        this.pressedThisFrame.add(action);
        this.lastDevice = 'gamepad';
      }
      this.gpPrev[idx] = b;
    }
  }

  controls(): Controls {
    if (this.override) return this.override;
    let throttle = this.isDown('up') ? 1 : 0;
    let brake = this.isDown('down') ? 1 : 0;
    let steer = (this.isDown('right') ? 1 : 0) - (this.isDown('left') ? 1 : 0);
    let handbrake = this.isDown('handbrake');
    let boost = this.isDown('boost');
    let moveX = steer;
    let moveY = throttle - brake;
    let lookBack = this.isDown('lookBack');
    if (this.touchStick && this.enabled) {
      steer = Math.abs(this.touchStick.x) > 0.04 ? this.touchStick.x : steer;
      moveX = this.touchStick.x;
      moveY = this.touchStick.y;
    }
    const gp = this.gamepad();
    if (gp && this.enabled) {
      const ax = gp.axes[0] ?? 0;
      const ay = gp.axes[1] ?? 0;
      const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85);
      const rt = gp.buttons[7]?.value ?? 0;
      const lt = gp.buttons[6]?.value ?? 0;
      if (Math.abs(ax) > 0.15 || rt > 0.05 || lt > 0.05) this.lastDevice = 'gamepad';
      throttle = Math.max(throttle, rt);
      brake = Math.max(brake, lt);
      if (Math.abs(dz(ax)) > 0) steer = dz(ax);
      handbrake = handbrake || !!gp.buttons[0]?.pressed;
      // Layout: RT throttle, LT brake, A handbrake, B boost, X interact, Y enter/exit, LB/RB shift.
      boost = boost || !!gp.buttons[1]?.pressed;
      if (Math.abs(dz(ax)) > 0 || Math.abs(dz(ay)) > 0) {
        moveX = dz(ax);
        moveY = -dz(ay);
      }
      lookBack = lookBack || !!gp.buttons[14]?.pressed;
    }
    return { throttle, brake, steer, handbrake, boost, moveX, moveY, lookBack };
  }

  endFrame(): void {
    this.pressedThisFrame.clear();
  }
}
