// Ad-hoc probe: run JS in the page and print the result. Usage: node scripts/probe.mjs "<js expr>" [params]
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
const expr = process.argv[2];
const params = process.argv[3] ?? '';
const port = 4900 + Math.floor(Math.random() * 90);
const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], { stdio: 'ignore', detached: true });
for (let i = 0; i < 160; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break; } catch {} await sleep(250); }
const c = (await import('@sparticuz/chromium')).default;
const browser = await chromium.launch({ executablePath: await c.executablePath(), args: [...c.args.filter((a) => !a.startsWith('--headless')), '--autoplay-policy=no-user-gesture-required'], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => console.log('[console]', m.type(), m.text().slice(0, 300)));
await page.goto(`http://127.0.0.1:${port}/?test=1&${params}`);
await page.waitForFunction(() => window.__apexReady === true, null, { timeout: 120000 });
const r = await page.evaluate(`(async () => { const g = window.__apex; ${expr} })()`);
console.log(JSON.stringify(r, null, 1));
if (process.argv[4]) await page.screenshot({ path: process.argv[4], timeout: 90000 });
await browser.close();
try { process.kill(-server.pid); } catch {}
