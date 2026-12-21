/** Generic full-screen overlay panels (race results, menus, shops). Keyboard: Enter = primary, Esc = close. */
export interface PanelButton {
  label: string;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
}

export class Screens {
  current: HTMLDivElement | null = null;
  /** the game keeps running behind this screen (main menu flyover) */
  live = false;
  closedAt = 0;
  /** pause even during a race (pause menu, map) */
  forcePause = false;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  onOpenChange: ((open: boolean) => void) | null = null;
  constructor(private parent: HTMLElement) {}

  get isOpen(): boolean {
    return !!this.current;
  }

  /** While a key is being rebound, menu keys (arrows, Enter, Esc) don't drive the panel. */
  suspendKeys = false;

  open(html: string, buttons: PanelButton[] = [], opts: { onClose?: () => void; wide?: boolean; side?: boolean; cls?: string; live?: boolean; pause?: boolean } = {}): HTMLDivElement {
    this.close();
    this.suspendKeys = false;
    const ov = document.createElement('div');
    ov.className = 'overlay' + (opts.side ? ' side' : '') + (opts.cls ? ' ' + opts.cls : '');
    this.live = !!opts.live;
    this.forcePause = !!opts.pause;
    const panel = document.createElement('div');
    panel.className = 'panel';
    if (opts.wide) panel.style.minWidth = '760px';
    panel.innerHTML = html;
    const btns = document.createElement('div');
    let sel = Math.max(0, buttons.findIndex((b) => b.primary));
    const els: HTMLButtonElement[] = [];
    buttons.forEach((b, i) => {
      const el = document.createElement('button');
      el.className = 'btn' + (i === sel ? ' sel' : '');
      el.textContent = b.label;
      el.disabled = !!b.disabled;
      el.onclick = () => b.onClick();
      el.onmouseenter = () => {
        sel = i;
        els.forEach((x, k) => x.classList.toggle('sel', k === sel));
      };
      btns.appendChild(el);
      els.push(el);
    });
    panel.appendChild(btns);
    ov.appendChild(panel);
    this.parent.appendChild(ov);
    this.current = ov;
    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.current || this.suspendKeys) return;
      if (e.code === 'ArrowDown' || e.code === 'KeyS') {
        sel = (sel + 1) % Math.max(1, els.length);
        els.forEach((x, k) => x.classList.toggle('sel', k === sel));
        e.preventDefault();
      } else if (e.code === 'ArrowUp' || e.code === 'KeyW') {
        sel = (sel - 1 + els.length) % Math.max(1, els.length);
        els.forEach((x, k) => x.classList.toggle('sel', k === sel));
        e.preventDefault();
      } else if (e.code === 'Enter' || e.code === 'Space') {
        const b = buttons[sel];
        if (b && !b.disabled) b.onClick();
        e.preventDefault();
      } else if (e.code === 'Escape' && opts.onClose) {
        opts.onClose();
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', this.keyHandler);
    this.onOpenChange?.(true);
    return panel;
  }

  close(): void {
    if (this.current) {
      this.current.remove();
      this.current = null;
      this.live = false;
      this.forcePause = false;
      this.closedAt = performance.now();
      this.onOpenChange?.(false);
    }
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
