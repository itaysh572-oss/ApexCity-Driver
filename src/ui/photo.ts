import * as THREE from 'three';
import type { Game } from '../game';

/**
 * Photo mode: the world freezes, the HUD hides, and a free camera orbits the player.
 * Drag or WASD to orbit, wheel or Q/E to zoom, R/F to raise and lower, 1-5 filters, Space saves a PNG, Esc leaves.
 */
const FILTERS = ['none', 'vivid', 'vintage', 'bw', 'noir'] as const;

export function startPhotoMode(game: Game): void {
  if (game.photo) return;
  const focus = game.playerFocus().clone();
  const st = { yaw: game.playerHeading() + Math.PI * 0.8, pitch: 0.25, dist: 9, lift: 0, filter: 0 };
  game.photo = { update: () => {} };
  game.paused = true;
  game.input.enabled = false;
  const hint = document.createElement('div');
  hint.className = 'photohint';
  const draw = () =>
    (hint.innerHTML = `<b>PHOTO MODE</b> · drag / WASD orbit · wheel or Q/E zoom · R/F height · <b>1-5</b> filter: ${FILTERS[st.filter]} · <b>Space</b> save picture · <b>Esc</b> exit`);
  draw();
  game.container.appendChild(hint);
  const keys = new Set<string>();
  const onKey = (e: KeyboardEvent) => {
    if (e.type === 'keyup') return void keys.delete(e.code);
    keys.add(e.code);
    if (e.code === 'Escape') stop();
    if (e.code >= 'Digit1' && e.code <= 'Digit5') {
      st.filter = Number(e.code.slice(5)) - 1;
      game.gfx.filter = FILTERS[st.filter]!;
      draw();
    }
    if (e.code === 'Space') {
      e.preventDefault();
      save();
    }
  };
  let drag: { x: number; y: number } | null = null;
  const md = (e: MouseEvent) => (drag = { x: e.clientX, y: e.clientY });
  const mu = () => (drag = null);
  const mm = (e: MouseEvent) => {
    if (!drag) return;
    st.yaw -= (e.clientX - drag.x) * 0.006;
    st.pitch = Math.max(-0.1, Math.min(1.3, st.pitch + (e.clientY - drag.y) * 0.005));
    drag = { x: e.clientX, y: e.clientY };
  };
  const wh = (e: WheelEvent) => (st.dist = Math.max(3, Math.min(40, st.dist * (e.deltaY > 0 ? 1.1 : 0.9))));
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);
  game.renderer.domElement.addEventListener('mousedown', md);
  window.addEventListener('mouseup', mu);
  window.addEventListener('mousemove', mm);
  game.renderer.domElement.addEventListener('wheel', wh);
  game.hud.setVisible(false);
  const save = () => {
    hint.style.display = 'none';
    game.render(0);
    const url = game.renderer.domElement.toDataURL('image/png');
    hint.style.display = '';
    const a = document.createElement('a');
    a.href = url;
    a.download = `apex-city-${Date.now()}.png`;
    a.click();
    game.hud.toast('Picture saved');
  };
  game.photo.update = (dt: number) => {
    if (keys.has('KeyA')) st.yaw += dt * 1.2;
    if (keys.has('KeyD')) st.yaw -= dt * 1.2;
    if (keys.has('KeyW')) st.pitch = Math.min(1.3, st.pitch + dt * 0.8);
    if (keys.has('KeyS')) st.pitch = Math.max(-0.1, st.pitch - dt * 0.8);
    if (keys.has('KeyQ')) st.dist = Math.max(3, st.dist - dt * 8);
    if (keys.has('KeyE')) st.dist = Math.min(40, st.dist + dt * 8);
    if (keys.has('KeyR')) st.lift += dt * 3;
    if (keys.has('KeyF')) st.lift -= dt * 3;
    const c = Math.cos(st.pitch);
    game.camera.position.set(focus.x + Math.sin(st.yaw) * c * st.dist, focus.y + 1 + st.lift + Math.sin(st.pitch) * st.dist, focus.z + Math.cos(st.yaw) * c * st.dist);
    game.camera.lookAt(new THREE.Vector3(focus.x, focus.y + 0.8 + st.lift, focus.z));
  };
  const stop = () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', onKey);
    game.renderer.domElement.removeEventListener('mousedown', md);
    window.removeEventListener('mouseup', mu);
    window.removeEventListener('mousemove', mm);
    game.renderer.domElement.removeEventListener('wheel', wh);
    hint.remove();
    game.gfx.filter = 'none';
    game.photo = null;
    game.paused = false;
    game.input.enabled = true;
    game.hud.setVisible(true);
    game.rig.snap();
  };
}
