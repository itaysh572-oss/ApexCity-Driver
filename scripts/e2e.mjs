// End-to-end bot test: builds are served with `vite preview`, the game runs in headless Chromium
// (software WebGL via SwiftShader), a bot drives for N seconds of simulated time, and we fail on
// console errors, NaN physics, a stalled frame loop or stuck AI. Screenshots go to .e2e-out/ (and
// optionally docs/screenshots/).
//
// Usage: node scripts/e2e.mjs [--seconds 60] [--shots] [--final] [--url-params "map=test"]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes('--' + name);
const SECONDS = Number(arg('seconds', '60'));
const PARAMS = arg('url-params', '');
const OUT = flag('final') ? 'docs/screenshots' : '.e2e-out';
mkdirSync(OUT, { recursive: true });
mkdirSync('.e2e-out', { recursive: true });

async function findChromium() {
  if (process.env.CHROME_PATH) return { exe: process.env.CHROME_PATH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] };
  const mod = await import('@sparticuz/chromium');
  const c = mod.default;
  const exe = await c.executablePath();
  return { exe, args: [...c.args.filter((a) => !a.startsWith('--headless')), '--autoplay-policy=no-user-gesture-required'] };
}

const port = 4173 + Math.floor(Math.random() * 400);
const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], { stdio: 'pipe', detached: true });
let serverOut = '';
server.stdout.on('data', (d) => (serverOut += d));
server.stderr.on('data', (d) => (serverOut += d));
const base = `http://127.0.0.1:${port}/`;
for (let i = 0; i < 160; i++) {
  try {
    const r = await fetch(base);
    if (r.ok) break;
  } catch {}
  await sleep(250);
}

const { exe, args: chromeArgs } = await findChromium();
const browser = await chromium.launch({ executablePath: exe, args: [...chromeArgs, '--window-size=1280,720'], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

let failed = false;
const fail = (msg) => {
  console.error('FAIL:', msg);
  failed = true;
};
try {
  const url = base + '?test=1' + (PARAMS ? '&' + PARAMS : '');
  await page.goto(url);
  await page.waitForFunction(() => window.__apexReady === true, null, { timeout: 120000 });
  console.log('game ready');
  const report = await page.evaluate(async ({ seconds }) => {
    const g = window.__apex;
    if (g.testSetup) await g.testSetup();
    const frames0 = g.frame;
    const chunk = 2;
    const samples = [];
    for (let t = 0; t < seconds; t += chunk) {
      g.simulate(chunk);
      samples.push(g.testSample ? g.testSample() : {});
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    const step = (name, fn) => {
      try {
        return fn();
      } catch (e) {
        return [`${name} threw: ${e && e.message}\n${String(e && e.stack).split('\n').slice(0, 12).join('\n')}`];
      }
    };
    const footFails = step('testFoot', () => (g.testFoot ? g.testFoot() : []));
    g.testFailures.push(...footFails);
    const raceFails = step('testRace', () => (g.testRace ? g.testRace() : []));
    raceFails.push(...step('testTimeTrial', () => (g.testTimeTrial ? g.testTimeTrial() : [])));
    g.testFailures.push(...raceFails);
    const rivalFails = step('testRival', () => (g.testRival ? g.testRival() : []));
    g.testFailures.push(...rivalFails);
    const streetFails = step('testStreet', () => (g.testStreet ? g.testStreet() : []));
    g.testFailures.push(...streetFails);
    const breakFails = step('testBreakables', () => (g.testBreakables ? g.testBreakables() : []));
    g.testFailures.push(...breakFails);
    const extrasFails = step('testExtras', () => (g.testExtras ? g.testExtras() : []));
    extrasFails.push(...step('testEvents', () => (g.testEvents ? g.testEvents() : [])));
    extrasFails.push(...step('testCrew', () => (g.testCrew ? g.testCrew() : [])));
    extrasFails.push(...step('testAngry', () => (g.testAngry ? g.testAngry() : [])));
    extrasFails.push(...step('testDraft', () => (g.testDraft ? g.testDraft() : [])));
    extrasFails.push(...step('testTouch', () => (g.testTouch ? g.testTouch() : [])));
    extrasFails.push(...step('testStructures', () => (g.testStructures ? g.testStructures() : [])));
    g.testFailures.push(...extrasFails);
    const policeFails = step('testPolice', () => (g.testPolice ? g.testPolice() : []));
    g.testFailures.push(...policeFails);
    await new Promise((r) => setTimeout(r, 500));
    return { frames: g.frame - frames0, nan: g.nanDetected, steps: g.stepsRun, samples, info: g.testInfo ? g.testInfo() : {} };
  }, { seconds: SECONDS });
  console.log('simulated steps:', report.steps, 'frames rendered:', report.frames);
  console.log('info:', JSON.stringify(report.info));
  console.log('last samples:', JSON.stringify(report.samples.slice(-3)));
  writeFileSync('.e2e-out/report.json', JSON.stringify(report, null, 2));
  if (report.nan) fail('NaN detected in physics');
  if (report.frames < 3) fail('frame loop stalled');
  const stuck = report.samples.filter((s) => s.stuckAi > 0).length;
  if (stuck > report.samples.length / 2) fail('AI stuck in most samples');
  if (report.info?.failures?.length) for (const f of report.info.failures) fail(f);

  if (flag('shots')) {
    const shots = await page.evaluate(() => (window.__apex.shotList ? window.__apex.shotList() : ['default']));
    for (const name of shots) {
      await page.evaluate(async (n) => {
        const g = window.__apex;
        if (g.prepareShot) await g.prepareShot(n);
      }, name);
      await sleep(300);
      await page.screenshot({ path: `${OUT}/${name}.png`, timeout: 120000 });
      console.log('shot', name);
    }
  }
} catch (e) {
  fail(String(e?.stack ?? e));
}
const ignorable = (e) => /GPU stall|WebGL: |Automatic fallback to software|GroupMarkerNotSet|swiftshader/i.test(e);
const realErrors = errors.filter((e) => !ignorable(e));
if (realErrors.length) {
  console.error('Console errors:\n' + realErrors.slice(0, 20).join('\n'));
  fail(`${realErrors.length} console errors`);
}
await browser.close();
try { process.kill(-server.pid, 'SIGTERM'); } catch { server.kill(); }
console.log(failed ? 'E2E FAILED' : 'E2E PASSED');
process.exit(failed ? 1 : 0);
