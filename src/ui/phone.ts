import type { Game } from '../game';
import { RIVALS } from '../data/rivals';
import { getCar } from '../data/cars';
import { requirementText, rivalState } from '../gameplay/apex';
import { rivalCamRecord } from '../gameplay/freeRoam';
import { escapeHtml } from './screens';
import { repInfo } from '../gameplay/state';
import { formatMoney } from '../core/math';

export type PhoneTab = 'messages' | 'apex' | 'stats';

/** In-game phone (Tab): messages, the Apex List and career stats. */
export function openPhone(game: Game, tab: PhoneTab = 'messages'): void {
  const p = game.profile;
  const tabs = (['messages', 'apex', 'stats'] as PhoneTab[])
    .map((t) => `<button class="btn small" data-ptab="${t}" style="${t === tab ? 'border-color:var(--neon)' : ''}">${{ messages: 'Messages', apex: 'Apex List', stats: 'Career' }[t]}</button>`)
    .join('');
  let body: string;
  if (tab === 'messages') {
    body = p.messages.length
      ? p.messages.map((m) => `<div class="msg ${m.read ? '' : 'unread'}"><b>${escapeHtml(m.from)}</b><div>${escapeHtml(m.text)}</div></div>`).join('')
      : '<p class="muted">No messages yet.</p>';
    for (const m of p.messages) m.read = true;
  } else if (tab === 'apex') {
    body = RIVALS.map((r) => {
      const st = rivalState(p, r);
      const car = getCar(r.carId);
      const who = st === 'locked' && r.rank === 1 ? '???' : escapeHtml(r.name);
      const gps = st === 'ready' ? `<button class="btn small" data-gps="${r.rank}">GPS</button>` : '';
      return `<div class="rival ${st}"><div class="rk">#${r.rank}</div><div><b>${who}</b> <span class="muted">· ${escapeHtml(r.crew)} · ${st === 'locked' ? '?' : `${car.brand} ${car.model}`}</span><div class="muted">${escapeHtml(requirementText(p, r))}</div></div><div>${gps}</div></div>`;
    }).join('');
  } else {
    const s = p.stats;
    const ri = repInfo(p);
    const rows: [string, string][] = [
      ['REP level', `${ri.level} (${ri.into}/${ri.need})`],
      ['Cash', formatMoney(p.cash)],
      ['Races won', `${s.racesWon} / ${s.racesEntered}`],
      ['Apex rivals beaten', `${p.apex.beaten.length} / 10`],
      ['Cars owned', `${p.garage.length} / ${p.garageSlots}`],
      ['Cars stolen', `${s.carsStolen}`],
      ['Side jobs done', `${s.jobsDone ?? 0} (${formatMoney(s.jobEarnings ?? 0)} earned)`],
      ['Distance driven', `${s.distanceKm.toFixed(1)} km`],
      ['Top speed', `${Math.round(s.topSpeed)} km/h`],
      ['Apex Tokens', `${p.tokens.length} / 30`],
    ];
    body = rows.map(([a, b]) => `<div class="row"><span>${a}</span><b>${b}</b></div>`).join('');
    // best rating per side job
    const js = s.jobStars ?? {};
    const jobNames: [string, string][] = [['courier', 'Courier'], ['hotcar', 'Hot car'], ['rush', 'Checkpoint rush'], ['taxi', 'Taxi'], ['valet', 'Valet']];
    if (Object.keys(js).length) {
      body += '<h3 style="margin:12px 0 4px">Best job ratings</h3>';
      body += jobNames.map(([k, n]) => `<div class="row"><span>${n}</span><b style="color:#ffd000">${js[k] ? '★'.repeat(js[k]!) + '☆'.repeat(3 - js[k]!) : '<span class="muted">not yet</span>'}</b></div>`).join('');
    }
    // trophy shelf: every Apex rival beaten, with what was taken
    const beatenRivals = RIVALS.filter((r) => p.apex.beaten.includes(r.rank));
    if (beatenRivals.length) {
      body += '<h3 style="margin:12px 0 4px">Trophies</h3>';
      body += beatenRivals
        .map((r) => {
          const car = getCar(r.carId);
          const took = p.apex.pinkSlips.includes(r.carId) ? `pink slip: ${escapeHtml(car.brand)} ${escapeHtml(car.model)}` : 'took the cash';
          return `<div class="row"><span>#${r.rank} ${escapeHtml(r.name)}</span><b>${took}</b></div>`;
        })
        .join('');
    }
    const fr = game.freeRoam;
    if (fr) {
      body += `<div class="row"><span>Stunt jumps</span><b>${p.stuntJumps.length} / ${fr.ramps.length}</b></div>`;
      if (game.billboards) body += `<div class="row"><span>Billboards smashed</span><b>${p.billboards.length} / ${game.billboards.boards.length}</b></div>`;
      body += '<h3 style="margin:12px 0 4px">Speed cameras</h3>';
      body += fr.cams
        .map((c) => {
          const mine = p.stats.speedCams[c.id] ?? 0;
          const top = rivalCamRecord(c.id, 1);
          const beaten = RIVALS.filter((r) => mine > rivalCamRecord(c.id, r.rank)).length;
          return `<div class="row"><span>${escapeHtml(c.name)}</span><b>${mine ? `${mine} km/h` : '-'} <span class="muted">· GHOST ${top} · beat ${beaten}/10</span></b></div>`;
        })
        .join('');
    }
  }
  const close = () => {
    game.screens.close();
    game.save();
  };
  const panel = game.screens.open(`<div class="phone"><h2>PHONE</h2><div class="tabs">${tabs}</div><div class="scroll">${body}</div></div>`, [{ label: 'Close', primary: true, onClick: close }], { onClose: close });
  panel.querySelectorAll('[data-ptab]').forEach((el) => el.addEventListener('click', () => openPhone(game, (el as HTMLElement).dataset.ptab as PhoneTab)));
  panel.querySelectorAll('[data-gps]').forEach((el) =>
    el.addEventListener('click', () => {
      const r = RIVALS.find((x) => x.rank === Number((el as HTMLElement).dataset.gps))!;
      const at = game.apex?.markerPos(r);
      if (at) game.setWaypoint(at.x, at.z);
      close();
    }),
  );
  // Tab or Q/E cycles tabs while the phone is open
  const order: PhoneTab[] = ['messages', 'apex', 'stats'];
  const onKey = (e: KeyboardEvent) => {
    if (!game.screens.current || !panel.isConnected) return window.removeEventListener('keydown', onKey);
    if (e.code === 'Tab') {
      e.preventDefault();
      window.removeEventListener('keydown', onKey);
      if (e.shiftKey) close();
      else openPhone(game, order[(order.indexOf(tab) + 1) % order.length]!);
    }
  };
  window.addEventListener('keydown', onKey);
}
