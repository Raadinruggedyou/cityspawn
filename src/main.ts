// CitySpawn app shell: screens, one render loop, and the glue between UI and
// the simulation. UI lives in the DOM, outside the physics loop.
import './styles.css';
import { Stage, type TimeOfDay, type Weather } from './render/stage';
import { LandingScene } from './render/landing';
import { GarageScene } from './ui/garage';
import { Session, type Hud } from './game';
import { InputManager, mountTouch } from './ui/input';
import { CarAudio } from './audio/engine';
import { Minimap } from './ui/minimap';
import { WorldMap, searchBox, placeFor, MAP_STYLES } from './ui/explore';
import { h, toast, modal, confirmDialog, promptDialog, contextMenu, tooltip, fmtDist, esc } from './ui/dom';
import { playIntro } from './ui/boot';
import { store, Allowance, hasUnlimitedDriving, NO_ENTITLEMENTS, type Entitlements, type SavedSpot, type Settings } from './state/store';
import { VEHICLES, vehicle } from './sim/vehicles';
import { PAINTS, type Look } from './render/carModel';
import { SUGGESTIONS, surprise } from './places';
import * as api from './net/api';
import { regionFor } from './geo/region';
import { TRACK_NAME, TRACK_ORIGIN } from './dev/testTrack';
import { stats as fetchStats, mirrorHealth } from './geo/provider';
import { vectorStats } from './geo/vectorProvider';
import type { Quality } from './world/builder';

type Mode = 'landing' | 'explore' | 'drive' | 'garage';
const app = document.getElementById('app')!;
const canvas = document.getElementById('gl') as HTMLCanvasElement;
const mapEl = document.getElementById('map')!;
const params = new URLSearchParams(location.search);
const DEV_TRACK = params.get('track') === 'dev';

let settings: Settings = store.settings();
let ent: Entitlements = NO_ENTITLEMENTS;
let catalog: api.Catalog = api.FALLBACK_CATALOG;
const allowance = new Allowance();
const input = new InputManager();
const audio = new CarAudio();
let mode: Mode = 'landing';
let stage: Stage;
let landing: LandingScene | null = null;
let garage: GarageScene | null = null;
const worldMap = new WorldMap(mapEl);
let session: Session | null = null;        // prepared or driving
let pending: { lat: number; lon: number; name: string; detail: string; cc: string } | null = null;
let driving = false, paused = false, tookControl = false, upgradeShown = false, warned30 = false;
let hud: ReturnType<typeof buildHud> | null = null;
let fps = { frames: 0, t: 0, value: 0 };
(window as any).__cs = { mirrors: mirrorHealth, vector: vectorStats, get session() { return session; }, get fps() { return fps.value; }, get gpu() { const i = stage?.renderer.info; return i ? { calls: i.render.calls, tris: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, pixelRatio: +stage.pixelRatio.toFixed(2) } : null; }, get mode() { return mode; }, allowance, fetchStats, get paused() { return paused; } };

function quality(): Quality {
  const p = settings.preset === 'auto' ? (matchMedia('(pointer: coarse)').matches ? 'medium' : 'high') : settings.preset;
  const level = ({ low: 0, medium: 1, high: 2, ultra: 3 } as const)[p];
  return { level, aniso: level >= 2 ? 8 : 2, trees: level >= 1, props: level >= 1, shadows: level >= 1 };
}
function look(id: string): Look { const l = store.looks()[id]; const sp = vehicle(id); return { paint: l?.paint ?? sp.defaultColor, wheel: l?.wheel ?? 'aero', interior: l?.interior ?? '#2a2d33', tint: l?.tint ?? 0.3 }; }
function carName(id: string) { return store.looks()[id]?.name || vehicle(id).name; }
function owns(id: string) { return vehicle(id).priceCents === 0 || ent.cars.includes(id); }
function unitsFor(cc: string): 'kmh' | 'mph' { return settings.units === 'auto' ? regionFor(cc).units : settings.units; }
const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const price = (sku: string) => catalog.items.find((i) => i.sku === sku)?.amountCents ?? 0;

// ───────────── Boot ─────────────
async function boot() {
  document.documentElement.classList.toggle('reduced', settings.reducedMotion);
  const first = !store.seenIntro();
  const intro = playIntro(first, settings.reducedMotion);
  store.setSeenIntro();
  try {
    if (!webglOK()) throw new Error('webgl');
    stage = new Stage(canvas);
    stage.setPreset(settings.preset);
    stage.onContextLost = () => showContextLost();
    stage.onContextRestored = () => { document.querySelector('.ctx-lost')?.remove(); toast('Graphics restored.'); };
  } catch {
    await intro;
    app.append(h('div', { class: 'err-screen' }, h('div', { class: 'glass modal' }, h('h2', {}, 'This device can’t run the 3D drive'), h('p', { class: 'muted' }, 'CitySpawn needs WebGL 2. Try a recent version of Chrome, Safari, Edge or Firefox, or enable hardware acceleration.'), h('button', { class: 'btn', onclick: () => location.reload() }, 'Try again'))));
    return;
  }
  landing = new LandingScene(stage);
  garage = new GarageScene(stage, canvas);
  addEventListener('resize', () => { stage.resize(); worldMap.resize(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { session?.car?.resetClock(); audio.suspend(); if (driving && !paused) pause(true); }
    else { session?.car?.resetClock(); audio.resume(); last = performance.now(); }
  });
  input.onAction = onAction;
  input.onAnyInput = () => { if (driving && !paused) { tookControl = true; hud?.fadeHint(); } };
  requestAnimationFrame(loop);
  api.catalog().then((c) => (catalog = c));
  api.entitlements().then((e) => (ent = e));
  await intro;
  if (params.get('checkout')) return handleCheckoutReturn();
  if (DEV_TRACK) return showExplore(true);
  showLanding();
}
function webglOK() { try { const c = document.createElement('canvas'); return !!c.getContext('webgl2'); } catch { return false; } }
function showContextLost() {
  app.append(h('div', { class: 'scrim ctx-lost' }, h('div', { class: 'modal glass' }, h('h2', {}, 'Graphics paused'), h('p', { class: 'muted' }, 'The browser reset the graphics context. Your car and position are kept.'),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => location.reload() }, 'Reload'), h('button', { class: 'btn primary', onclick: () => { settings.preset = 'low'; store.saveSettings(settings); location.reload(); } }, 'Reload in low graphics')))));
}

// ───────────── Render loop (the only one) ─────────────
let last = performance.now();
function loop(ts: number) {
  requestAnimationFrame(loop);
  const raw = (ts - last) / 1000, dt = Math.min(0.1, raw); last = ts;
  fps.frames++; fps.t += raw; if (fps.t > 1) { fps.value = fps.frames / fps.t; fps.frames = 0; fps.t = 0; }
  if (!stage || stage.lost) return;
  if (mode === 'landing' && landing) { landing.update(stage, dt, settings.reducedMotion); stage.render(landing.scene); }
  else if (mode === 'garage' && garage) { garage.update(stage, dt, settings.reducedMotion); garage.model?.update({ x: -garage.model.spec.wheelbase / 2, y: 0.16, z: 0, yaw: 0, pitch: 0, roll: 0 }, { steerAngle: 0, spin: 0, braking: false, mode: 'D', steer: 0, v: 0 } as any, ts / 1000); (garage as any).pivot && ((garage as any).pivot.rotation.y = 0); stage.render(garage.scene); }
  else if (mode === 'drive' && session?.car) {
    const ctl = paused ? { drive: 0, brake: 0, steer: 0, handbrake: false } : input.read();
    session.paused = paused;
    session.tick(ts, dt, ctl);
    stage.render();
    if (hud) hud.update(session.hud(), dt);
    const s = session.car.s;
    audio.update(s.rpm, Math.abs(s.v) * 3.6, s.slip, ctl.drive, input.horn, paused);
    // Free allowance counts only during active, controlled driving.
    if (!paused && tookControl && !document.hidden && !hasUnlimitedDriving(ent)) {
      const rem = allowance.tick(dt * 1000);
      if (rem <= 30000 && !warned30) { warned30 = true; toast('30 seconds of free driving left today.'); }
      if (rem <= 0 && !upgradeShown) allowanceExpired();
    }
  }
  stage.adapt(dt * 1000);
}

// ───────────── Navigation ─────────────
function clearScreen() { app.innerHTML = ''; mapEl.hidden = true; canvas.style.visibility = 'visible'; if (garage) garage.active = false; }
function nav(active: string) {
  const link = (label: string, fn: () => void, cls = '') => h('button', { class: `btn ${cls}`, onclick: fn, 'aria-current': active === label ? 'page' : null }, label);
  return h('nav', { class: 'nav', 'aria-label': 'Main' },
    h('button', { class: 'logo btn ghost', 'aria-label': 'CitySpawn home', onclick: showLanding, style: { padding: 0 } }, h('img', { src: (import.meta.env.BASE_URL + 'brand/cityspawn-glossy.png'), alt: 'CitySpawn' })),
    h('div', { class: 'links' }, link('Explore', () => showExplore()), link('Garage', () => showGarage()), link('Saved', showSaved, 'hide-sm'), link('Pricing', showPricing, 'hide-sm'), link('Sign In', showAccount)));
}

// ───────────── Landing ─────────────
function showLanding() {
  endDrive(); clearScreen(); mode = 'landing';
  stage.setAtmosphere('blue', 'rain');
  const lastSpot = store.last();
  let chosen: { name: string; detail: string; lat: number; lon: number; cc: string } | null = null;
  const sb = searchBox({ placeholder: 'Search a city, neighborhood or address…', onChoose: (p) => { chosen = p; showExplore(false, p); } });
  sb.field.append(h('button', { class: 'btn icon ghost', 'aria-label': 'Drive near me (asks for your location)', title: 'Drive near me', onclick: driveNearMe }, '◎'));
  const hero = h('main', { class: 'hero' },
    h('div', { class: 'hero-inner' },
      h('h1', {}, 'Drop a pin.', h('br'), h('span', {}, 'Take the wheel.')),
      h('p', { class: 'lead' }, 'Explore real streets anywhere in the world.'),
      sb.el,
      lastSpot ? h('div', { class: 'continue glass' }, h('img', { src: (import.meta.env.BASE_URL + 'brand/symbol.svg'), alt: '', width: 40, height: 40 }),
        h('div', { class: 'meta' }, h('b', {}, lastSpot.street || lastSpot.place), h('span', { class: 'muted', style: { fontSize: '14px' } }, `${lastSpot.place} · ${carName(lastSpot.car)}`)),
        h('button', { class: 'btn primary', onclick: () => restore(lastSpot) }, 'Continue driving')) : null,
      h('div', { class: 'ctas' },
        h('button', { class: `btn ${lastSpot ? '' : 'primary'} lg`, onclick: () => { const p = chosen ?? surprise(); showExplore(false, p, true); } }, 'Drive Free'),
        h('button', { class: 'btn lg', onclick: () => showExplore() }, 'Explore the World')),
      h('p', { class: 'fine' }, '5 minutes free every day. No credit card required.'),
      h('div', { class: 'chips', role: 'group', 'aria-label': 'Quick starts' },
        h('button', { class: 'chip', onclick: () => showExplore(false, surprise()) }, '✦ Surprise me'),
        h('button', { class: 'chip', onclick: driveNearMe }, '◎ Drive near me'),
        h('button', { class: 'chip', onclick: showSaved }, '★ Saved'),
        h('button', { class: 'chip', onclick: () => showExplore() }, '◷ Recently visited'))));
  app.append(hero, nav(''), h('p', { class: 'scene-label' }, 'Live render · illustrative street, not a real place'));
}

function driveNearMe() {
  if (!navigator.geolocation) return toast('Location isn’t available in this browser. Search instead.');
  toast('Asking your browser for your location…');
  navigator.geolocation.getCurrentPosition((p) => showExplore(false, { name: 'Near you', detail: '', lat: p.coords.latitude, lon: p.coords.longitude, cc: '' }), () => toast('Location permission was not granted. Search for a place instead.'), { timeout: 10000, maximumAge: 600000 });
}

// ───────────── Explore (world map) ─────────────
let panelEl: HTMLElement | null = null;
let prepCtl: AbortController | null = null;
function showExplore(devTrack = false, place?: { name: string; detail: string; lat: number; lon: number; cc: string }, autoSpawn = false) {
  endDrive(); clearScreen(); mode = 'explore';
  canvas.style.visibility = 'hidden';
  mapEl.hidden = false;
  worldMap.ensure('midnight');
  worldMap.resize();
  worldMap.onPick = (lat, lon, pl) => selectPlace(lat, lon, pl ? { name: pl.name ?? '', detail: pl.detail ?? '', cc: pl.countryCode ?? '' } : null);
  const sb = searchBox({ placeholder: 'Where do you want to drive?', autofocus: !place && !devTrack, onChoose: (p) => { worldMap.flyTo(p.lat, p.lon, 16); worldMap.drop(p.lat, p.lon, { name: p.name, detail: p.detail, countryCode: p.cc }); } });
  const chips = h('div', { class: 'chips' },
    h('button', { class: 'chip', onclick: () => { const s = surprise(); worldMap.flyTo(s.lat, s.lon, 16); worldMap.drop(s.lat, s.lon, { name: s.name, detail: s.detail, countryCode: s.cc }); } }, '✦ Surprise Me'),
    h('button', { class: 'chip', onclick: driveNearMe }, '◎ Drive Near Me'),
    h('button', { class: 'chip', onclick: showSaved }, '★ Saved Locations'),
    h('button', { class: 'chip', onclick: () => recentsSheet() }, '◷ Recently Visited'),
    h('button', { class: 'chip', onclick: () => popularSheet() }, '◎ Popular Destinations'),
    h('button', { class: 'chip', onclick: () => selectDevTrack(), title: 'Synthetic data for testing; not a real place' }, '⚙ Dev test track'));
  const styleSel = h('select', { 'aria-label': 'Map theme', onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; if (!worldMap.setStyle(v)) (e.target as HTMLSelectElement).value = 'midnight'; } }, ...Object.entries(MAP_STYLES).map(([k, s]) => h('option', { value: k }, s.label + (s.url ? '' : ' (unavailable)'))));
  app.append(nav('Explore'), h('div', { class: 'explore-top' }, sb.el, chips), h('div', { class: 'map-tools' }, styleSel),
    h('div', { class: 'attrib' }, 'Map data © ', h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'OpenStreetMap contributors'), ' · ', h('a', { href: 'https://openmaptiles.org/', target: '_blank', rel: 'noopener' }, '© OpenMapTiles'), ' · ', h('a', { href: 'https://openfreemap.org', target: '_blank', rel: 'noopener' }, 'OpenFreeMap'), ' · Terrain: Mapzen/AWS Terrain Tiles'));
  if (worldMap.failed) app.append(h('div', { class: 'notice glass', style: { position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', padding: '14px' } }, worldMap.failed));
  if (devTrack) selectDevTrack();
  else if (place) { worldMap.flyTo(place.lat, place.lon, 16); worldMap.drop(place.lat, place.lon, { name: place.name, detail: place.detail, countryCode: place.cc }); if (autoSpawn) autoSpawnWhenReady = true; }
}
let autoSpawnWhenReady = false;
const driveAtmo: { tod: TimeOfDay; weather: Weather } = { tod: 'golden', weather: 'clear' };

function selectDevTrack() { selectPlace(TRACK_ORIGIN.lat - 0.0024, TRACK_ORIGIN.lon + 0.0021, { name: 'Development test track', detail: 'Synthetic data for testing, not a real place', cc: '' }, true); }

async function selectPlace(lat: number, lon: number, pl: { name: string; detail: string; cc: string } | null, dev = false) {
  prepCtl?.abort(); prepCtl = new AbortController();
  session?.dispose(); session = null;
  const info = pl ?? { name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, detail: 'Dropped pin', cc: '' };
  pending = { lat, lon, ...info };
  renderPanel('loading', 'Locating your street…');
  // A dropped pin has no country yet: the reverse lookup usually answers first, the map server is the fallback.
  const named = !pl && !dev ? placeFor(lat, lon) : null;
  named?.then((p) => { if (pending && pending.lat === lat && pending.lon === lon) { pending.name = p.name ?? pending.name; pending.detail = p.detail ?? ''; pending.cc ||= p.countryCode ?? ''; renderPanel(); } });
  const countryHint = !info.cc && !dev ? (named ?? placeFor(lat, lon)).then((p) => p.countryCode ?? '', () => '') : undefined;
  const carId = store.car();
  const s = new Session(stage, { lat, lon, country: info.cc, countryHint, place: (info.detail && !info.detail.includes(info.name) && !info.name.includes(info.detail) ? `${info.name}, ${info.detail}` : info.name).slice(0, 80), spec: vehicle(carId), look: look(carId), quality: quality(), testTrack: dev });
  session = s;
  try {
    const sp = await s.prepare((st) => renderPanel('loading', st), prepCtl.signal);
    if (session !== s) return;
    pending.cc ||= s.o.country;
    if (!sp) return renderPanel('none');
    const ll = s.spawnLatLon()!;
    worldMap.showSpawn({ lat, lon }, ll, 90 - (sp.yaw * 180) / Math.PI);
    renderPanel('ready');
    if (autoSpawnWhenReady) { autoSpawnWhenReady = false; spawnHere(); }
  } catch (e: any) {
    if (session === s) renderPanel('error', String(e?.message ?? e));
  }
}

function renderPanel(state?: 'loading' | 'ready' | 'none' | 'error', msg?: string) {
  if (state) (renderPanel as any).state = state, (renderPanel as any).msg = msg;
  state = (renderPanel as any).state; msg = (renderPanel as any).msg;
  if (mode !== 'explore' || !pending) return;
  panelEl?.remove();
  const s = session, sp = s?.spawn;
  const region = regionFor(pending.cc || s?.o.country || '');
  const solar = new Date(Date.now() + (pending.lon / 15) * 3600e3);
  const dev = !!s?.o.testTrack;
  const dirName = sp ? compass(sp.yaw) : '—';
  const far = sp && sp.distance > 150;
  const statusCls = state === 'ready' ? 'ok' : state === 'loading' ? '' : 'err';
  const statusText = state === 'ready' ? (dev ? 'Ready to drive. Synthetic test data.' : 'Ready to drive.') : state === 'none' ? 'No public road found near this pin. Try moving the pin onto a street.' : state === 'error' ? (navigator.onLine === false ? 'You appear to be offline. Reconnect, then retry.' : `Map data couldn’t load (${msg}). The free public map servers get busy; Retry usually works.`) : msg ?? '';
  panelEl = h('aside', { class: 'panel glass', 'aria-label': 'Selected location' },
    h('header', {}, h('div', {}, h('h2', {}, pending.name), h('div', { class: 'muted', style: { fontSize: '14px' } }, pending.detail || (dev ? '' : 'Real-world map data')))),
    dev ? h('p', { class: 'notice' }, 'Development test track: synthetic streets for testing. Not a real location.') : null,
    h('dl', { class: 'kv' },
      h('dt', {}, 'Street'), h('dd', {}, sp?.street || (state === 'loading' ? '…' : '—')),
      h('dt', {}, 'Country'), h('dd', {}, pending.cc || '—'),
      h('dt', {}, 'Local time'), h('dd', { class: 'num', title: 'Estimated from longitude; time zones may differ' }, dev ? '—' : `≈ ${solar.toISOString().slice(11, 16)} (solar)`),
      h('dt', {}, 'Driving side'), h('dd', {}, dev ? 'Right (test)' : pending.cc || s?.o.country ? (region.drivesLeft ? 'Left' : 'Right') : '…'),
      h('dt', {}, 'Vehicle'), h('dd', {}, carName(store.car())),
      h('dt', {}, 'Starting direction'), h('dd', {}, dirName),
      h('dt', {}, 'Environment'), h('dd', {}, dev ? 'Synthetic' : 'Generated from OpenStreetMap · reconstructed scenery')),
    h('div', { class: `status ${statusCls}`, role: 'status', 'aria-live': 'polite' }, h('span', { class: 'dot' }), statusText),
    far ? h('p', { class: 'notice' }, `The nearest drivable road is ${fmtDist(sp!.distance, unitsFor(pending.cc))} from your pin. You’ll be asked to confirm.`) : null,
    h('button', { class: 'btn primary lg', disabled: state !== 'ready', onclick: spawnHere }, 'Spawn Here'),
    h('div', { class: 'row' },
      h('button', { class: 'btn', disabled: !sp?.canFlip, onclick: () => { const n = s!.flipDirection(); if (n) worldMap.showSpawn({ lat: pending!.lat, lon: pending!.lon }, s!.spawnLatLon(), 90 - (n.yaw * 180) / Math.PI); renderPanel(); }, title: sp && !sp.canFlip ? 'One-way street' : 'Flip direction' }, '⇄ Flip direction'),
      h('button', { class: 'btn', onclick: () => garagePicker() }, 'Change Vehicle')),
    h('div', { class: 'row' },
      h('button', { class: 'btn', disabled: state !== 'ready', onclick: savePendingLocation }, 'Save Location'),
      h('button', { class: 'btn', onclick: () => toast('Pick your destination: search or click the map after spawning, or use “Explore a trip” from the pause menu.') }, 'Set Destination')),
    state === 'error' ? h('button', { class: 'btn', onclick: () => selectPlace(pending!.lat, pending!.lon, pending, dev) }, 'Retry') : null);
  app.append(panelEl);
}
function compass(yaw: number) { const deg = (90 - (yaw * 180) / Math.PI + 360) % 360; return ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'][Math.round(deg / 45) % 8] + ' ↑'; }

async function savePendingLocation() {
  if (!session?.spawn || !pending) return;
  const nick = await promptDialog('Save location', 'Private nickname', pending.name);
  if (!nick) return;
  const ll = session.spawnLatLon()!;
  const sp = session.spawn;
  store.addSaved(spotFrom(nick, ll.lat, ll.lon, sp.y, sp.yaw, sp.roadId, sp.street));
  toast('Saved on this device.');
}
function spotFrom(nickname: string, lat: number, lon: number, y: number, yaw: number, roadId: number, street: string): SavedSpot {
  return { id: crypto.randomUUID(), nickname, createdAt: Date.now(), lat, lon, y, yaw, roadId, street, place: session?.o.place ?? pending?.name ?? '', country: session?.o.country ?? pending?.cc ?? '', car: store.car(), camera: session?.rig.mode ?? 'chase', tod: stage.tod, weather: stage.weather, dev: !!session?.o.testTrack, dataVersion: session?.world.chunks.values().next().value?.data?.fetchedAt ?? '' };
}

async function spawnHere() {
  const s = session; if (!s?.spawn || !pending) return;
  if (s.spawn.distance > 150 && !(await confirmDialog('Move to the nearest road?', `Your pin isn’t on a drivable public road. The nearest one, ${s.spawn.street || 'an unnamed road'}, is ${fmtDist(s.spawn.distance, unitsFor(pending.cc))} away.`, 'Start there'))) return;
  if (!s.o.testTrack) store.addRecent({ name: pending.name, detail: pending.detail, lat: pending.lat, lon: pending.lon, cc: pending.cc });
  // Fly-down: real loading keeps running underneath; skippable.
  const ll = s.spawnLatLon()!;
  if (settings.flyDown && !settings.reducedMotion && worldMap.map && !s.o.testTrack) {
    const skip = { skipped: false };
    const b = h('button', { class: 'btn', style: { position: 'fixed', bottom: '40px', left: '50%', transform: 'translateX(-50%)', zIndex: '40' }, onclick: () => (skip.skipped = true) }, 'Skip');
    panelEl?.remove(); app.append(b);
    await worldMap.flyDown(ll.lat, ll.lon, 90 - (s.spawn.yaw * 180) / Math.PI, skip);
    b.remove();
  }
  startDrive(s);
}

// ───────────── Driving ─────────────
function startDrive(s: Session) {
  clearScreen(); mode = 'drive';
  stage.setAtmosphere(driveAtmo.tod, driveAtmo.weather);
  s.start(look(store.car()), settings.traffic);
  s.car!.sensitivity = settings.steer;
  s.rig.reducedMotion = settings.reducedMotion;
  s.units = unitsFor(s.o.country);
  driving = true; paused = false; tookControl = false; upgradeShown = false; warned30 = allowance.remainingMs <= 30000;
  input.enabled = true; input.clear();
  hud = buildHud(s);
  app.append(hud.el);
  stage.resize();
  // Audio may start only after a user gesture; Spawn Here was one.
  try { audio.start(s.o.spec); audio.setVolume(settings.volume); } catch {}
  if (!hasUnlimitedDriving(ent) && allowance.remainingMs <= 0) allowanceExpired();
  saveLast();
  const stats = store.stats(); stats.drives++; if (s.o.country && !stats.countries.includes(s.o.country)) { /* only marked after real driving */ } store.setStats(stats);
}
function endDrive() {
  if (session && driving) { saveLast(); recordStats(); }
  driving = false; paused = false; input.enabled = false; input.clear();
  audio.stop();
  if (mode === 'drive' || session?.car) { session?.dispose(); session = null; }
  hud = null;
}
function saveLast() {
  const s = session; if (!s?.car || s.o.testTrack) return;
  const snap = s.snapshot();
  store.setLast({ ...spotFrom('Last drive', snap.lat, snap.lon, snap.y, snap.yaw, snap.roadId, snap.street), camera: snap.camera });
}
function recordStats() {
  const s = session; if (!s || s.o.testTrack) return;
  const st = store.stats();
  st.distanceM += s.distance;
  if (s.distance > 50) {
    if (s.o.country && !st.countries.includes(s.o.country)) st.countries.push(s.o.country);
    if (s.o.place && !st.places.includes(s.o.place)) st.places.push(s.o.place);
  }
  for (const [name, m] of s.streetLog) if (m > 50 && !st.streets.includes(name)) st.streets.push(name);
  st.streets = st.streets.slice(-2000);
  store.setStats(st);
  s.distance = 0; s.streetLog.clear();
}

function onAction(a: string) {
  if (mode !== 'drive' || !session) return;
  if (a === 'pause') return pause(!paused);
  if (paused) return;
  if (a === 'camera') { const m = session.cycleCamera(); toast(`Camera: ${m}`); }
  else if (a === 'recover') { session.recover(); toast('Returned to the last safe road.'); }
  else if (a === 'lights') session.toggleLights();
  else if (a === 'map') { pause(true); tripSheet(); }
  else if (a === 'horn') input.horn = true;
  else if (a === 'postcard') postcard();
}

function pause(on: boolean) {
  if (!session?.car) return;
  paused = on; input.clear(); session.car.resetClock();
  document.querySelector('.pause-menu')?.remove();
  if (on) {
    saveLast();
    const m = modal(h('div', { class: 'pause-menu' },
      h('header', {}, h('h2', {}, 'Paused'), h('button', { class: 'btn icon', 'aria-label': 'Resume', onclick: () => m.close() }, '✕')),
      h('button', { class: 'btn primary lg', onclick: () => m.close() }, 'Resume'),
      h('button', { class: 'btn', onclick: () => { m.close(); saveCorner(); } }, '★ Save this corner'),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { m.close(); pause(true); tripSheet(); } }, 'Explore a trip'), h('button', { class: 'btn', onclick: () => { m.close(); postcard(); } }, 'Postcard')),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { m.close(); settingsSheet(); } }, 'Settings'), h('button', { class: 'btn', onclick: () => { m.close(); session?.recover(); } }, 'Recover car (R)')),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { m.close(); showExplore(); } }, 'World map'), h('button', { class: 'btn', onclick: () => { m.close(); showLanding(); } }, 'Exit to home'))), { label: 'Paused', onClose: () => { if (paused && !upgradeShown) pause(false); } });
  }
}

async function saveCorner() {
  const s = session; if (!s?.car) return;
  pause(true); document.querySelector('.scrim')?.remove();
  const nick = await promptDialog('Return to this corner', 'Private nickname (only on this device)', s.hud().street);
  if (nick) { const snap = s.snapshot(); store.addSaved({ ...spotFrom(nick, snap.lat, snap.lon, snap.y, snap.yaw, snap.roadId, snap.street), camera: snap.camera }); toast('Corner saved. Find it under Saved.'); }
  pause(false);
}

async function restore(spot: SavedSpot) {
  endDrive();
  store.setCar(owns(spot.car) ? spot.car : 'coupe');
  driveAtmo.tod = spot.tod ?? 'golden'; driveAtmo.weather = spot.weather ?? 'clear';
  clearScreen(); mode = 'explore'; canvas.style.visibility = 'hidden';
  const overlay = loadingOverlay(spot.nickname || spot.street);
  app.append(overlay.el);
  const s = new Session(stage, { lat: spot.lat, lon: spot.lon, country: spot.country, place: spot.place, spec: vehicle(store.car()), look: look(store.car()), quality: quality(), testTrack: !!spot.dev, yawHint: spot.yaw, exact: { y: spot.y, yaw: spot.yaw, roadId: spot.roadId } });
  session = s;
  try {
    const sp = await s.prepare(overlay.stage);
    if (!sp) { overlay.fail('No drivable road found here anymore. The map may have changed.'); return; }
    if (sp.roadId !== spot.roadId) toast('The map changed since you saved this spot, so you start on the nearest valid road.');
    overlay.el.remove(); canvas.style.visibility = 'visible';
    startDrive(s);
    s.rig.mode = spot.camera ?? 'chase';
  } catch (e: any) { overlay.fail(`Map data couldn’t load (${e?.message ?? e}).`, () => restore(spot)); }
}

function loadingOverlay(title: string) {
  const steps = ['Locating your street…', 'Loading nearby roads…', 'Building your neighborhood…', 'Preparing your vehicle…', 'Ready to drive.'];
  const ul = h('ul', { class: 'stages' }, ...steps.map((s) => h('li', { class: 'todo' }, s)));
  const err = h('p', { class: 'notice', hidden: true });
  const actions = h('div', { class: 'row', hidden: true });
  const el = h('div', { class: 'loading', role: 'status', 'aria-live': 'polite' }, h('div', { class: 'card glass' }, h('img', { src: (import.meta.env.BASE_URL + 'brand/symbol.svg'), alt: '', width: 48 }), h('b', {}, title), ul, err, actions));
  return {
    el,
    stage: (s: string) => { const i = steps.indexOf(s); ul.querySelectorAll('li').forEach((li, k) => (li.className = k < i ? 'done' : k === i ? 'now' : 'todo')); },
    fail: (msg: string, retry?: () => void) => { err.hidden = false; err.textContent = msg; actions.hidden = false; actions.innerHTML = ''; if (retry) actions.append(h('button', { class: 'btn primary', onclick: () => { el.remove(); retry(); } }, 'Retry')); actions.append(h('button', { class: 'btn', onclick: () => showExplore() }, 'Pick another spot'), h('button', { class: 'btn', onclick: () => { settings.preset = 'low'; store.saveSettings(settings); stage.setPreset('low'); toast('Lightweight mode on.'); } }, 'Lightweight mode')); },
  };
}

function buildHud(s: Session) {
  const street = h('b', {}, '…'), place = h('small', {}, s.o.place), dest = h('small', {});
  const speed = h('span', { class: 'num' }, '0'), unit = h('small', {}, s.units === 'mph' ? 'MPH' : 'KM/H'), gear = h('span', { class: 'gear num' }, 'P'), lights = h('span', { title: 'Headlights (F)' }, '');
  const rpm = h('i', { style: { transform: 'scaleX(0)' } });
  const timer = h('div', { class: 'tc glass num', hidden: hasUnlimitedDriving(ent), 'aria-label': 'Free time remaining today' });
  const mm = h('canvas', { 'aria-label': 'Minimap, heading up, north marked N', role: 'img' }) as HTMLCanvasElement;
  const minimap = new Minimap(mm);
  const camBtn = tooltip(h('button', { class: 'btn icon', 'aria-label': 'Change camera (C)', onclick: () => onAction('camera') }, '◉'), 'Change camera (C): chase, hood, cockpit, orbit. Drag the view to look around.');
  const edge = h('div', { class: 'edge-warn glass', hidden: true });
  const touch = h('div', { class: 'touch', hidden: !matchMedia('(pointer: coarse)').matches });
  const resetTouch = mountTouch(touch, input, settings.touchSize);
  const hint = settings.hints ? h('div', { class: 'hint glass' }, matchMedia('(pointer: coarse)').matches ? 'Hold Gas to drive, use ◀ ▶ to steer. Brake again at a stop to reverse.' : h('span', {}, h('kbd', {}, 'W'), '/', h('kbd', {}, '↑'), ' drive · ', h('kbd', {}, 'A'), h('kbd', {}, 'D'), ' steer · ', h('kbd', {}, 'S'), ' brake, then reverse · ', h('kbd', {}, 'C'), ' camera · ', h('kbd', {}, 'R'), ' recover · ', h('kbd', {}, 'Esc'), ' pause')) : null;
  const el = h('div', { class: 'hud' },
    h('div', { class: 'tl glass' }, street, place, dest),
    timer,
    h('div', { class: 'tr' }, h('button', { class: 'btn icon', 'aria-label': 'Pause (Esc)', onclick: () => pause(true) }, 'Ⅱ'), h('button', { class: 'btn icon', 'aria-label': 'Settings', onclick: () => { pause(true); document.querySelector('.scrim')?.remove(); settingsSheet(); } }, '⚙'), camBtn, h('button', { class: 'btn icon', 'aria-label': 'World map (M)', onclick: () => onAction('map') }, '⌖')),
    h('div', { class: 'bl' }, mm),
    h('div', { class: 'br glass' }, h('div', { class: 'speed' }, speed, unit), h('div', { class: 'rpm', 'aria-hidden': 'true' }, rpm), h('div', { class: 'gearrow' }, lights, h('span', {}, 'Gear'), gear)),
    edge, touch, hint,
    h('div', { class: 'attrib' }, '© ', h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'OpenStreetMap contributors'), ...(s.o.testTrack ? [' · Synthetic test track'] : [' · ', h('a', { href: 'https://openmaptiles.org/', target: '_blank', rel: 'noopener' }, '© OpenMapTiles'), ' · ', h('a', { href: 'https://openfreemap.org', target: '_blank', rel: 'noopener' }, 'OpenFreeMap'), ' · Reconstructed scenery'])));
  let mmT = 0, hudT = 0;
  return {
    el,
    fadeHint() { if (hint && hint.style.opacity !== '0') { setTimeout(() => (hint.style.opacity = '0'), 2500); setTimeout(() => hint.remove(), 3600); } },
    update(d: Hud, dt: number) {
      hudT += dt;
      if (hudT > 0.1) {
        hudT = 0;
        street.textContent = d.street;
        speed.textContent = String(Math.round(d.speed));
        gear.textContent = d.gear;
        rpm.style.transform = `scaleX(${Math.min(1, d.rpm / d.redline).toFixed(3)})`;
        lights.textContent = d.lights ? '◐ Lights' : '';
        dest.textContent = d.destination ? `→ ${d.destination}${d.destDistance !== null ? ' · ' + fmtDist(d.destDistance, d.units) : ''}${d.offRoute ? ' · rerouting' : ''}` : '';
        if (!hasUnlimitedDriving(ent)) { const r = Math.ceil(allowance.remainingMs / 1000); timer.textContent = `Free today ${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; timer.hidden = false; } else timer.hidden = true;
        edge.hidden = !(d.loadingAhead || d.failedAhead);
        if (d.failedAhead) { if (!edge.dataset.f) { edge.dataset.f = '1'; edge.innerHTML = ''; edge.append(h('span', {}, 'Streets ahead didn’t load.'), h('button', { class: 'btn', onclick: () => s.world.retryFailed() }, 'Retry'), h('button', { class: 'btn', onclick: () => { s.car!.place({ ...s.car!.s, yaw: s.car!.s.yaw + Math.PI }); } }, 'U-turn')); } }
        else if (d.loadingAhead) { edge.dataset.f = ''; edge.textContent = 'Loading streets ahead… slowing down safely'; }
      }
      mmT += dt;
      if (mmT > 1 / 20 && s.car) { mmT = 0; minimap.draw(s.world.index, s.car.s.x, s.car.s.z, s.car.s.yaw, s.route, s.dest ? [s.dest.x, s.dest.z] : null, savedNear(s), d.loadingAhead); }
    },
    reset: resetTouch,
  };
}
function savedNear(s: Session): [number, number][] { return store.saved().slice(0, 50).map((sp) => s.frame.toLocal(sp.lat, sp.lon)).filter(([x, z]) => Math.hypot(x - s.car!.s.x, z - s.car!.s.z) < 600); }

function allowanceExpired() {
  if (!session?.car) return;
  upgradeShown = true; paused = true; input.clear(); session.car.resetClock();
  saveLast();
  const day = catalog.items.find((i) => i.sku === 'day_pass')!, unl = catalog.items.find((i) => i.sku === 'unlimited')!;
  const resetAt = new Date(Allowance.nextResetMs(Date.now()));
  const m = modal(h('div', {},
    h('header', {}, h('h2', {}, 'Enjoying the drive?')),
    h('p', { class: 'muted' }, 'You’ve used today’s 5 free minutes. Keep exploring with unlimited driving.'),
    h('p', { class: 'fine' }, `Your car is parked exactly where you stopped. Free time resets at ${resetAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (00:00 UTC).`),
    h('div', { class: 'compare' },
      h('div', { class: 'glass' }, h('b', {}, 'Day Pass'), h('div', { class: 'speed', style: { fontSize: '32px' } }, money(day.amountCents)), h('p', { class: 'muted' }, '24 hours of unlimited driving. One-time payment, no renewal.'), h('button', { class: 'btn primary', onclick: () => { m.close(); buy('day_pass'); } }, `Pay ${money(day.amountCents)}`)),
      h('div', { class: 'glass' }, h('b', {}, 'Unlimited'), h('div', { class: 'speed', style: { fontSize: '32px' } }, money(unl.amountCents)), h('p', { class: 'muted' }, 'Pay once. Drive forever. No subscription.'), h('button', { class: 'btn primary', onclick: () => { m.close(); buy('unlimited'); } }, `Pay ${money(unl.amountCents)}`))),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { m.close(); showLanding(); } }, 'Come back tomorrow'), h('button', { class: 'btn', onclick: () => { m.close(); showExplore(); } }, 'World map'), h('button', { class: 'btn', onclick: () => { m.close(); showGarage(); } }, 'Garage'))), { label: 'Free time used', dismissable: false });
}

// ───────────── Trips / destination ─────────────
function tripSheet() {
  const s = session; if (!s?.car) return;
  const sb = searchBox({ placeholder: 'Destination: street, landmark or coordinates', near: () => s.latLonNow(), autofocus: true, onChoose: (p) => { const d = Math.hypot(...(s.frame.toLocal(p.lat, p.lon).map((v, i) => v - (i ? s.car!.s.z : s.car!.s.x)) as [number, number])); if (d > 8000) toast('That’s far. The route builds as streets stream in along the way.'); s.setDestination(p.lat, p.lon, p.name); m.close(); toast(s.route ? 'Route ready. Follow the minimap.' : 'Destination set. Drive toward the marker; the route appears as streets load.'); } });
  const m = modal(h('div', {}, h('header', {}, h('h2', {}, 'Explore a trip'), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')), h('p', { class: 'muted' }, 'Pick a destination. The minimap shows a suggested route over real one-way rules and reroutes if you miss a turn. You can always drive anywhere.'), sb.el,
    s.dest ? h('button', { class: 'btn', onclick: () => { s.clearDestination(); m.close(); } }, 'Clear destination') : null), { label: 'Explore a trip', onClose: () => pause(false) });
}

function postcard() {
  const s = session; if (!s?.car) return;
  stage.render();
  const shot = canvas.toDataURL('image/jpeg', 0.92);
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 800; const g = c.getContext('2d')!;
    const r = Math.max(1200 / img.width, 800 / img.height); g.drawImage(img, (1200 - img.width * r) / 2, (800 - img.height * r) / 2, img.width * r, img.height * r);
    const gr = g.createLinearGradient(0, 560, 0, 800); gr.addColorStop(0, 'rgba(7,17,31,0)'); gr.addColorStop(1, 'rgba(7,17,31,.9)'); g.fillStyle = gr; g.fillRect(0, 560, 1200, 240);
    const city = s.o.place.split(',').slice(-2).join(',').trim() || 'Somewhere on Earth';
    g.fillStyle = '#fff'; g.font = '700 52px Inter, system-ui'; g.fillText(city, 48, 720);
    g.fillStyle = '#A9B9D0'; g.font = '500 26px Inter, system-ui'; g.fillText(`${carName(store.car())}${includeDist ? ' · ' + fmtDist(store.stats().distanceM + s.distance, s.units) + ' driven' : ''}`, 48, 762);
    const logo = new Image(); logo.onload = () => { g.drawImage(logo, 1200 - 300, 690, 260, 87); preview(c); }; logo.src = (import.meta.env.BASE_URL + 'brand/cityspawn-glossy.png');
  };
  img.src = shot;
  let includeDist = false;
  function preview(c: HTMLCanvasElement) {
    const url = c.toDataURL('image/jpeg', 0.9);
    const m = modal(h('div', {}, h('header', {}, h('h2', {}, 'Postcard preview'), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')),
      h('img', { src: url, alt: 'Postcard preview', style: { width: '100%', borderRadius: '12px' } }),
      h('p', { class: 'fine' }, 'Shows the city and your car only. No street address or exact location is included.'),
      h('label', { class: 'switch' }, 'Include distance driven', h('input', { type: 'checkbox', checked: includeDist, onchange: (e: Event) => { includeDist = (e.target as HTMLInputElement).checked; m.close(); postcard(); } })),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: url, download: 'cityspawn-postcard.jpg' }, 'Download'),
        h('button', { class: 'btn primary', onclick: async () => { try { const blob = await (await fetch(url)).blob(); await navigator.share({ files: [new File([blob], 'cityspawn-postcard.jpg', { type: 'image/jpeg' })], title: 'CitySpawn postcard' }); } catch { toast('Sharing isn’t available here. Use Download instead.'); } } }, 'Share…'))), { label: 'Postcard', wide: true });
  }
}

// ───────────── Saved ─────────────
function showSaved() {
  const list = h('div', { class: 'list' });
  const draw = () => {
    list.innerHTML = '';
    const items = store.saved();
    if (!items.length) list.append(h('p', { class: 'muted' }, 'No saved corners yet. While driving, press Esc and choose “Save this corner”.'));
    for (const sp of items) {
      const more = h('button', { class: 'btn icon ghost', 'aria-label': `More actions for ${sp.nickname}`, 'aria-haspopup': 'menu' }, '…');
      more.addEventListener('click', () => contextMenu(more, [
        { label: 'Rename', run: async () => { const n = await promptDialog('Rename', 'Nickname', sp.nickname); if (n) { store.renameSaved(sp.id, n); draw(); } } },
        { label: 'Delete', run: async () => { if (await confirmDialog('Delete saved corner?', `“${sp.nickname}” will be removed from this device. This can’t be undone.`, 'Delete', true)) { store.deleteSaved(sp.id); draw(); } } },
      ]));
      list.append(h('div', { class: 'item' }, h('div', { class: 'meta' }, h('b', {}, sp.nickname), h('span', { class: 'muted', style: { fontSize: '13px' } }, [sp.street, sp.place].filter(Boolean).join(' · '))),
        h('button', { class: 'btn primary', onclick: () => { m.close(); restore(sp); } }, 'Drive'), h('div', {}, more)));
    }
  };
  draw();
  const st = store.stats();
  const recents = store.recents();
  const m = modal(h('div', {},
    h('header', {}, h('h2', {}, 'Saved'), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')),
    h('p', { class: 'fine' }, 'Saved on this device only. Sign in to keep them in the cloud.'), list,
    h('h3', { style: { marginTop: '18px' } }, 'Your map'),
    h('div', { class: 'stats' }, h('div', {}, h('b', { class: 'num' }, fmtDist(st.distanceM, settings.units === 'mph' ? 'mph' : 'kmh')), 'driven'), h('div', {}, h('b', { class: 'num' }, String(st.countries.length)), 'countries'), h('div', {}, h('b', { class: 'num' }, String(st.places.length)), 'places'), h('div', {}, h('b', { class: 'num' }, String(st.streets.length)), 'streets')),
    h('p', { class: 'fine' }, 'Places are marked only after you actually drive there.'),
    recents.length ? h('div', {}, h('h3', { style: { marginTop: '14px' } }, 'Recently visited'), h('div', { class: 'chips', style: { justifyContent: 'flex-start' } }, ...recents.map((r) => h('button', { class: 'chip', onclick: () => { m.close(); showExplore(false, r); } }, r.name)))) : null,
    h('div', { class: 'row', style: { marginTop: '14px' } }, h('button', { class: 'btn', onclick: () => { m.close(); showExplore(false, surprise()); } }, 'Start somewhere new'),
      h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog('Delete local history?', 'Removes saved corners, recents, stats and settings from this device. This can’t be undone.', 'Delete everything', true)) { store.wipe(); m.close(); toast('Local data deleted.'); showLanding(); } } }, 'Delete my local data'))), { label: 'Saved', wide: true });
}
function recentsSheet() { const r = store.recents(); if (!r.length) return toast('No recent places yet.'); popularSheet(r, 'Recently visited'); }
function popularSheet(items = SUGGESTIONS as { name: string; detail: string; lat: number; lon: number; cc: string }[], title = 'Popular destinations') {
  const m = modal(h('div', {}, h('header', {}, h('h2', {}, title), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')),
    title.startsWith('Popular') ? h('p', { class: 'fine' }, 'Suggestions only. You can drive anywhere: search or drop a pin.') : null,
    h('div', { class: 'list' }, ...items.map((p) => h('button', { class: 'item', style: { cursor: 'pointer', textAlign: 'left' }, onclick: () => { m.close(); worldMap.flyTo(p.lat, p.lon, 16); worldMap.drop(p.lat, p.lon, { name: p.name, detail: p.detail, countryCode: p.cc }); } }, h('div', { class: 'meta' }, h('b', {}, p.name), h('span', { class: 'muted' }, p.detail)))))), { label: title });
}

// ───────────── Garage ─────────────
let garageSel = store.car();
function showGarage(sub?: string) {
  endDrive(); clearScreen(); mode = 'garage'; garage!.active = true;
  const id = garageSel, spec = vehicle(id), lk = look(id);
  garage!.show(spec, lk); garage!.spin = true; garage!.interior = sub === 'Interior';
  const crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' }, h('button', { onclick: () => showGarage() }, 'Garage'), '›', h('button', { onclick: () => showGarage(), 'aria-current': sub ? null : 'page' }, carName(id)), sub ? '›' : '', sub ? h('span', { 'aria-current': 'page' }, sub) : '');
  const saveLook = (patch: Partial<Look & { name: string }>) => { store.setLook(id, { ...look(id), name: store.looks()[id]?.name, ...patch }); };
  const swatches = h('div', { class: 'swatches', role: 'group', 'aria-label': 'Paint' }, ...PAINTS.map((c) => h('button', { 'aria-label': `Paint ${c}`, 'aria-pressed': String(lk.paint === c), style: { background: c }, onclick: () => { saveLook({ paint: c }); showGarage(sub); } })));
  const name = h('input', { type: 'text', value: carName(id), maxlength: 30, 'aria-label': 'Car name', onchange: (e: Event) => { saveLook({ name: (e.target as HTMLInputElement).value.trim() || undefined }); toast('Name saved.'); } });
  const owned = owns(id);
  const sku = `car_${id}`;
  const testDrive = () => { garageSel = id; store.setCar(id); const last = store.last(); const p = last ? { name: last.place, detail: last.street, lat: last.lat, lon: last.lon, cc: last.country } : surprise(); toast(owned ? '' : 'Test drive: a short preview of this car.'); showExplore(false, p, true); };
  const side = h('aside', { class: 'side glass', 'aria-label': 'Vehicle details' },
    h('h2', {}, carName(id)), h('p', { class: 'muted' }, spec.tagline),
    h('div', { class: 'specs num' }, h('span', {}, 'Mass'), `${spec.mass} kg`, h('span', {}, 'Wheelbase'), `${spec.wheelbase} m`, h('span', {}, 'Peak torque'), `${spec.peakTorque} Nm`, h('span', {}, 'Gears'), `${spec.gears.length}-speed auto`, h('span', {}, 'Drive'), spec.driveBias >= 1 ? 'Front' : spec.shape === 'midengine' ? 'Rear (mid-engine)' : 'Rear', h('span', {}, 'Steering lock'), `${spec.lockDeg}°`),
    h('label', { class: 'field' }, 'Name', name),
    h('div', {}, h('div', { class: 'fine' }, 'Paint'), swatches),
    h('label', { class: 'field' }, 'Wheels', h('select', { onchange: (e: Event) => { saveLook({ wheel: (e.target as HTMLSelectElement).value as Look['wheel'] }); showGarage(sub); } }, ...(['aero', 'spoke', 'classic'] as const).map((w) => h('option', { value: w, selected: lk.wheel === w }, w[0].toUpperCase() + w.slice(1))))),
    h('label', { class: 'field' }, 'Interior', h('select', { onchange: (e: Event) => { saveLook({ interior: (e.target as HTMLSelectElement).value }); showGarage('Interior'); } }, ...[['#2a2d33', 'Graphite'], ['#6b4a35', 'Saddle'], ['#cfc8bb', 'Linen'], ['#3a2f55', 'Violet']].map(([v, l]) => h('option', { value: v, selected: lk.interior === v }, l)))),
    h('label', { class: 'field' }, `Window tint`, h('input', { type: 'range', min: 0, max: 1, step: 0.1, value: lk.tint, 'aria-label': 'Window tint', onchange: (e: Event) => { saveLook({ tint: +(e.target as HTMLInputElement).value }); showGarage(sub); } })),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => showGarage(sub === 'Interior' ? undefined : 'Interior') }, sub === 'Interior' ? 'Exterior view' : 'Inspect interior'), h('button', { class: 'btn', onclick: () => { audio.stop(); audio.start(spec); audio.setVolume(settings.volume); let r = spec.idleRpm; const iv = setInterval(() => { r = Math.min(spec.redline, r + 300); audio.update(r, 0, 0, 1, false, false); }, 50); setTimeout(() => { clearInterval(iv); audio.stop(); }, 1600); } }, '♪ Hear engine')),
    owned ? h('button', { class: 'btn primary', onclick: () => { store.setCar(id); toast(`${carName(id)} equipped.`); } }, store.car() === id ? 'Equipped ✓' : 'Equip') :
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => buy(sku) }, `Buy ${money(price(sku) || spec.priceCents)}`)),
    h('button', { class: 'btn', onclick: testDrive }, owned ? 'Drive' : 'Test drive'),
    !owned ? h('p', { class: 'fine' }, 'Permanent purchase, usable everywhere, even after a pass ends.') : null);
  const car = h('div', { class: 'carousel', role: 'group', 'aria-label': 'Vehicles' }, ...VEHICLES.map((v) => h('button', { 'aria-pressed': String(v.id === id), onclick: () => { garageSel = v.id; showGarage(); } }, h('b', {}, carName(v.id)), h('div', { class: 'fine' }, owns(v.id) ? (store.car() === v.id ? 'Equipped' : 'Owned') : money(price(`car_${v.id}`) || v.priceCents)))));
  app.append(nav('Garage'), h('div', { class: 'garage' }, h('div', { class: 'top' }, crumbs), h('div'), car, side));
}
function garagePicker() {
  const m = modal(h('div', {}, h('header', {}, h('h2', {}, 'Choose vehicle'), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')),
    h('div', { class: 'list' }, ...VEHICLES.map((v) => h('div', { class: 'item' }, h('div', { class: 'meta' }, h('b', {}, carName(v.id)), h('span', { class: 'muted' }, v.tagline)),
      owns(v.id) ? h('button', { class: 'btn primary', onclick: () => { store.setCar(v.id); m.close(); if (pending && session) { const p = pending; selectPlace(p.lat, p.lon, p, session.o.testTrack); } } }, store.car() === v.id ? 'Selected' : 'Select') : h('button', { class: 'btn', onclick: () => { m.close(); garageSel = v.id; showGarage(); } }, money(v.priceCents)))))), { label: 'Choose vehicle' });
}

// ───────────── Pricing & checkout ─────────────
function showPricing() {
  const day = catalog.items.find((i) => i.sku === 'day_pass')!, unl = catalog.items.find((i) => i.sku === 'unlimited')!;
  let i = 1;
  const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Plan', 'data-i': '1' }, h('span', { class: 'pill', 'aria-hidden': 'true' }));
  const b0 = h('button', { role: 'radio', 'aria-checked': 'false' }, 'Day Pass'), b1 = h('button', { role: 'radio', 'aria-checked': 'true' }, 'Unlimited');
  seg.append(b0, b1);
  const odo = h('div', { class: 'odo num', 'aria-hidden': 'true' });
  const priceSr = h('span', { class: 'sr' });
  const badge = h('div', {});
  const dur = h('div', { class: 'muted' });
  const bens = h('ul', { class: 'benefits' });
  const cta = h('button', { class: 'btn primary lg' });
  const reason = h('p', { class: 'fine' });
  const setOdo = (cents: number) => {
    const s = money(cents);
    odo.innerHTML = '';
    for (const ch of s) {
      if (!/\d/.test(ch)) { odo.append(h('span', {}, ch)); continue; }
      const col = h('span', { class: 'col' }, ...'0123456789'.split('').map((d) => h('span', {}, d)));
      odo.append(col);
      requestAnimationFrame(() => (col.style.transform = `translateY(-${+ch}em)`));
    }
    priceSr.textContent = s;
  };
  const draw = () => {
    const it = i ? unl : day;
    seg.dataset.i = String(i); b0.setAttribute('aria-checked', String(i === 0)); b1.setAttribute('aria-checked', String(i === 1));
    setOdo(it.amountCents);
    badge.innerHTML = ''; badge.append(h('span', { class: 'badge' }, 'One-time'));
    dur.textContent = i ? 'Lifetime access · no subscription' : '24 hours from confirmed payment · no auto-renewal';
    bens.innerHTML = '';
    for (const b of i ? ['Lifetime unlimited driving', 'Worldwide access, current and future locations', 'Advanced weather and time-of-day controls', 'Cloud saves', 'Unlimited road trips, no mileage limits', 'No recurring payments'] : ['24 hours of unlimited driving', 'Worldwide access', 'Advanced weather and time-of-day controls', 'Shows the exact expiry time', 'No automatic renewal']) bens.append(h('li', {}, b));
    cta.textContent = `Pay ${money(it.amountCents)}`;
    cta.onclick = () => buy(it.sku);
    cta.toggleAttribute('disabled', !catalog.checkoutEnabled);
    reason.textContent = catalog.checkoutEnabled ? 'Secure hosted checkout by Stripe. CitySpawn never sees your card.' : `Checkout is off: ${catalog.checkoutReason ?? 'not configured'}`;
  };
  b0.onclick = () => { i = 0; draw(); }; b1.onclick = () => { i = 1; draw(); };
  seg.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { i = 1 - i; draw(); (i ? b1 : b0).focus(); } });
  const faq: [string, string][] = [
    ['How does the free allowance work?', 'Every day you get 5 minutes (300 seconds) of driving anywhere in the world. The clock runs only while you are actually driving: not while the world loads, on the map, in the garage, in settings or while paused.'],
    ['When does the allowance reset?', 'At 00:00 UTC every day.'],
    ['What does the Day Pass include?', '24 hours of unlimited driving worldwide from the moment payment is confirmed, with advanced weather and time-of-day controls. It shows the exact expiry time and never renews.'],
    ['Does Unlimited renew?', 'No. Unlimited is a single one-time payment with no subscription.'],
    ['Are premium cars included?', 'No. Premium cars are separate optional one-time purchases and stay yours permanently.'],
    ['How do I restore purchases?', 'Sign in with the same account on any device; purchases are restored from our server automatically.'],
    ['Where can I drive?', 'Anywhere with public road data in OpenStreetMap. Coverage and detail vary by place, and scenery is reconstructed from map data, not photographed.'],
    ['What are the refund terms?', 'Contact support within 14 days of purchase for a refund. A refund removes only the refunded item.'],
  ];
  const m = modal(h('div', {}, h('header', {}, h('h2', {}, 'Pricing'), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')),
    h('div', { class: 'compare' }, h('div', { class: 'glass' }, h('b', {}, 'Free · $0'), h('ul', { class: 'benefits' }, ...['5 minutes of driving every day', 'Worldwide locations', 'Unlimited map browsing and search', 'Starter coupe', 'Local saved locations', 'No account or card required'].map((t) => h('li', {}, t))))),
    seg,
    h('div', { class: 'price-card glass' }, h('div', {}, odo, priceSr), badge, dur, bens, cta, reason),
    h('h3', {}, 'Questions'), ...faq.map(([q, a]) => h('details', { class: 'faq' }, h('summary', {}, q), h('p', {}, a)))), { label: 'Pricing', wide: true });
  draw();
}

async function buy(sku: string) {
  if (!catalog.checkoutEnabled) { toast(`Checkout is off: ${catalog.checkoutReason ?? 'not configured'}`, 5000); return; }
  const s = await api.session();
  if (!s) { toast('Sign in to purchase, so the purchase can be restored on any device.'); showAccount(); return; }
  const it = catalog.items.find((x) => x.sku === sku)!;
  const pay = h('button', { class: 'btn primary lg paybtn' }, `Pay ${money(it.amountCents)}`);
  const m = modal(h('div', { style: { display: 'grid', gap: '14px', textAlign: 'center' } }, h('h2', {}, it.name), h('div', { class: 'wallet', 'aria-hidden': 'true' }, h('div', { class: 'card' }), h('div', { class: 'pocket' })), h('p', { class: 'muted' }, 'You’ll finish on Stripe’s secure checkout page.'), pay), { label: 'Checkout' });
  pay.onclick = async () => { pay.classList.add('loading'); try { location.href = await api.startCheckout(sku); } catch (e: any) { pay.classList.remove('loading'); toast(e.message); m.close(); } };
}

async function handleCheckoutReturn() {
  const st = params.get('checkout'), sid = params.get('session_id') ?? '';
  history.replaceState(null, '', location.pathname);
  showLanding();
  if (st === 'cancel') { toast('Checkout canceled. You weren’t charged.', 5000); return; }
  const status = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' }, 'Verifying payment…');
  const wallet = h('div', { class: 'wallet', 'aria-hidden': 'true' }, h('div', { class: 'card' }), h('div', { class: 'pocket' }));
  const actions = h('div', { class: 'row' });
  const m = modal(h('div', { style: { display: 'grid', gap: '14px', textAlign: 'center', justifyItems: 'center' } }, wallet, status, actions), { label: 'Payment status' });
  // Never show success from the redirect alone: poll the server, which only marks paid after the signed webhook.
  for (let i = 0; i < 40; i++) {
    let r: Awaited<ReturnType<typeof api.checkoutStatus>> | null = null;
    try { r = await api.checkoutStatus(sid); } catch { r = null; }
    if (r?.state === 'paid') {
      ent = await api.entitlements();
      wallet.classList.add('settled'); status.replaceWith(h('div', { class: 'check', 'aria-hidden': 'true' }, '✓'), h('b', {}, 'Payment Successful'));
      actions.append(h('button', { class: 'btn primary', onclick: () => { m.close(); const l = store.last(); l ? restore(l) : showExplore(); } }, 'Drive Now'), r.sku?.startsWith('car_') ? h('button', { class: 'btn', onclick: () => { m.close(); garageSel = r!.sku!.slice(4); showGarage(); } }, 'Equip Vehicle') : '');
      return;
    }
    if (r?.state === 'failed') { status.textContent = 'Payment failed. You weren’t charged.'; return; }
    if (r?.state === 'canceled') { status.textContent = 'Checkout was canceled.'; return; }
    await new Promise((res) => setTimeout(res, 1500));
  }
  status.textContent = 'Still verifying. Your purchase will appear automatically once confirmed; you can keep browsing.';
}

// ───────────── Account & settings ─────────────
function showAccount() {
  const email = h('input', { type: 'email', placeholder: 'you@example.com', 'aria-label': 'Email', autocomplete: 'email' }) as HTMLInputElement;
  const m = modal(h('div', {}, h('header', {}, h('h2', {}, 'Sign in'), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')),
    h('p', { class: 'muted' }, 'An account is only needed for purchases and cloud saves. Guest driving stays fully available.'),
    !api.authConfigured ? h('p', { class: 'notice' }, 'Accounts aren’t configured in this build (no Supabase keys). Guest mode works normally.') : null,
    h('form', { onsubmit: async (e: Event) => { e.preventDefault(); try { await api.signInEmail(email.value); toast('Check your email for a sign-in link.'); m.close(); } catch (err: any) { toast(err.message); } } },
      h('label', { class: 'field' }, 'Email', email), h('button', { class: 'btn primary', type: 'submit', disabled: !api.authConfigured, style: { marginTop: '10px', width: '100%' } }, 'Email me a link')),
    h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { class: 'btn', disabled: !api.authConfigured, onclick: () => api.signInOAuth('google').catch((e) => toast(e.message)) }, 'Continue with Google'), h('button', { class: 'btn', disabled: !api.authConfigured, onclick: () => api.signInOAuth('apple').catch((e) => toast(e.message)) }, 'Continue with Apple'))), { label: 'Sign in' });
}

function settingsSheet() {
  const s = settings;
  const save = () => { store.saveSettings(s); if (session?.car) session.car.sensitivity = s.steer; audio.setVolume(s.volume); document.documentElement.classList.toggle('reduced', s.reducedMotion); };
  const slider = (label: string, key: 'steer' | 'volume' | 'touchSize' | 'traffic', min: number, max: number, step: number) => h('label', { class: 'field' }, label, h('input', { type: 'range', min, max, step, value: s[key], oninput: (e: Event) => { (s as any)[key] = +(e.target as HTMLInputElement).value; save(); if (key === 'traffic' && session?.traffic) session.traffic.density = s.traffic; } }));
  const sw = (label: string, key: 'reducedMotion' | 'tilt' | 'flyDown' | 'hints') => h('label', { class: 'switch' }, label, h('input', { type: 'checkbox', checked: s[key], onchange: (e: Event) => { (s as any)[key] = (e.target as HTMLInputElement).checked; if (key === 'tilt') input.tilt.enabled = s.tilt; save(); } }));
  const tods: TimeOfDay[] = ['sunrise', 'morning', 'afternoon', 'golden', 'sunset', 'blue', 'night'];
  const weathers: Weather[] = ['clear', 'cloudy', 'rain', 'fog', 'snow'];
  const advanced = hasUnlimitedDriving(ent);
  const wheel = h('div', { class: 'tod-wheel', role: 'group', 'aria-label': 'Time of day' }, ...tods.map((t) => h('button', { 'aria-pressed': String(stage.tod === t), onclick: () => { driveAtmo.tod = t; stage.setAtmosphere(t, stage.weather); session?.applyAtmosphere(); m.close(); settingsSheet(); } }, t === 'blue' ? 'Blue hour' : t[0].toUpperCase() + t.slice(1))));
  const m = modal(h('div', { style: { display: 'grid', gap: '12px' } }, h('header', {}, h('h2', {}, 'Settings'), h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: () => m.close() }, '✕')),
    slider('Steering sensitivity', 'steer', 0.4, 1.2, 0.05), slider('Volume', 'volume', 0, 1, 0.05), slider('Touch control size', 'touchSize', 64, 120, 4), slider('Traffic density (0 = empty roads)', 'traffic', 0, 1, 0.1),
    sw('Reduced motion', 'reducedMotion'), sw('Tilt steering (phones)', 'tilt'), sw('Cinematic fly-down', 'flyDown'), sw('Control hints', 'hints'),
    h('label', { class: 'field' }, 'Graphics', h('select', { onchange: (e: Event) => { s.preset = (e.target as HTMLSelectElement).value as any; save(); stage.setPreset(s.preset); toast('Graphics updated. New streets use the new detail level.'); } }, ...(['auto', 'low', 'medium', 'high', 'ultra'] as const).map((p) => h('option', { value: p, selected: s.preset === p }, p[0].toUpperCase() + p.slice(1))))),
    h('label', { class: 'field' }, 'Units', h('select', { onchange: (e: Event) => { s.units = (e.target as HTMLSelectElement).value as any; save(); if (session) session.units = unitsFor(session.o.country); } }, ...(['auto', 'kmh', 'mph'] as const).map((u) => h('option', { value: u, selected: s.units === u }, u === 'auto' ? 'Automatic (by country)' : u === 'kmh' ? 'km/h' : 'mph')))),
    h('div', {}, h('div', { class: 'fine' }, 'Time of day'), wheel),
    h('label', { class: 'field' }, `Weather${advanced ? '' : ' (clear, cloudy and rain are free; fog and snow come with a pass)'}`, h('select', { onchange: (e: Event) => { const w = (e.target as HTMLSelectElement).value as Weather; driveAtmo.weather = w; stage.setAtmosphere(stage.tod, w); session?.applyAtmosphere(); } }, ...weathers.map((w) => h('option', { value: w, selected: stage.weather === w, disabled: !advanced && (w === 'fog' || w === 'snow') }, w[0].toUpperCase() + w.slice(1))))),
    h('p', { class: 'fine' }, `FPS ${fps.value.toFixed(0)} · render scale ${stage.pixelRatio.toFixed(2)} · tiles requested ${fetchStats.requests} (${(fetchStats.bytes / 1e6).toFixed(1)} MB), cache hits ${fetchStats.cacheHits}`)), { label: 'Settings', onClose: () => { if (mode === 'drive' && paused && !upgradeShown) pause(false); } });
}

boot();
