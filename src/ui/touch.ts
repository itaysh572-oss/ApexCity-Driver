import type { Action, Input } from '../core/input';

/**
 * On-screen controls for phones and tablets. Shown automatically on touch screens (or with ?touch).
 * Left half: a drag pad that steers (and walks when on foot). Right side: gas, brake, drift, nitro.
 * Top right: get in/out, action, camera, phone, map, pause. Buttons press virtual keys.
 */
export function touchWanted(params: URLSearchParams, setting: 'auto' | 'on' | 'off' = 'auto'): boolean {
  if (params.has('touch')) return params.get('touch') !== '0';
  if (setting !== 'auto') return setting === 'on';
  try {
    return matchMedia('(pointer: coarse)').matches && 'ontouchstart' in window;
  } catch {
    return false;
  }
}

export class TouchControls {
  root: HTMLDivElement;
  private padId: number | null = null;
  private padX = 0;
  private padY = 0;
  private knob: HTMLDivElement;

  constructor(
    parent: HTMLElement,
    private input: Input,
  ) {
    document.body.classList.add('touch');
    this.root = document.createElement('div');
    this.root.className = 'touch-ui';
    this.root.innerHTML = `
      <div class="t-pad"><div class="t-knob"></div><span>STEER</span></div>
      <div class="t-pedals">
        <button class="t-btn t-nitro" data-action="boost">NITRO</button>
        <button class="t-btn t-drift" data-action="handbrake">DRIFT</button>
        <button class="t-btn t-brake" data-action="down">BRAKE</button>
        <button class="t-btn t-gas" data-action="up">GAS</button>
      </div>
      <div class="t-top">
        <button class="t-small" data-action="enterExit" title="Get in / out">F</button>
        <button class="t-small" data-action="interact" title="Action">E</button>
        <button class="t-small" data-action="camera" title="Camera">CAM</button>
        <button class="t-small" data-action="horn" title="Horn / challenge">H</button>
        <button class="t-small" data-action="phone" title="Phone">✉</button>
        <button class="t-small" data-action="map" title="Map">MAP</button>
        <button class="t-small" data-action="pause" title="Pause">II</button>
      </div>`;
    parent.appendChild(this.root);
    this.knob = this.root.querySelector('.t-knob')!;
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-action]')) {
      const action = b.dataset.action as Action;
      // the key is looked up at press time, so rebinding a key in Controls keeps the button working
      let code = '';
      const down = (e: Event) => {
        e.preventDefault();
        b.classList.add('on');
        code = this.input.bindings[action][0] ?? '';
        if (code) this.input.virtualDown(code);
      };
      const up = (e: Event) => {
        e.preventDefault();
        b.classList.remove('on');
        if (code) this.input.virtualUp(code);
      };
      b.addEventListener('touchstart', down, { passive: false });
      b.addEventListener('touchend', up, { passive: false });
      b.addEventListener('touchcancel', up, { passive: false });
      b.addEventListener('mousedown', down);
      b.addEventListener('mouseup', up);
      b.addEventListener('mouseleave', up);
    }
    const pad = this.root.querySelector<HTMLDivElement>('.t-pad')!;
    pad.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        const t = e.changedTouches[0]!;
        this.padId = t.identifier;
        this.padX = t.clientX;
        this.padY = t.clientY;
        this.input.touchStick = { x: 0, y: 0 };
        this.knob.style.left = `${t.clientX - pad.getBoundingClientRect().left}px`;
        this.knob.style.top = `${t.clientY - pad.getBoundingClientRect().top}px`;
        this.knob.classList.add('on');
      },
      { passive: false },
    );
    pad.addEventListener(
      'touchmove',
      (e) => {
        e.preventDefault();
        for (const t of e.changedTouches) {
          if (t.identifier !== this.padId) continue;
          this.input.touchStick = stickFromDrag(t.clientX - this.padX, t.clientY - this.padY, 70);
        }
      },
      { passive: false },
    );
    const end = (e: TouchEvent) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== this.padId) continue;
        this.padId = null;
        this.input.touchStick = null;
        this.knob.classList.remove('on');
      }
    };
    pad.addEventListener('touchend', end);
    pad.addEventListener('touchcancel', end);
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? 'block' : 'none';
  }

  dispose(): void {
    this.input.touchStick = null;
    this.root.remove();
    document.body.classList.remove('touch');
  }
}

/** Finger offset (px) to a stick value in -1..1, with a small dead zone. y is up-positive. */
export function stickFromDrag(dx: number, dy: number, full: number): { x: number; y: number } {
  const f = (v: number) => {
    const a = Math.min(1, Math.abs(v) / full);
    return a < 0.08 ? 0 : Math.sign(v) * ((a - 0.08) / 0.92);
  };
  return { x: f(dx), y: -f(dy) };
}
