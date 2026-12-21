import type { Game } from '../game';
import { DEFAULT_BINDINGS, type Action } from '../core/input';
import { deserialize, newProfile, serialize, storage, type Settings } from '../gameplay/state';
import type { QualityPreset } from '../core/graphics';
import { escapeHtml } from './screens';

/** Main menu, pause menu, full map, settings, controls and credits. */

export function openMainMenu(game: Game): void {
  game.menuMode = true;
  const has = storage.has() && (game.profile.stats.racesEntered > 0 || game.profile.playtime > 30);
  const start = () => {
    game.menuMode = false;
    game.screens.close();
    game.rig.snap();
    game.tutorial?.begin();
  };
  game.screens.open(
    `<div class="title"><h1>APEX<br>CITY</h1><p class="muted">Street racing, ten rivals, one city.</p></div>`,
    [
      ...(has ? [{ label: 'Continue', primary: true, onClick: start }] : []),
      {
        label: has ? 'New game' : 'Start',
        primary: !has,
        onClick: () => {
          if (!has) return start();
          game.screens.open(
            '<h2>START OVER?</h2><p>This deletes your current career: cars, cash and the Apex List.</p>',
            [
              { label: 'Delete and start over', onClick: () => resetAndReload(game) },
              { label: 'Back', primary: true, onClick: () => openMainMenu(game) },
            ],
            { onClose: () => openMainMenu(game) },
          );
        },
      },
      { label: 'Settings', onClick: () => openSettings(game, () => openMainMenu(game)) },
      { label: 'Controls', onClick: () => openControls(game, () => openMainMenu(game)) },
      { label: 'Credits', onClick: () => openCredits(game, () => openMainMenu(game)) },
    ],
    { cls: 'menu', live: true },
  );
}

function resetAndReload(game: Game): void {
  game.suppressSave = true;
  storage.save(newProfile());
  try {
    localStorage.removeItem('apexcity.save');
  } catch {
    /* ignore */
  }
  location.reload();
}

export function openPause(game: Game): void {
  const close = () => game.screens.close();
  game.screens.open(
    `<h2>PAUSED</h2><div class="muted">${escapeHtml(game.districtLabel())} · ${game.clockLabel()}</div>`,
    [
      { label: 'Resume', primary: true, onClick: close },
      { label: 'Map', onClick: () => openMap(game) },
      { label: 'Phone', onClick: () => game.openPhone() },
      { label: 'Photo mode', onClick: () => game.startPhotoMode() },
      { label: 'Settings', onClick: () => openSettings(game, () => openPause(game)) },
      { label: 'Controls', onClick: () => openControls(game, () => openPause(game)) },
      {
        label: 'Save game',
        onClick: () => {
          game.save();
          game.hud.toast('Game saved');
        },
      },
      {
        label: 'Main menu',
        onClick: () => {
          game.save();
          openMainMenu(game);
        },
      },
    ],
    { onClose: close, pause: true },
  );
}

/** Full screen map: drag to pan, wheel to zoom, click to set a GPS waypoint, right click to clear it. */
export function openMap(game: Game): void {
  const map = game.map;
  if (!map) return;
  const panel = game.screens.open(
    `<div class="maphead"><h2>MAP</h2><span class="muted">Click: set GPS · Right click: clear · Drag: move · Wheel: zoom · M/Esc: close</span></div><canvas class="fullmap"></canvas>
     <div class="legend"><span style="color:#7dffa5">■ Safehouse</span><span style="color:#29f0ff">■ Dealer</span><span style="color:#ffd000">■ Tuning</span><span style="color:#ff7a1a">■ Spray</span><span style="color:#ff3355">■ Chop shop</span><span style="color:#d24bff">⚑ Race</span><span style="color:#ff8a1a">★ Rival</span><span style="color:#ff2bd6">★ GPS</span><span style="color:#ffffff">● Landmark</span><span style="color:#4a7dff">● Police</span><span style="color:#ffb000">▲ Crew or rival cruising</span></div>`,
    [{ label: 'Close', primary: true, onClick: () => game.screens.close() }],
    { onClose: () => game.screens.close(), cls: 'mapov', pause: true },
  );
  const cv = panel.querySelector('canvas') as HTMLCanvasElement;
  cv.width = Math.min(1400, window.innerWidth - 80);
  cv.height = Math.min(820, window.innerHeight - 250);
  const ctx = cv.getContext('2d')!;
  const p = game.playerFocus();
  let cx = p.x;
  let cz = p.z;
  let zoom = 0.45;
  let drag: { x: number; y: number; moved: boolean } | null = null;
  const draw = () => {
    if (!cv.isConnected) return;
    cx = Math.max(-1300, Math.min(1300, cx));
    cz = Math.max(-1300, Math.min(1000, cz));
    map.drawFull(ctx, cx, cz, zoom, game.blips(), game.route, { x: game.playerFocus().x, z: game.playerFocus().z, heading: game.playerHeading() });
    requestAnimationFrame(draw);
  };
  draw();
  const pos = (e: MouseEvent) => {
    const r = cv.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * cv.width, y: ((e.clientY - r.top) / r.height) * cv.height };
  };
  cv.addEventListener('mousedown', (e) => (drag = { ...pos(e), moved: false }));
  cv.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const q = pos(e);
    const k = map.metresPerPixel(zoom);
    cx -= (q.x - drag.x) * k;
    cz -= (q.y - drag.y) * k;
    if (Math.abs(q.x - drag.x) + Math.abs(q.y - drag.y) > 3) drag.moved = true;
    drag.x = q.x;
    drag.y = q.y;
  });
  cv.addEventListener('mouseup', (e) => {
    const wasDrag = drag?.moved;
    drag = null;
    if (wasDrag || e.button !== 0) return;
    const q = pos(e);
    const w = map.screenToWorld(q.x, q.y, cv.width, cv.height, cx, cz, zoom);
    game.setWaypoint(w.x, w.z);
  });
  cv.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    game.clearWaypoint();
    game.hud.toast('GPS cleared');
  });
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoom = Math.max(0.25, Math.min(3, zoom * (e.deltaY > 0 ? 0.85 : 1.18)));
  });
  const onKey = (e: KeyboardEvent) => {
    if (!cv.isConnected) return window.removeEventListener('keydown', onKey);
    if (e.code === 'KeyM') {
      window.removeEventListener('keydown', onKey);
      game.screens.close();
    }
  };
  window.addEventListener('keydown', onKey);
}

type Tab = 'gameplay' | 'graphics' | 'audio' | 'save';

export function openSettings(game: Game, back: () => void, tab: Tab = 'gameplay'): void {
  const s = game.profile.settings;
  const tabs = (['gameplay', 'graphics', 'audio', 'save'] as Tab[])
    .map((t) => `<button class="btn small" data-stab="${t}" style="${t === tab ? 'border-color:var(--neon)' : ''}">${t[0]!.toUpperCase() + t.slice(1)}</button>`)
    .join('');
  const sel = (key: string, value: string, opts: [string, string][]) =>
    `<select data-set="${key}">${opts.map(([v, l]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const chk = (key: string, v: boolean) => `<input type="checkbox" data-set="${key}" ${v ? 'checked' : ''}>`;
  const rng = (key: string, v: number, min = 0, max = 1, step = 0.05) => `<input type="range" data-set="${key}" min="${min}" max="${max}" step="${step}" value="${v}">`;
  let body: string;
  if (tab === 'gameplay') {
    body = `
      <div class="row"><span>Handling</span>${sel('assistPreset', s.assistPreset, [['simulation', 'Simulation (no assists)'], ['realistic', 'Realistic (ABS + traction control)'], ['sport', 'Sport (+ steering help)'], ['arcade', 'Arcade (all assists)']])}</div>
      <div class="muted" style="margin:-4px 0 8px">Realistic is how a modern road car feels. Simulation turns every assist off.</div>
      <div class="row"><span>Manual gears (X up, Z down)</span>${chk('manualGears', s.manualGears)}</div>
      <div class="row"><span>Speed units</span>${sel('units', s.units, [['kmh', 'km/h'], ['mph', 'mph']])}</div>
      <div class="row"><span>On-screen touch controls</span>${sel('touchControls', s.touchControls, [['auto', 'Auto (touch screens)'], ['on', 'On'], ['off', 'Off']])}</div>
      <div class="row"><span>Day length (minutes)</span>${rng('dayLengthMinutes', s.dayLengthMinutes, 8, 60, 2)}<b data-val="dayLengthMinutes">${s.dayLengthMinutes}</b></div>
      <div class="row"><span>Tutorial hints from Dex</span>${chk('tutorialHints', !game.profile.tutorial.done)}</div>`;
  } else if (tab === 'graphics') {
    body = `
      <div class="row"><span>Quality</span>${sel('graphics', s.graphics, [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']])}</div>
      <div class="row"><span>Traffic density</span>${rng('trafficDensity', s.trafficDensity ?? game.gfx.settings.trafficDensity, 0, 1.5, 0.1)}</div>
      <div class="row"><span>Speed blur at high speed</span>${chk('speedBlur', s.speedBlur)}</div>
      <div class="row"><span>Show FPS</span>${chk('showFps', s.showFps)}</div>
      <div class="muted">Auto picks a level from your graphics card. Lower it if the game stutters.</div>`;
  } else if (tab === 'audio') {
    body = `
      <div class="row"><span>Master</span>${rng('masterVolume', s.masterVolume)}</div>
      <div class="row"><span>Radio</span>${rng('musicVolume', s.musicVolume)}</div>
      <div class="row"><span>Effects and engine</span>${rng('sfxVolume', s.sfxVolume)}</div>
      <div class="muted">Q changes the radio station while driving.</div>`;
  } else {
    body = `
      <p>Your career saves automatically in this browser. Export it to keep a backup or move it to another computer.</p>
      <div class="row"><button class="btn small" data-act="export">Export save file</button><label class="btn small">Import save file<input type="file" accept=".json,application/json" data-act="import" style="display:none"></label></div>
      <div class="row" style="margin-top:14px"><button class="btn small" data-act="reset" style="border-color:#ff3355">Delete career</button></div>`;
  }
  const panel = game.screens.open(`<h2>SETTINGS</h2><div class="tabs" style="margin-bottom:12px">${tabs}</div><div class="settings">${body}</div>`, [{ label: 'Back', primary: true, onClick: back }], { onClose: back, cls: game.menuMode ? 'menu' : '', live: game.menuMode });
  panel.querySelectorAll('[data-stab]').forEach((el) => el.addEventListener('click', () => openSettings(game, back, (el as HTMLElement).dataset.stab as Tab)));
  panel.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-set]').forEach((el) => {
    el.addEventListener(el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range' ? 'input' : 'change', () => {
      const key = el.dataset.set!;
      const v = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el instanceof HTMLInputElement && el.type === 'range' ? Number(el.value) : el.value;
      if (key === 'tutorialHints') {
        game.profile.tutorial.done = !v;
        if (v) game.profile.tutorial.step = 0;
      } else (s as unknown as Record<string, unknown>)[key] = v;
      const out = panel.querySelector(`[data-val="${key}"]`);
      if (out) out.textContent = String(v);
      applySettings(game, key as keyof Settings);
      game.save();
    });
  });
  panel.querySelector('[data-act="export"]')?.addEventListener('click', () => {
    game.save();
    const blob = new Blob([serialize(game.profile)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `apex-city-save-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  panel.querySelector('[data-act="import"]')?.addEventListener('change', async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const p = deserialize(await f.text());
      game.suppressSave = true;
      storage.save(p);
      location.reload();
    } catch (err) {
      game.hud.toast(`That file is not an Apex City save (${escapeHtml(String((err as Error).message ?? err))})`, 5);
    }
  });
  panel.querySelector('[data-act="reset"]')?.addEventListener('click', () =>
    game.screens.open('<h2>DELETE CAREER?</h2><p>Cars, cash, REP and the Apex List will be gone. This cannot be undone.</p>', [
      { label: 'Delete', onClick: () => resetAndReload(game) },
      { label: 'Keep it', primary: true, onClick: () => openSettings(game, back, 'save') },
    ]),
  );
}

export function applySettings(game: Game, key: keyof Settings): void {
  const s = game.profile.settings;
  if (key === 'assistPreset' || key === 'manualGears' || key === 'units') game.applyAssists();
  if (key === 'masterVolume' || key === 'musicVolume' || key === 'sfxVolume') game.applyVolumes();
  if (key === 'dayLengthMinutes') game.env.dayLengthMinutes = s.dayLengthMinutes;
  if (key === 'graphics') {
    game.gfx.dynamic = s.graphics === 'auto';
    game.gfx.dynScale = 1;
    game.gfx.setPreset(s.graphics === 'auto' ? game.autoQuality() : (s.graphics as QualityPreset));
  }
  if (key === 'trafficDensity' && game.traffic && s.trafficDensity !== null) game.traffic.density = s.trafficDensity;
  if (key === 'showFps') game.setFpsVisible(s.showFps);
  if (key === 'touchControls') game.applyTouch();
}

const LABELS: Record<Action, string> = {
  up: 'Throttle / walk forward',
  down: 'Brake / reverse',
  left: 'Steer left',
  right: 'Steer right',
  handbrake: 'Handbrake / jump',
  boost: 'Nitro / sprint',
  camera: 'Change camera',
  enterExit: 'Enter / exit / steal car',
  interact: 'Interact (shops, races)',
  horn: 'Horn',
  reset: 'Reset car to road',
  radio: 'Next radio station',
  map: 'Map',
  phone: 'Phone',
  pause: 'Pause',
  lookBack: 'Look back',
  debug: 'Debug menu',
  shiftUp: 'Shift up (manual)',
  shiftDown: 'Shift down (manual)',
};

const PAD: Partial<Record<Action, string>> = {
  up: 'RT',
  down: 'LT',
  left: 'Left stick',
  right: 'Left stick',
  handbrake: 'A',
  boost: 'B',
  enterExit: 'Y',
  interact: 'X',
  camera: 'D-pad right',
  lookBack: 'D-pad left',
  radio: 'D-pad up',
  phone: 'D-pad down',
  map: 'View',
  pause: 'Menu',
  shiftUp: 'RB',
  shiftDown: 'LB',
  horn: 'L3',
  reset: 'R3',
};

const keyName = (code: string) => code.replace(/^Key/, '').replace(/^Digit/, '').replace('ShiftLeft', 'Shift').replace('ShiftRight', 'R-Shift').replace('Backquote', '`').replace('Arrow', '');

export function openControls(game: Game, back: () => void): void {
  const b = game.input.bindings;
  const rows = (Object.keys(LABELS) as Action[])
    .map((a) => `<tr><td>${LABELS[a]}</td><td><button class="keybtn" data-bind="${a}" title="Click, then press a key">${b[a].map((k) => `<kbd class="key">${keyName(k)}</kbd>`).join(' ')}</button></td><td class="muted">${PAD[a] ?? ''}</td></tr>`)
    .join('');
  const panel = game.screens.open(
    `<h2>CONTROLS</h2><p class="muted" style="margin-top:-6px">Click a key to change it, then press the new key.</p><table class="controls"><tr><th></th><th>Keyboard</th><th>Gamepad</th></tr>${rows}</table><p class="muted">On foot: WASD to walk, mouse to look, Shift to sprint, F near a car to get in.</p>`,
    [
      {
        label: 'Reset keys',
        onClick: () => {
          game.profile.settings.bindings = {};
          applyBindings(game);
          game.save();
          openControls(game, back);
        },
      },
      { label: 'Back', primary: true, onClick: back },
    ],
    {
      onClose: back,
      cls: game.menuMode ? 'menu' : '',
      live: game.menuMode,
    },
  );
  panel?.querySelectorAll<HTMLButtonElement>('[data-bind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a = btn.dataset.bind as Action;
      btn.innerHTML = '<span class="muted">press a key...</span>';
      game.screens.suspendKeys = true;
      const off = game.input.onAnyKey((code) => {
        off();
        if (code === 'Escape' && a !== 'pause') {
          setTimeout(() => openControls(game, back), 0);
          return;
        }
        // a key can only do one thing: take it away from any other action first
        for (const other of Object.keys(game.input.bindings) as Action[]) {
          if (other !== a && game.input.bindings[other].includes(code)) {
            game.profile.settings.bindings[other] = game.input.bindings[other].filter((k) => k !== code);
          }
        }
        game.profile.settings.bindings[a] = [code];
        applyBindings(game);
        game.save();
        setTimeout(() => openControls(game, back), 0);
      });
    });
  });
}

/** Defaults plus the player's changes. */
export function applyBindings(game: Game): void {
  const custom = game.profile.settings.bindings ?? {};
  for (const a of Object.keys(DEFAULT_BINDINGS) as Action[]) game.input.bindings[a] = custom[a] ? [...custom[a]!] : [...DEFAULT_BINDINGS[a]];
}

export function openCredits(game: Game, back: () => void): void {
  game.screens.open(
    `<h2>CREDITS</h2>
     <p>Apex City is an original game. Every car, brand, person, song and place in it is fictional.</p>
     <p>Built with Three.js, postprocessing and Rapier physics (MIT / Apache-2.0 licences). All models, textures, music and sound are generated in code, no third-party assets.</p>
     <p class="muted">Made overnight with Claude.</p>`,
    [{ label: 'Back', primary: true, onClick: back }],
    { onClose: back, cls: 'menu', live: true },
  );
}
