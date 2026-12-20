import * as THREE from 'three';
import { formatMoney } from '../core/math';
import { BALANCE } from '../data/balance';
import { CARS, getCar, type CarClass, type CarDef } from '../data/cars';
import {
  buyCar,
  buyGarageSlot,
  buyUpgrade,
  carValue,
  chopValue,
  CLASS_REP,
  cleanPapers,
  dealerUnlocked,
  garageSlotCost,
  papersFee,
  repair,
  repairCost,
  sellCar,
  releaseImpound,
} from '../gameplay/economy';
import type { OwnedCar } from '../gameplay/state';
import type { Game } from '../game';
import { createCarVisual, type PaintFinish } from '../vehicles/carGenerator';
import { applyUpgrades, computePI, piClass, statBars, UPGRADES, upgradeCost, type StatBars, type UpgradeKey } from '../vehicles/upgrades';
import { escapeHtml } from './screens';

/** Dealership, garage, tuning shop, spray shop and chop shop screens. */
const CLASS_COLORS: Record<CarClass, string> = { D: '#7a8a9a', C: '#3ab86a', B: '#2a8ad8', A: '#b04bff', S: '#ff7a1a', X: '#ff2b6a' };

export function classBadge(def: CarDef, pi = computePI(def)): string {
  const c = piClass(pi);
  return `<span style="background:${CLASS_COLORS[c]};padding:1px 8px;border-radius:4px;font-weight:700">${c} ${pi}</span>`;
}

export function statBlock(now: StatBars, after?: StatBars): string {
  const row = (label: string, k: keyof StatBars) => {
    const a = now[k] * 10;
    const b = after ? after[k] * 10 : a;
    return `<div class="stat"><span>${label}</span><span class="bar">${b > a ? `<u style="width:${b}%"></u>` : ''}<i style="width:${Math.min(a, b)}%"></i></span><span>${(after ? after[k] : now[k]).toFixed(1)}</span></div>`;
  };
  return row('Top speed', 'speed') + row('Acceleration', 'accel') + row('Handling', 'handling') + row('Braking', 'braking');
}

function carName(def: CarDef): string {
  return `${escapeHtml(def.brand)} <b>${escapeHtml(def.model)}</b>`;
}

/** Turntable preview: a car on the shop lot with an orbiting camera. */
export class Showroom {
  visual: THREE.Group | null = null;
  angle = 0;
  constructor(private game: Game) {}
  show(def: CarDef, color: string, at: { x: number; z: number; y: number }): void {
    this.hide();
    const v = createCarVisual(def, { color });
    for (const w of v.wheels) w.position.y = 0;
    v.root.position.set(at.x, at.y + def.body.wheelRadius + 0.15, at.z);
    this.game.scene.add(v.root);
    this.visual = v.root;
    this.game.showroomUpdate = (dt) => {
      this.angle += dt * 0.4;
      if (!this.visual) return;
      this.visual.rotation.y = this.angle;
      const r = def.body.length * 1.15 + 3;
      this.game.freeCam = {
        pos: new THREE.Vector3(at.x + Math.sin(0.6) * r, at.y + 2.2, at.z + Math.cos(0.6) * r),
        look: new THREE.Vector3(at.x, at.y + 0.8, at.z),
      };
    };
  }
  hide(): void {
    if (this.visual) this.game.scene.remove(this.visual);
    this.visual = null;
    this.game.showroomUpdate = null;
    this.game.freeCam = null;
  }
}

export function openDealer(game: Game, at: { x: number; z: number; y: number }): void {
  const p = game.profile;
  const show = new Showroom(game);
  const forSale = CARS.filter((c) => c.price > 0 && !c.tags.includes('police')).sort((a, b) => a.price - b.price);
  let idx = 0;
  let colorIdx = 0;
  const render = () => {
    const def = forSale[idx]!;
    const color = def.colors[colorIdx % def.colors.length]!;
    show.show(def, color, at);
    const spec = applyUpgrades(def);
    const unlocked = dealerUnlocked(p, def);
    const swatches = def.colors.map((c, i) => `<span data-color="${i}" style="display:inline-block;width:26px;height:26px;border-radius:50%;background:${c};margin:3px;border:2px solid ${i === colorIdx % def.colors.length ? '#fff' : '#333'};cursor:pointer"></span>`).join('');
    const panel = game.screens.open(
      `<h2>APEX MOTORS</h2>
       <div class="row"><span>${carName(def)}</span>${classBadge(def)}</div>
       <div class="muted">${def.drive} · ${Math.round((spec.peakTorque * spec.redline) / 9549 / 1.6)} hp approx · ${def.mass} kg · ${def.tags.filter((t) => t !== 'traffic' && t !== 'starter').join(', ')}</div>
       ${statBlock(statBars(spec))}
       <div class="row"><span>Price</span><b style="font-size:26px">${formatMoney(def.price)}</b></div>
       <div>${swatches}</div>
       <div class="muted">${unlocked ? '' : `Locked: requires REP ${CLASS_REP[def.cls]}`} · Cash ${formatMoney(p.cash)} · Garage ${p.garage.length}/${p.garageSlots}</div>
       <div class="muted" style="margin-top:6px">← / → browse (${idx + 1}/${forSale.length})</div>`,
      [
        { label: '◀ Previous', onClick: () => ((idx = (idx - 1 + forSale.length) % forSale.length), (colorIdx = 0), render()) },
        { label: 'Next ▶', primary: true, onClick: () => ((idx = (idx + 1) % forSale.length), (colorIdx = 0), render()) },
        {
          label: `Buy for ${formatMoney(def.price)}`,
          disabled: !unlocked || p.cash < def.price,
          onClick: () => {
            const r = buyCar(p, def, color);
            if (!r.ok) return game.hud.toast(r.reason!);
            show.hide();
            game.screens.close();
            game.respawnPlayerCar(r.car!);
            game.hud.toast(`You bought the ${def.brand} ${def.model}!`);
            game.save();
          },
        },
        { label: 'Test drive (60 s)', disabled: !unlocked, onClick: () => (show.hide(), game.screens.close(), game.testDrive(def, color)) },
        { label: 'Leave', onClick: () => (show.hide(), game.screens.close()) },
      ],
      { onClose: () => (show.hide(), game.screens.close()), side: true },
    );
    panel.querySelectorAll('[data-color]').forEach((el) =>
      el.addEventListener('click', () => {
        colorIdx = Number((el as HTMLElement).dataset.color);
        render();
      }),
    );
  };
  render();
}

export function openGarage(game: Game): void {
  const p = game.profile;
  const cur = game.player.owned;
  const rows = p.garage
    .map((c) => {
      const def = getCar(c.id);
      const pi = computePI(applyUpgrades(def, c.upgrades, c.tuning));
      const here = c.uid === cur?.uid;
      return `<div class="row" style="border-bottom:1px solid #222;padding:4px 0">
        <span><span style="display:inline-block;width:14px;height:14px;background:${c.color};border-radius:3px"></span> ${carName(def)} ${here ? '<span class="muted">(driving)</span>' : ''}${c.impounded ? ' <span style="color:#ff3355">IMPOUNDED</span>' : ''}</span>
        <span>${classBadge(def, pi)} <span class="muted">dmg ${Math.round(c.damage)}%</span>
        ${c.impounded ? `<button class="btn small" data-release="${c.uid}">Release ${formatMoney(BALANCE.impoundFee)}</button>` : here ? '' : `<button class="btn small" data-drive="${c.uid}">Drive</button>`}
        <button class="btn small" data-sell="${c.uid}">Sell ${formatMoney(carValue(c) * BALANCE.sellFraction)}</button></span></div>`;
    })
    .join('');
  const stolen = cur && cur.stolen && !p.garage.includes(cur);
  const buttons = [
    ...(stolen ? [{ label: `Clean the papers and keep it (${formatMoney(papersFee(cur!))})`, primary: true, onClick: () => doClean() }] : []),
    ...(cur && p.garage.includes(cur) && repairCost(cur) > 0 ? [{ label: `Repair current car (${formatMoney(repairCost(cur))})`, onClick: () => doRepair() }] : []),
    { label: `Buy a garage slot (${formatMoney(garageSlotCost(p))})`, onClick: () => doSlot() },
    { label: 'Leave', primary: !stolen, onClick: () => game.screens.close() },
  ];
  const doClean = () => {
    const r = cleanPapers(p, cur!);
    game.hud.toast(r.ok ? 'Papers cleaned. The car is yours.' : r.reason!);
    game.save();
    openGarage(game);
  };
  const doRepair = () => {
    const r = repair(p, cur!);
    if (r.ok) game.player.vehicle.damage = 0;
    game.hud.toast(r.ok ? 'Repaired' : r.reason!);
    game.save();
    openGarage(game);
  };
  const doSlot = () => {
    const r = buyGarageSlot(p);
    game.hud.toast(r.ok ? 'Garage slot added' : r.reason!);
    game.save();
    openGarage(game);
  };
  const panel = game.screens.open(`<h2>GARAGE</h2><div class="muted">Cash ${formatMoney(p.cash)} · Slots ${p.garage.length}/${p.garageSlots}</div>${rows}`, buttons, { onClose: () => game.screens.close(), wide: true });
  panel.querySelectorAll('[data-drive]').forEach((el) =>
    el.addEventListener('click', () => {
      const car = p.garage.find((c) => c.uid === (el as HTMLElement).dataset.drive)!;
      p.currentCar = car.uid;
      game.respawnPlayerCar(car);
      game.save();
      game.screens.close();
    }),
  );
  panel.querySelectorAll('[data-release]').forEach((el) =>
    el.addEventListener('click', () => {
      const r = releaseImpound(p, (el as HTMLElement).dataset.release!);
      game.hud.toast(r.ok ? 'Released from the impound' : r.reason!);
      game.save();
      openGarage(game);
    }),
  );
  panel.querySelectorAll('[data-sell]').forEach((el) =>
    el.addEventListener('click', () => {
      const uid = (el as HTMLElement).dataset.sell!;
      const driving = uid === cur?.uid;
      const r = sellCar(p, uid);
      if (!r.ok) return game.hud.toast(r.reason!);
      game.hud.toast(`Sold for ${formatMoney(r.cash!)}`);
      if (driving) game.respawnPlayerCar(p.garage.find((c) => c.uid === p.currentCar)!);
      game.save();
      openGarage(game);
    }),
  );
}

const PAINTS = ['#e8e8e8', '#111111', '#c4251c', '#f2c21b', '#2a62c8', '#29f0ff', '#ff2b6a', '#7ad21a', '#ff7a1a', '#5a1ad1', '#6a7a86', '#d8b878'];
const FINISHES: PaintFinish[] = ['gloss', 'metallic', 'matte', 'pearl', 'chrome'];
const GLOWS = [null, '#29f0ff', '#ff2b6a', '#7dff5a', '#b04bff', '#ffd000'];

export function openTuning(game: Game, tab: 'performance' | 'tune' | 'visual' = 'performance'): void {
  const p = game.profile;
  const car = game.player.owned;
  if (!car || !p.garage.includes(car)) {
    game.screens.open(`<h2>DEX'S GARAGE</h2><p>"I only work on cars with clean papers, friend. Get this one cleaned at a garage first."</p>`, [{ label: 'Leave', primary: true, onClick: () => game.screens.close() }], { onClose: () => game.screens.close() });
    return;
  }
  const def = getCar(car.id);
  const spec = applyUpgrades(def, car.upgrades, car.tuning);
  const pi = computePI(spec);
  const tabs = `<div style="margin-bottom:10px">${(['performance', 'tune', 'visual'] as const).map((t) => `<button class="btn small" data-tab="${t}" style="${t === tab ? 'border-color:var(--neon)' : ''}">${t.toUpperCase()}</button>`).join('')}</div>`;
  let body: string;
  if (tab === 'performance') {
    body = UPGRADES.map((u) => {
      const lv = car.upgrades[u.key] ?? 0;
      const btns = u.levels
        .map((name, l) => {
          if (l === 0 && u.key !== 'tires') return '';
          const cost = l === 0 ? 0 : upgradeCost(def, u.key, l);
          const owned = l === lv;
          const ok = u.key === 'tires' || l === lv + 1;
          return `<button class="btn small" data-up="${u.key}:${l}" ${owned || !ok ? 'disabled' : ''} title="${name}">${name}${owned ? ' ✓' : ` ${formatMoney(cost)}`}</button>`;
        })
        .join('');
      return `<div class="row" style="border-bottom:1px solid #222"><span>${u.name}</span><span>${btns}</span></div>`;
    }).join('');
  } else if (tab === 'tune') {
    const sl = (k: keyof typeof car.tuning, label: string, left: string, right: string) =>
      `<div class="row"><span>${label}</span><span class="muted">${left}</span><input type="range" min="0" max="1" step="0.05" value="${car.tuning[k]}" data-tune="${k}"><span class="muted">${right}</span></div>`;
    body = sl('rideHeight', 'Ride height', 'Low', 'High') + sl('brakeBias', 'Brake bias', 'Rear', 'Front') + sl('gripBalance', 'Grip vs drift', 'Drift', 'Grip') + sl('finalDrive', 'Final drive', 'Accel', 'Top speed');
  } else {
    body = `<div>Paint: ${PAINTS.map((c) => `<span data-paint="${c}" style="display:inline-block;width:26px;height:26px;border-radius:50%;background:${c};margin:3px;border:2px solid ${c === car.color ? '#fff' : '#333'};cursor:pointer"></span>`).join('')}</div>
      <div>Finish: ${FINISHES.map((f) => `<button class="btn small" data-finish="${f}" style="${f === car.finish ? 'border-color:var(--neon)' : ''}">${f}</button>`).join('')} <span class="muted">${formatMoney(300)}</span></div>
      <div>Rims: <button class="btn small" data-rims="0">Chrome</button><button class="btn small" data-rims="1">Dark</button> <span class="muted">${formatMoney(400)}</span></div>
      <div>Underglow: ${GLOWS.map((g, i) => `<button class="btn small" data-glow="${i}" style="color:${g ?? '#fff'}">${g ? '●' : 'None'}</button>`).join('')} <span class="muted">${formatMoney(800)}</span></div>
      <div class="row"><span>Plate</span><input data-plate maxlength="8" value="${escapeHtml(car.plate)}" style="font-family:var(--font);font-size:18px;width:160px;background:#111;color:#fff;border:1px solid #444;padding:4px"></div>`;
  }
  const panel = game.screens.open(
    `<h2>DEX'S GARAGE</h2><div class="row"><span>${carName(def)}</span>${classBadge(def, pi)}</div>${statBlock(statBars(spec))}${tabs}${body}<div class="muted" style="margin-top:8px">Cash ${formatMoney(p.cash)}</div>`,
    [{ label: 'Done', primary: true, onClick: () => (game.screens.close(), game.respawnPlayerCar(car), game.save()) }],
    { onClose: () => (game.screens.close(), game.respawnPlayerCar(car), game.save()), side: true },
  );
  panel.querySelectorAll('[data-tab]').forEach((el) => el.addEventListener('click', () => openTuning(game, (el as HTMLElement).dataset.tab as typeof tab)));
  panel.querySelectorAll('[data-up]').forEach((el) => {
    const [key, lvS] = (el as HTMLElement).dataset.up!.split(':');
    const lv = Number(lvS);
    el.addEventListener('mouseenter', () => {
      const after = applyUpgrades(def, { ...car.upgrades, [key!]: lv }, car.tuning);
      panel.querySelector('.stat')!.parentElement!.querySelectorAll('.stat').forEach((s) => s.remove());
      const holder = document.createElement('div');
      holder.innerHTML = statBlock(statBars(spec), statBars(after)) + `<div class="muted">PI ${pi} → ${computePI(after)}</div>`;
      panel.querySelector('.row')!.after(holder);
    });
    el.addEventListener('click', () => {
      const r = buyUpgrade(p, car, key as UpgradeKey, lv);
      game.hud.toast(r.ok ? `Installed: ${UPGRADES.find((u) => u.key === key)!.levels[lv]}` : r.reason!);
      openTuning(game, 'performance');
    });
  });
  panel.querySelectorAll('[data-tune]').forEach((el) =>
    el.addEventListener('change', () => {
      const k = (el as HTMLInputElement).dataset.tune as keyof typeof car.tuning;
      car.tuning = { ...car.tuning, [k]: Number((el as HTMLInputElement).value) };
    }),
  );
  const pay = (n: number) => {
    if (p.cash < n) {
      game.hud.toast('Not enough cash');
      return false;
    }
    p.cash -= n;
    return true;
  };
  panel.querySelectorAll('[data-paint]').forEach((el) => el.addEventListener('click', () => pay(300) && ((car.color = (el as HTMLElement).dataset.paint!), game.respawnPlayerCar(car), openTuning(game, 'visual'))));
  panel.querySelectorAll('[data-finish]').forEach((el) => el.addEventListener('click', () => pay(300) && ((car.finish = (el as HTMLElement).dataset.finish as PaintFinish), game.respawnPlayerCar(car), openTuning(game, 'visual'))));
  panel.querySelectorAll('[data-rims]').forEach((el) => el.addEventListener('click', () => pay(400) && ((car.rimDark = (el as HTMLElement).dataset.rims === '1'), game.respawnPlayerCar(car), openTuning(game, 'visual'))));
  panel.querySelectorAll('[data-glow]').forEach((el) => el.addEventListener('click', () => pay(800) && ((car.underglow = GLOWS[Number((el as HTMLElement).dataset.glow)] ?? null), game.respawnPlayerCar(car), openTuning(game, 'visual'))));
  panel.querySelector('[data-plate]')?.addEventListener('change', (e) => (car.plate = ((e.target as HTMLInputElement).value || 'APX').toUpperCase().slice(0, 8)));
}

export function openSpray(game: Game): void {
  const p = game.profile;
  const car = game.player.owned;
  game.screens.open(
    `<h2>SPRAY-N-GO</h2><p>A fresh coat of paint and new plates. The cops won't recognise you.</p><p class="muted">Clears all heat · ${formatMoney(BALANCE.sprayShopCost)}</p>`,
    [
      {
        label: `Respray (${formatMoney(BALANCE.sprayShopCost)})`,
        primary: true,
        onClick: () => {
          if (game.police?.playerSeen) return game.hud.toast("The police are watching you. Lose them first, then come back.");
          if (p.cash < BALANCE.sprayShopCost) return game.hud.toast('Not enough cash');
          p.cash -= BALANCE.sprayShopCost;
          if (car) {
            car.color = PAINTS[Math.floor(Math.random() * PAINTS.length)]!;
            game.respawnPlayerCar(car);
          }
          game.clearHeat();
          game.screens.close();
          game.hud.toast('Resprayed. Heat cleared.');
          game.save();
        },
      },
      { label: 'Leave', onClick: () => game.screens.close() },
    ],
    { onClose: () => game.screens.close() },
  );
}

export function openChop(game: Game): void {
  const p = game.profile;
  const car = game.player.owned;
  const stolen = car && car.stolen && !p.garage.includes(car);
  game.screens.open(
    `<h2>HARBOR CHOP SHOP</h2><p>${stolen ? `"Nice. I'll give you ${formatMoney(chopValue(car!))} for it, no questions."` : '"Bring me something that isn\'t yours."'}</p>`,
    [
      ...(stolen
        ? [
            {
              label: `Sell for ${formatMoney(chopValue(car!))}`,
              primary: true,
              onClick: () => {
                p.cash += chopValue(car!);
                game.screens.close();
                game.chopCurrentCar();
                game.save();
              },
            },
          ]
        : []),
      { label: 'Leave', primary: !stolen, onClick: () => game.screens.close() },
    ],
    { onClose: () => game.screens.close() },
  );
}

export function upgradeSummary(car: OwnedCar): string {
  return UPGRADES.filter((u) => (car.upgrades[u.key] ?? 0) > 0)
    .map((u) => `${u.name} ${u.levels[car.upgrades[u.key]!]}`)
    .join(', ');
}
