import './ui/style.css';
import { Game } from './game';

async function boot() {
  const app = document.getElementById('app')!;
  const game = new Game(app);
  (window as any).__apex = game;
  await game.init();
  game.start();
  (window as any).__apexReady = true;
}

boot().catch((e) => {
  console.error(e);
  document.body.innerHTML = `<pre style="color:#f66;padding:20px">Apex City failed to start:\n${e?.stack ?? e}</pre>`;
});
