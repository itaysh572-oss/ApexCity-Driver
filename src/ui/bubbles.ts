import * as THREE from 'three';

/** Short text bubbles above pedestrians and drivers ("Nice ride!", "Slow down, maniac!"). */
export class Bubbles {
  private list: { el: HTMLDivElement; pos: THREE.Vector3; follow?: () => THREE.Vector3; time: number }[] = [];
  private v = new THREE.Vector3();
  constructor(private parent: HTMLElement) {}

  say(text: string, pos: THREE.Vector3, follow?: () => THREE.Vector3, seconds = 2.6): void {
    if (this.list.length > 6) {
      const old = this.list.shift()!;
      old.el.remove();
    }
    const el = document.createElement('div');
    el.className = 'bubble';
    el.textContent = text;
    this.parent.appendChild(el);
    this.list.push({ el, pos: pos.clone(), follow, time: seconds });
  }

  update(dt: number, camera: THREE.Camera): void {
    const W = window.innerWidth;
    const H = window.innerHeight;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const b = this.list[i]!;
      b.time -= dt;
      if (b.time <= 0) {
        b.el.remove();
        this.list.splice(i, 1);
        continue;
      }
      const p = b.follow ? b.follow() : b.pos;
      this.v.set(p.x, p.y + 2.3, p.z).project(camera);
      const dist = camera.position.distanceTo(p);
      if (this.v.z > 1 || dist > 60) {
        b.el.style.display = 'none';
        continue;
      }
      b.el.style.display = '';
      b.el.style.left = ((this.v.x + 1) / 2) * W + 'px';
      b.el.style.top = ((1 - this.v.y) / 2) * H + 'px';
      b.el.style.opacity = String(Math.min(1, b.time * 2));
    }
  }
}
