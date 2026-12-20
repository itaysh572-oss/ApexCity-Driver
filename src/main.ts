import './ui/style.css';
import { Game } from './game';
import { openMainMenu } from './ui/menus';

async function boot() {
  const app = document.getElementById('app')!;
  const load = document.createElement('div');
  load.className = 'loadscreen';
  load.innerHTML = '<h1>APEX CITY</h1><div class="bar"><i></i></div><div class="lbl">Starting</div>';
  document.body.appendChild(load);
  const bar = load.querySelector('i') as HTMLElement;
  const lbl = load.querySelector('.lbl') as HTMLElement;
  const game = new Game(app);
  (window as any).__apex = game;
  await game.init((p, label) => {
    bar.style.width = `${Math.round(p * 100)}%`;
    lbl.textContent = label;
  });
  game.start();
  load.remove();
  const params = new URLSearchParams(location.search);
  if (params.has('test') || params.has('nomenu') || params.has('map')) game.tutorial?.begin();
  else openMainMenu(game);
  (window as any).__apexReady = true;
}

boot().catch((e) => {
  console.error(e);
  document.body.innerHTML = `<pre style="color:#f66;padding:20px">Apex City failed to start:\n${e?.stack ?? e}</pre>`;
});
