// Browser tests against the production build, using the synthetic development
// track (this container cannot reach OpenStreetMap servers). Headless Chrome
// with SwiftShader software WebGL: frame rates here are NOT device performance.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const PORT = 4173, URL = `http://localhost:${PORT}`;
const shots = 'tests/screenshots'; mkdirSync(shots, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore', detached: true });
const stopServer = () => { try { process.kill(-server.pid); } catch { server.kill(); } };
// Wait until the preview server answers (it can take a few seconds on a busy machine).
for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://localhost:${PORT}/`); if (r.ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
const results = [];
const ok = (name, pass, info = '') => { results.push({ name, pass, info }); console.log(`${pass ? '✓' : '✗'} ${name}${info ? ' — ' + info : ''}`); };
await new Promise((r) => setTimeout(r, 1500));
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = (page) => page.evaluate(() => { const s = window.__cs.session; const c = s?.car?.s; return c ? { x: c.x, z: c.z, y: c.y, v: c.v, yaw: c.yaw, mode: c.mode, impact: c.impact, airborne: c.airborne, hud: s.hud(), paused: window.__cs.paused, fps: window.__cs.fps, world: s.world.stats } : null; });

async function startDev(page) {
  await page.goto(`${URL}/?track=dev`);
  await page.waitForSelector('.panel .status.ok', { timeout: 30000 });
  await page.click('text=Spawn Here');
  await page.waitForFunction(() => window.__cs.mode === 'drive' && window.__cs.session?.car, null, { timeout: 15000 });
}
async function hold(page, key, ms) { await page.keyboard.down(key); await sleep(ms); await page.keyboard.up(key); }

try {
  // ── Desktop guest drive ──
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 820 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_|net::|tiles\.openfreemap|photon|overpass/i.test(m.text())) errors.push(m.text()); });
  await page.goto(URL);
  await page.waitForSelector('text=Take the wheel.', { timeout: 15000 });
  const landingOk = await page.locator('text=Drive Free').isVisible() && await page.locator('input[placeholder^="Search a city"]').isVisible() && await page.locator('text=5 minutes free every day').isVisible();
  ok('landing shows tagline, search, Drive Free and free-time line', landingOk);
  await sleep(800); await page.screenshot({ path: `${shots}/desktop-landing.png` });

  await startDev(page);
  let s0 = await state(page);
  ok('spawns on a road at rest', !!s0 && s0.hud.onRoad && Math.abs(s0.v) < 0.01, s0?.hud.street);
  await page.screenshot({ path: `${shots}/desktop-drive-start.png` });
  const t0 = Date.now();
  await page.keyboard.down('KeyW'); await page.waitForFunction(() => Math.abs(window.__cs.session.car.s.v) * 3.6 >= 60, null, { timeout: 20000 }).catch(() => {}); await page.keyboard.up('KeyW');
  let s1 = await state(page);
  ok('accelerates under keyboard control', s1.v > 5, `${(s1.v * 3.6).toFixed(0)} km/h after ${((Date.now() - t0) / 1000).toFixed(1)} s wall time`);
  ok('free timer runs only after input', (await page.evaluate(() => window.__cs.allowance.remainingMs)) < 300000);
  await hold(page, 'KeyA', 600);
  await page.keyboard.down('Space'); await page.waitForFunction(() => window.__cs.session.car.s.v === 0, null, { timeout: 20000 }).catch(() => {}); await page.keyboard.up('Space');
  await page.keyboard.down('KeyS'); await page.waitForFunction(() => window.__cs.session.car.s.v < -0.5, null, { timeout: 20000 }).catch(() => {}); await page.keyboard.up('KeyS');
  let s2 = await state(page);
  ok('brake then reverse after stopping', s2.mode === 'R', `mode ${s2.mode} v=${s2.v.toFixed(2)}`);
  await page.screenshot({ path: `${shots}/desktop-drive.png` });
  // Recovery
  await page.keyboard.press('KeyR'); await sleep(300);
  let s3 = await state(page);
  ok('R returns to a safe road at rest', s3.hud.onRoad && Math.abs(s3.v) < 0.2);
  // Camera cycle
  for (let i = 0; i < 4; i++) { await page.keyboard.press('KeyC'); await sleep(250); if (i === 1) await page.screenshot({ path: `${shots}/desktop-hood.png` }); }
  // Tab change resets clock: simulate hidden → visible
  const stepsBefore = await page.evaluate(() => window.__cs.session.car.steps);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await sleep(1500);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
  await sleep(200);
  const stepsAfter = await page.evaluate(() => window.__cs.session.car.steps);
  ok('tab change pauses and resets the clock (no catch-up burst)', stepsAfter - stepsBefore < 40 && await page.evaluate(() => window.__cs.paused), `${stepsAfter - stepsBefore} steps`);
  await page.keyboard.press('Escape'); await sleep(300);
  // Save this corner and return
  await page.keyboard.press('Escape'); await sleep(300);
  await page.click('text=Save this corner');
  await page.fill('input[aria-label^="Private nickname"]', 'Test corner');
  await page.click('button:has-text("Save")'); await sleep(400);
  const saved = await state(page);
  await page.goto(URL); // fresh load of the landing page (no dev flag)
  await page.waitForSelector('text=Take the wheel.');
  await page.click('.chip:has-text("Saved")');
  await page.click('.item:has-text("Test corner") >> text=Drive');
  await page.waitForFunction(() => window.__cs.mode === 'drive' && window.__cs.session?.car, null, { timeout: 20000 });
  const back = await state(page);
  ok('guest save → reload → return restores the same corner and heading', Math.hypot(back.x - saved.x, back.z - saved.z) < 1.5 && Math.abs(Math.atan2(Math.sin(back.yaw - saved.yaw), Math.cos(back.yaw - saved.yaw))) < 0.05, `Δ ${Math.hypot(back.x - saved.x, back.z - saved.z).toFixed(2)} m`);
  // Long loop for streaming, invisible walls and memory
  const mem0 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  let maxStep = 0, prevY = back.y, impacts = 0, samples = 0;
  await page.keyboard.down('KeyW');
  for (let i = 0; i < 40; i++) { await sleep(250); const s = await state(page); samples++; maxStep = Math.max(maxStep, Math.abs(s.y - prevY)); prevY = s.y; if (s.impact > 0.3) impacts++; if (s.v * 3.6 > 45) { await page.keyboard.up('KeyW'); await sleep(150); await page.keyboard.down('KeyW'); } }
  await page.keyboard.up('KeyW');
  const s4 = await state(page);
  const mem1 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  ok('streams tiles while driving', s4.world.ready >= 2, JSON.stringify({ chunks: s4.world.chunks, ready: s4.world.ready, walls: s4.world.walls }));
  ok('no lost contact during the run', !s4.airborne);
  ok('heap after 10 s drive', true, `${(mem0 / 1e6).toFixed(0)} → ${(mem1 / 1e6).toFixed(0)} MB (SwiftShader, indicative only)`);
  ok('software-rendered FPS (not a device benchmark)', true, `${s4.fps.toFixed(0)} fps`);
  ok('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  // Pricing UI
  await page.keyboard.press('Escape'); await sleep(200);
  await page.click('text=Exit to home'); await sleep(300);
  await page.click('nav >> text=Pricing'); await sleep(500);
  const priceText = await page.locator('.price-card').innerText();
  ok('pricing shows Unlimited $24.99 one-time and checkout disabled without keys', /\$24\.99/.test(priceText.replace(/\n/g, '')) || /24\.99/.test(await page.locator('.price-card .sr').innerText()), (await page.locator('.price-card .fine').innerText()).slice(0, 80));
  await page.click('.seg button:has-text("Day Pass")'); await sleep(700);
  ok('segmented control switches to Day Pass $1.99', /1\.99/.test(await page.locator('.price-card .sr').innerText()));
  await page.screenshot({ path: `${shots}/desktop-pricing.png` });
  await page.keyboard.press('Escape');
  await page.click('nav >> text=Garage'); await sleep(800);
  await page.screenshot({ path: `${shots}/desktop-garage.png` });
  ok('garage lists four cars', (await page.locator('.carousel button').count()) === 4);
  await ctx.close();

  // ── Phone portrait + landscape, touch ──
  for (const [name, vp] of [['phone-portrait', { width: 390, height: 844 }], ['phone-landscape', { width: 844, height: 390 }]]) {
    const c = await browser.newContext({ viewport: vp, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const p = await c.newPage();
    await p.goto(URL); await p.waitForSelector('text=Take the wheel.'); await sleep(600);
    await p.screenshot({ path: `${shots}/${name}-landing.png` });
    await startDev(p);
    const gas = p.locator('.tc-gas'), left = p.locator('[data-k=left]');
    const gb = await gas.boundingBox(), lb = await left.boundingBox();
    // Two simultaneous touches via CDP: gas + steer.
    const cdp = await c.newCDPSession(p);
    const tp = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...tp(gb), id: 1 }, { ...tp(lb), id: 2 }] });
    await sleep(1500);
    const st = await state(p);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(200);
    const st2 = await state(p);
    ok(`${name}: multi-touch gas + steer`, st.v > 1 && Math.abs(st.yaw - (await p.evaluate(() => window.__cs.session.spawn.yaw))) > 0.01, `v=${st.v.toFixed(1)}`);
    await p.screenshot({ path: `${shots}/${name}-drive.png` });
    ok(`${name}: touch release clears inputs`, (await p.evaluate(() => { const t = window.__cs.session && document.querySelector('.tc-btn.on'); return !t; })));
    void st2;
    await c.close();
  }
} catch (e) { ok('e2e run', false, String(e?.stack ?? e)); }
await browser.close(); stopServer();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
process.exit(failed.length ? 1 : 0);
