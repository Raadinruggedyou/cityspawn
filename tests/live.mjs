// LIVE checks against real map servers (OpenStreetMap via Overpass, Photon,
// terrain tiles). Needs open internet, so it runs in CI or on a developer
// machine, not in a sandbox. It drives the real UI: search, pin, Spawn Here.
// Usage: node tests/live.mjs [all|quick|rest|probes|<place id>]   (after `npm run build`)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';

const SET = process.argv[2] ?? 'all';
const PORT = 4174, URL = `http://localhost:${PORT}`;
const out = 'tests/live-results'; mkdirSync(out, { recursive: true });
// FIXTURES=<dir>: replay map tiles saved by scripts/fetch-fixtures.mjs instead of the network
// (for machines without open internet). Terrain still comes from the real server.
const FIX = process.env.FIXTURES;
const FIX_CC = { washington: 'US', london: 'GB', tokyo: 'JP', monaco: 'MC', paris: 'FR', sydney: 'AU', cairo: 'EG', hallstatt: 'AT', saopaulo: 'BR', rural: 'MN', ocean: '', amsterdam: 'NL', sanfrancisco: 'US', newyork: 'US', tehran: 'IR' };
const LEFT = new Set(['GB', 'JP', 'AU']);
// THROTTLE=<n> slows the page's CPU n times and LATENCY=<ms> delays every saved tile, to imitate a slow machine on a slow network.
const THROTTLE = +(process.env.THROTTLE ?? 0), LATENCY = +(process.env.LATENCY ?? 0);
const fixIndex = FIX ? JSON.parse(readFileSync(`${FIX}/index.json`, 'utf8')) : null;
const PLACES = (FIX ? Object.entries(fixIndex).map(([id, p]) => ({ id, q: `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`, cc: FIX_CC[id] ?? '', side: id === 'ocean' ? '' : LEFT.has(FIX_CC[id]) ? 'Left' : 'Right', set: 'rest', sparse: id === 'rural' || id === 'hallstatt', expectNone: id === 'ocean', note: 'saved tiles' })) : [
  { id: 'washington', q: 'Dupont Circle, Washington', cc: 'US', side: 'Right', set: 'quick' },
  { id: 'london', q: 'Piccadilly Circus, London', cc: 'GB', side: 'Left', set: 'quick' },
  { id: 'tokyo', q: '35.65950, 139.70050', cc: 'JP', side: 'Left', set: 'quick', note: 'Shibuya, by coordinates' },
  { id: 'monaco', q: 'Casino de Monte-Carlo', cc: 'MC', side: 'Right', set: 'quick' },
  { id: 'paris', q: 'Arc de Triomphe, Paris', cc: 'FR', side: 'Right', set: 'rest' },
  { id: 'sydney', q: '-33.86130, 151.21060', cc: 'AU', side: 'Left', set: 'rest', note: 'The Rocks, by coordinates' },
  { id: 'cairo', q: '30.04440, 31.23570', cc: 'EG', side: 'Right', set: 'rest', note: 'Tahrir Square, by coordinates' },
  { id: 'hallstatt', q: 'Hallstatt', cc: 'AT', side: 'Right', set: 'rest' },
  { id: 'saopaulo', q: 'Avenida Paulista, São Paulo', cc: 'BR', side: 'Right', set: 'rest' },
  { id: 'rural', q: '46.26400, 102.77500', cc: 'MN', side: 'Right', set: 'rest', note: 'rural Mongolia: sparse data', sparse: true },
  { id: 'ocean', q: '35.00000, -40.00000', cc: '', side: '', set: 'rest', note: 'mid-Atlantic: must say no road', expectNone: true },
]).filter((p) => SET === 'all' || p.set === SET || p.id === SET);
const PROBE = !FIX && (SET === 'all' || SET === 'quick' || SET === 'probes');
async function replay(ctx, place) {
  const tilejson = readFileSync(`${FIX}/tilejson.json`, 'utf8');
  await ctx.route(/tiles\.openfreemap\.org/, async (route) => {
    if (LATENCY) await new Promise((r) => setTimeout(r, LATENCY * (0.5 + Math.random())));
    const u = new globalThis.URL(route.request().url());
    const cors = { 'access-control-allow-origin': '*' };
    if (u.pathname === '/planet') return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: tilejson });
    const m = u.pathname.match(/\/(14)\/(\d+)\/(\d+)\.pbf$/);
    if (!m) return route.abort();
    const f = `${FIX}/omt/14/${m[2]}/${m[3]}.pbf`;
    return route.fulfill({ status: 200, contentType: 'application/x-protobuf', headers: cors, body: existsSync(f) ? readFileSync(f) : Buffer.alloc(0) });
  });
  await ctx.route(/photon\.komoot\.io/, (route) => {
    const u = new globalThis.URL(route.request().url());
    if (!u.pathname.startsWith('/reverse') || !place.cc) return route.abort();
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ features: [{ geometry: { coordinates: [+u.searchParams.get('lon'), +u.searchParams.get('lat')] }, properties: { name: 'Saved tiles', countrycode: place.cc, osm_type: 'N', osm_id: 1 } }] }) });
  });
}

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore', detached: true });
const stopServer = () => { try { process.kill(-server.pid); } catch { server.kill(); } };
// Wait until the preview server answers (it can take a few seconds on a busy machine).
for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://localhost:${PORT}/`); if (r.ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
await new Promise((r) => setTimeout(r, 2000));
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reportPath = `${out}/report.json`;
const report = existsSync(reportPath) && SET === 'rest' ? JSON.parse(readFileSync(reportPath, 'utf8')) : { startedAt: new Date().toISOString(), probes: null, places: [] };
if (!PROBE && !report.probes) report.probes = [];
const save = () => writeFileSync(reportPath, JSON.stringify(report, null, 1));

function watch(page) {
  const net = {}, errors = [];
  const host = (u) => { try { return new globalThis.URL(u).host; } catch { return '?'; } };
  const rec = (h) => (net[h] ??= { n: 0, fail: 0, status: {}, ms: 0, maxMs: 0 });
  page.on('response', (r) => { const h = host(r.url()); if (/localhost/.test(h)) return; const e = rec(h); e.n++; e.status[r.status()] = (e.status[r.status()] ?? 0) + 1; const t = r.request().timing(); const ms = t.responseStart > 0 ? t.responseStart : 0; e.ms += ms; e.maxMs = Math.max(e.maxMs, Math.round(ms)); });
  page.on('requestfailed', (r) => { const h = host(r.url()); if (/localhost/.test(h)) return; const e = rec(h); e.fail++; (e.errors ??= {})[r.failure()?.errorText ?? '?'] = ((e.errors ?? {})[r.failure()?.errorText ?? '?'] ?? 0) + 1; });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/i.test(m.text())) errors.push(m.text().slice(0, 300)); else if (m.type() === 'warning' && /chunk render failed/.test(m.text())) errors.push('warn: ' + m.text().slice(0, 300)); });
  return { net, errors };
}
const state = (page) => page.evaluate(() => {
  const cs = window.__cs, s = cs.session, c = s?.car?.s;
  return { mode: cs.mode, fps: Math.round(cs.fps), gpu: cs.gpu, status: s?.status, country: s?.o.country, units: s?.units, drivesLeft: s?.world.region.drivesLeft, style: s?.world.region.style,
    car: c ? { x: +c.x.toFixed(1), z: +c.z.toFixed(1), y: +c.y.toFixed(1), kmh: +(c.v * 3.6).toFixed(1), airborne: c.airborne } : null,
    hud: c ? s.hud() : null, world: s?.world.stats, spawn: s?.spawn ? { street: s.spawn.street, distance: Math.round(s.spawn.distance), canFlip: s.spawn.canFlip } : null,
    mirrors: cs.mirrors.map((m) => ({ ok: m.ok, fails: m.fails, lastMs: m.lastMs, lastError: m.lastError })), vector: cs.vector ? { ...cs.vector } : null, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null };
});

try {
  // ── Reachability, speed and CORS of each service, measured from the page ──
  if (!report.probes) {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    await page.goto(URL); await page.waitForSelector('text=Take the wheel.', { timeout: 20000 });
    report.probes = await page.evaluate(async () => {
      const timed = async (name, fn) => { const t0 = performance.now(); try { const r = await fn(); return { name, ms: Math.round(performance.now() - t0), ...r }; } catch (e) { return { name, ms: Math.round(performance.now() - t0), error: String(e).slice(0, 160) }; } };
      // A real tile-sized query (central Amsterdam, about 400 m across), the same shape the game sends.
      const q = '[out:json][timeout:40][bbox:52.371500,4.891000,52.375000,4.897000];(way[highway];way[building];);out body;>;out skel qt;';
      const mirrors = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass.osm.jp/api/interpreter'];
      const res = [];
      for (const m of mirrors) res.push(await timed(m, async () => { const ctl = new AbortController(); setTimeout(() => ctl.abort(), 30000); const r = await fetch(m, { method: 'POST', body: new URLSearchParams({ data: q }), signal: ctl.signal }); const t = await r.text(); let n = -1, remark; try { const j = JSON.parse(t); n = j.elements.length; remark = j.remark; } catch {} return { status: r.status, bytes: t.length, elements: n, remark, head: n < 0 ? t.replace(/\s+/g, ' ').slice(0, 220) : undefined }; }));
      res.push(await timed('photon search', async () => { const r = await fetch('https://photon.komoot.io/api/?q=Amsterdam&limit=1'); const j = await r.json(); return { status: r.status, first: j.features?.[0]?.properties?.name }; }));
      for (const [label, extra] of [['photon "Hallstatt"', ''], ['photon "Hallstatt" place only', '&osm_tag=place']]) res.push(await timed(label, async () => { const r = await fetch('https://photon.komoot.io/api/?q=Hallstatt&limit=7' + extra); const j = await r.json(); return { status: r.status, features: (j.features ?? []).map((f) => ({ n: f.properties.name, k: f.properties.osm_key + ':' + f.properties.osm_value, t: f.properties.type, o: f.properties.osm_type + f.properties.osm_id, c: f.properties.countrycode, at: f.geometry.coordinates.map((v) => +v.toFixed(4)), ext: f.properties.extent })) }; }));
      res.push(await timed('photon reverse', async () => { const r = await fetch('https://photon.komoot.io/reverse?lat=52.3731&lon=4.8926'); const j = await r.json(); return { status: r.status, cc: j.features?.[0]?.properties?.countrycode }; }));
      res.push(await timed('terrain tile', async () => { const r = await fetch('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/14/8414/5384.png'); return { status: r.status, bytes: (await r.arrayBuffer()).byteLength }; }));
      res.push(await timed('openfreemap style', async () => { const r = await fetch('https://tiles.openfreemap.org/styles/liberty'); return { status: r.status, bytes: (await r.text()).length }; }));
      res.push(await timed('openfreemap tilejson', async () => { const r = await fetch('https://tiles.openfreemap.org/planet'); const j = await r.json(); window.__tpl = j.tiles[0]; return { status: r.status, first: j.tiles[0] }; }));
      for (const [x, y] of [[8414, 5384], [8187, 5448], [14552, 6451]]) res.push(await timed(`openfreemap tile 14/${x}/${y}`, async () => { const r = await fetch(window.__tpl.replace('{z}', 14).replace('{x}', x).replace('{y}', y)); return { status: r.status, bytes: (await r.arrayBuffer()).byteLength }; }));
      return res;
    });
    save(); await ctx.close();
    for (const p of report.probes) console.log('probe', JSON.stringify(p));
  }

  for (const place of PLACES) {
    const R = { id: place.id, query: place.q, note: place.note ?? '', checks: {}, timings: {} };
    report.places = report.places.filter((p) => p.id !== place.id); report.places.push(R);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    if (FIX) await replay(ctx, place);
    const page = await ctx.newPage();
    if (THROTTLE > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    const { net, errors } = watch(page);
    R.net = net; R.errors = errors;
    const check = (name, pass, info = '') => { R.checks[name] = { pass: !!pass, info: String(info) }; console.log(`${pass ? '✓' : '✗'} [${place.id}] ${name}${info ? ' — ' + info : ''}`); };
    try {
      await page.goto(URL); await page.waitForSelector('text=Take the wheel.', { timeout: 20000 });
      // Search exactly as a visitor would.
      const t0 = Date.now();
      await page.fill('input[placeholder^="Search a city"]', place.q);
      await page.waitForSelector('#search-results [role=option]', { timeout: 15000 });
      R.timings.searchMs = Date.now() - t0;
      R.firstResult = (await page.locator('#search-results [role=option]').first().innerText()).replace(/\s+/g, ' ').slice(0, 120);
      check('search returns a result', true, R.firstResult);
      await page.locator('#search-results [role=option]').first().dispatchEvent('mousedown');
      // Wait for a verdict on the pin: ready, no road, or an error (retry twice like a patient visitor).
      const t1 = Date.now();
      let verdict = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.waitForSelector('.panel .status.ok, .panel .status.err', { timeout: 110000 });
        verdict = (await page.locator('.panel .status').innerText()).trim();
        if (!/couldn’t load|offline/i.test(verdict)) break;
        R.retries = attempt + 1; R.lastLoadError = verdict;
        if (attempt < 1) { await sleep(3000); await page.click('text=Retry'); await sleep(300); }
      }
      R.timings.readyMs = Date.now() - t1;
      R.verdict = verdict;
      R.panel = (await page.locator('.panel .kv').innerText()).replace(/\s*\n\s*/g, ' | ').slice(0, 400);
      R.atReady = await state(page);
      if (place.expectNone) {
        check('says honestly that there is no road here', /No public road/i.test(verdict), verdict);
        await page.screenshot({ path: `${out}/${place.id}-panel.jpg`, type: 'jpeg', quality: 55 });
        continue;
      }
      check('pin resolves to a drivable road', /Ready to drive/i.test(verdict), `${verdict} in ${(R.timings.readyMs / 1000).toFixed(1)} s${R.retries ? `, after ${R.retries} retry` : ''}`);
      if (!/Ready to drive/i.test(verdict)) { await page.screenshot({ path: `${out}/${place.id}-panel.jpg`, type: 'jpeg', quality: 55 }); continue; }
      if (place.cc) check('country detected', R.atReady.country === place.cc, `${R.atReady.country || 'none'} (expected ${place.cc})`);
      if (place.side) check('driving side', (R.atReady.drivesLeft ? 'Left' : 'Right') === place.side, R.atReady.drivesLeft ? 'Left' : 'Right');
      await page.screenshot({ path: `${out}/${place.id}-panel.jpg`, type: 'jpeg', quality: 55 });
      // Spawn.
      const t2 = Date.now();
      await page.click('text=Spawn Here');
      for (let i = 0; i < 60; i++) {
        if (await page.evaluate(() => window.__cs.mode === 'drive' && !!window.__cs.session?.car)) break;
        const startThere = page.locator('text=Start there'); if (await startThere.isVisible().catch(() => false)) { R.farSpawn = true; await startThere.click(); }
        const skip = page.locator('button:has-text("Skip")'); if (await skip.isVisible().catch(() => false)) await skip.click().catch(() => {});
        await sleep(250);
      }
      const s0 = await state(page);
      R.timings.spawnMs = Date.now() - t2;
      check('car spawns on a road at rest', s0.mode === 'drive' && s0.car && s0.hud?.onRoad && Math.abs(s0.car.kmh) < 1, s0.hud ? `${s0.hud.street || 'unnamed road'}, height ${s0.car.y} m` : 'no car');
      if (s0.mode !== 'drive' || !s0.car) { await page.screenshot({ path: `${out}/${place.id}-stuck.jpg`, type: 'jpeg', quality: 55 }); continue; }
      await sleep(1500);
      await page.screenshot({ path: `${out}/${place.id}-start.jpg`, type: 'jpeg', quality: 55 });
      // Drive forward. Software rendering can be slow, so wait for distance covered rather than wall time, and keep a trace of what happened.
      await page.keyboard.down('KeyW');
      const trace = [], tD = Date.now();
      let s1 = s0, maxKmh = 0, still = 0;
      while (Date.now() - tD < 45000) {
        s1 = await state(page);
        const movedNow = Math.hypot(s1.car.x - s0.car.x, s1.car.z - s0.car.z);
        trace.push([Date.now() - tD, s1.car.x, s1.car.z, s1.car.kmh, s1.fps, s1.hud?.loadingAhead ? 1 : 0, s1.world.ready, s1.world.pending]);
        maxKmh = Math.max(maxKmh, s1.car.kmh);
        still = Math.abs(s1.car.kmh) < 0.5 && movedNow > 3 ? still + 1 : 0; // stopped at a wall or a dead end: that is the road, not a bug
        if ((s1.car.kmh >= 25 && movedNow >= 30) || still >= 8) break;
        await sleep(400);
      }
      R.driveTrace = trace;
      const secs = ((Date.now() - tD) / 1000).toFixed(0);
      await sleep(2500);
      await page.keyboard.up('KeyW');
      const s2 = await state(page);
      const moved = Math.hypot(s2.car.x - s0.car.x, s2.car.z - s0.car.z);
      const fpsAvg = trace.length ? Math.round(trace.reduce((a, t) => a + t[4], 0) / trace.length) : 0;
      const driven = maxKmh > 10 && moved > 5;
      check('accelerates and moves under keyboard control', driven, `top ${maxKmh} km/h, moved ${moved.toFixed(0)} m in ${secs} s (the page reported about ${fpsAvg} fps)${driven ? '' : ' trace ' + JSON.stringify(trace.filter((_, i) => i % 6 === 0).slice(0, 12))}`);
      await page.keyboard.down('Space'); await sleep(2500); await page.keyboard.up('Space');
      // Let the neighbourhood finish streaming, then look at it.
      const t3 = Date.now();
      let st = await state(page);
      while (Date.now() - t3 < 75000 && (st.world.pending > 0 || st.world.ready + st.world.failed < st.world.chunks)) { await sleep(1000); st = await state(page); }
      R.timings.neighbourhoodMs = Date.now() - t3;
      R.afterLoad = st;
      R.terrain = await page.evaluate(() => window.__cs.session.world.diagnose());
      console.log(`  [${place.id}] terrain`, JSON.stringify(R.terrain));
      if (st.gpu) console.log(`  [${place.id}] scene weight: ${st.gpu.calls} draw calls, ${Math.round(st.gpu.tris / 1000)}k triangles, ${st.gpu.geometries} geometries, ${st.gpu.textures} textures, pixel ratio ${st.gpu.pixelRatio}`);
      check('neighbourhood streams in', st.world.ready >= 4 && st.world.failed === 0, `${st.world.ready}/${st.world.chunks} tiles ready, ${st.world.failed} failed, ${st.world.fetch.requests} requests, ${(st.world.fetch.bytes / 1e6).toFixed(1)} MB, avg build ${Math.round(st.world.avgBuildMs)} ms`);
      check('has real geometry', st.world.segs > 20 && (place.sparse || st.world.walls > 50), `${st.world.segs} road pieces, ${st.world.walls} walls, ${st.world.graphNodes} junction nodes`);
      await page.keyboard.press('KeyR'); await sleep(800);
      const s3 = await state(page);
      const recovered = !!s3.hud?.onRoad && Math.abs(s3.car.kmh) < 2;
      let why = '';
      if (!recovered) why = ' ' + await page.evaluate(() => {
        const S = window.__cs.session, c = S.car.s, ix = S.world.index, r = (v) => +v.toFixed(2);
        const sf = ix.surface(c.x, c.z, c.y), near = [];
        for (const q of ix.segs.query(c.x - 8, c.z - 8, c.x + 8, c.z + 8)) {
          const dx = q.bx - q.ax, dz = q.bz - q.az, L2 = dx * dx + dz * dz, t = Math.max(0, Math.min(1, ((c.x - q.ax) * dx + (c.z - q.az) * dz) / (L2 || 1)));
          near.push({ n: q.road.name, hw: q.hw, d: r(Math.hypot(c.x - q.ax - dx * t, c.z - q.az - dz * t)), y: r(q.ay + (q.by - q.ay) * t), deck: !!q.deck, sw: !!q.road.sidewalk });
        }
        near.sort((a, b) => a.d - b.d);
        return JSON.stringify({ car: { x: r(c.x), z: r(c.z), y: r(c.y), v: r(c.v) }, ground: r(ix.groundAt(c.x, c.z)), surface: { y: r(sf.y), on: sf.onRoad, seg: sf.seg ? sf.seg.road.name : null }, near: near.slice(0, 5) });
      });
      check('R recovers onto a road', recovered, `${s3.hud?.street || 'unnamed road'}${recovered ? '' : ` (onRoad=${s3.hud?.onRoad}, ${s3.car.kmh} km/h)${why}`}`);
      await page.screenshot({ path: `${out}/${place.id}-drive.jpg`, type: 'jpeg', quality: 55 });
      // Orbit camera gives a wider look at the generated neighbourhood.
      for (let i = 0; i < 3; i++) { await page.keyboard.press('KeyC'); await sleep(300); }
      await sleep(1200);
      await page.screenshot({ path: `${out}/${place.id}-orbit.jpg`, type: 'jpeg', quality: 55 });
      check('no script errors', errors.length === 0, errors.slice(0, 3).join(' | '));
      R.final = await state(page);
    } catch (e) {
      check('run completed', false, String(e).slice(0, 300));
      await page.screenshot({ path: `${out}/${place.id}-error.jpg`, type: 'jpeg', quality: 55 }).catch(() => {});
      R.atError = await state(page).catch(() => null);
    } finally { save(); await ctx.close(); }
  }
} finally {
  save();
  // Human-readable summary.
  const lines = ['# Live checks (real map servers)', '', `Run started ${report.startedAt}. Headless Chrome with software rendering, so frame rates are not device performance.`, '', '## Services (measured from the page, so CORS is included)', ''];
  for (const p of report.probes ?? []) lines.push(`- ${p.name}: ${p.error ? 'FAILED ' + p.error : `HTTP ${p.status}`} in ${p.ms} ms${p.bytes ? `, ${(p.bytes / 1e3).toFixed(0)} kB` : ''}${p.elements >= 0 ? `, ${p.elements} elements` : ''}${p.remark ? `, remark: ${p.remark}` : ''}`);
  lines.push('', '## Places', '');
  let pass = 0, total = 0;
  for (const p of report.places) {
    lines.push(`### ${p.id}: "${p.query}"${p.note ? ` (${p.note})` : ''}`, '');
    for (const [k, v] of Object.entries(p.checks)) { total++; if (v.pass) pass++; lines.push(`- ${v.pass ? 'PASS' : 'FAIL'} ${k}${v.info ? `: ${v.info}` : ''}`); }
    lines.push(`- timings: ${JSON.stringify(p.timings)}`, `- panel: ${p.panel ?? ''}`, '');
  }
  lines.splice(4, 0, `**${pass} of ${total} checks passed** across ${report.places.length} places.`, '');
  writeFileSync(`${out}/report.md`, lines.join('\n'));
  console.log(`\n${pass}/${total} live checks passed`);
  await browser.close(); stopServer();
}
