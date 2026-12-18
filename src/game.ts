// A drive session: world streaming, car physics, camera, minimap, routing,
// traffic and audio. UI talks to it through plain methods and a HUD snapshot.
import * as THREE from 'three';
import { Frame, lonToTileX, latToTileY, type LatLon } from './geo/proj';
import { TileProvider, TILE_Z } from './geo/provider';
import { VectorProvider } from './geo/vectorProvider';
import { Terrain, type HeightSource } from './geo/elevation';
import { World } from './world/world';
import { findSpawn, type SpawnPose } from './world/spawn';
import { Traffic } from './world/traffic';
import { CarSim, type Pose, type Env } from './sim/car';
import { vehicle, type VehicleSpec } from './sim/vehicles';
import { CarModel, type Look } from './render/carModel';
import { CameraRig, CAM_MODES, type CamMode } from './render/camera';
import type { Stage } from './render/stage';
import type { Quality } from './world/builder';
import { trackTile, trackHeight, TRACK_ORIGIN } from './dev/testTrack';
import type { TileData } from './geo/osm';
import { regionFor } from './geo/region';

export interface Hud { street: string; place: string; speed: number; units: 'kmh' | 'mph'; gear: string; rpm: number; redline: number; lights: boolean; loadingAhead: boolean; failedAhead: boolean; destination: string | null; destDistance: number | null; offRoute: boolean; onRoad: boolean }

export interface SessionOpts { lat: number; lon: number; country: string; countryHint?: Promise<string>; place: string; spec: VehicleSpec; look: Look; quality: Quality; testTrack?: boolean; yawHint?: number; exact?: { y: number; yaw: number; roadId: number } }

/** First non-empty answer wins; '' once every source is empty, failed or the time is up. */
function firstNonEmpty(ps: Promise<string>[], ms: number): Promise<string> {
  return new Promise((res) => {
    let left = ps.length;
    const miss = () => { if (--left === 0) res(''); };
    for (const p of ps) p.then((v) => (v ? res(v) : miss()), miss);
    setTimeout(() => res(''), ms);
  });
}

class TrackProvider extends TileProvider {
  constructor() { super(4, 0, null); }
  override get(x: number, y: number): Promise<TileData> { return new Promise((r) => setTimeout(() => r(trackTile(x, y, TILE_Z)), 30)); }
  override async country() { return ''; }
}
class TrackTerrain implements HeightSource {
  private f = new Frame(TRACK_ORIGIN);
  sample(lat: number, lon: number) { const [x, z] = this.f.toLocal(lat, lon); return trackHeight(x, z); }
  ready() { return true; }
}

export class Session {
  frame: Frame; world: World; provider: TileProvider; terrain: HeightSource & { ensure?(lat: number, lon: number): Promise<void>; ensureBox?(s: number, w: number, n: number, e: number): Promise<void> };
  spawn: SpawnPose | null = null; flip = false;
  car?: CarSim; model?: CarModel; rig: CameraRig; traffic?: Traffic;
  units: 'kmh' | 'mph';
  lastSafe: { x: number; z: number; y: number; yaw: number } | null = null;
  private safeT = 0; private hadImpact = 0;
  route: [number, number][] | null = null; routeNodes: number[] | null = null; dest: { x: number; z: number; name: string } | null = null; private rerouteT = 0;
  streetLog = new Map<string, number>(); distance = 0;
  lights = false; paused = true; destroyed = false;
  status = 'Locating your street…';
  readonly origin: LatLon;

  constructor(public stage: Stage, public o: SessionOpts) {
    this.origin = { lat: o.lat, lon: o.lon };
    this.frame = new Frame(o.testTrack ? TRACK_ORIGIN : this.origin);
    // Real places come from CDN vector tiles. The Overpass path remains for a self-hosted
    // tile cache (VITE_TILE_API) and for comparison (?source=overpass).
    const legacy = !!(import.meta as any).env?.VITE_TILE_API || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('source') === 'overpass');
    this.provider = o.testTrack ? new TrackProvider() : legacy ? new TileProvider() : new VectorProvider();
    this.terrain = o.testTrack ? new TrackTerrain() : new Terrain();
    this.world = new World(this.frame, this.provider, this.terrain, o.country, o.quality);
    this.units = this.world.region.units;
    this.rig = new CameraRig(stage.camera);
    stage.scene.add(this.world.root);
    // Vector tiles say where the sea is, so it is drawn tile by tile; the endless sea plane
    // (which would flood land at or below sea level) is only a stand-in for the Overpass path.
    stage.sea.visible = !o.testTrack && legacy;
  }

  pinLocal() { return this.frame.toLocal(this.o.lat, this.o.lon); }

  /** Load the pin's surroundings and find a valid spawn. Reports genuine stages. */
  async prepare(onStage: (s: string) => void, signal?: AbortSignal): Promise<SpawnPose | null> {
    const [px, pz] = this.pinLocal();
    onStage((this.status = 'Locating your street…'));
    const t = { x: lonToTileX(this.o.lon, TILE_Z), y: latToTileY(this.o.lat, TILE_Z) };
    const key = `${TILE_Z}/${t.x}/${t.y}`;
    // Roads start downloading at once. Building waits for the country, which
    // decides the driving side and regional style; that lookup is time-boxed.
    this.world.update(px, pz, 0, 0);
    if (!this.o.country && !this.o.testTrack) {
      // The place lookup that named the pin usually knows the country already; otherwise ask once more.
      const cc = (this.o.countryHint ? await firstNonEmpty([this.o.countryHint], 6000) : '') || (await firstNonEmpty([this.provider.country(this.o.lat, this.o.lon, signal)], 6000));
      if (cc) { this.world.region = regionFor(cc); this.units = this.world.region.units; this.o.country = cc; }
    }
    if (signal?.aborted) return null;
    onStage((this.status = 'Loading nearby roads…'));
    // Wait until the pin's tile is built; neighbours follow.
    const deadline = performance.now() + 80000;
    let ready = false;
    while (!signal?.aborted && performance.now() < deadline) {
      this.world.update(px, pz, 0, 0);
      const c = this.world.chunks.get(key);
      if (c?.state === 'building') { onStage((this.status = 'Building your neighborhood…')); this.world.buildNow(key); }
      if (c?.state === 'ready') { ready = true; break; }
      if (c?.state === 'failed') { this.status = 'Could not load map data for this spot.'; throw new Error(c.error || 'tile failed'); }
      await new Promise((r) => setTimeout(r, 50));
    }
    if (signal?.aborted) return null;
    if (!ready) { this.status = 'Could not load map data for this spot.'; throw new Error('map servers are not answering'); }
    if (signal?.aborted) return null;
    onStage((this.status = 'Building your neighborhood…'));
    // Neighbours that already arrived get built now so the first view isn't empty.
    for (let i = 0; i < 6; i++) { this.world.update(px, pz, 0, 0); await new Promise((r) => setTimeout(r, 0)); }
    onStage((this.status = 'Preparing your vehicle…'));
    let sp: SpawnPose | null = null;
    if (this.o.exact) {
      // Revalidate a saved corner: same road still there and the footprint is clear.
      const cand = findSpawn(this.world.index, px, pz, this.o.spec, this.world.region.drivesLeft, { radius: 25, yawHint: this.o.exact.yaw });
      if (cand && cand.roadId === this.o.exact.roadId) sp = { ...cand, x: px, z: pz, y: this.world.index.surface(px, pz, this.o.exact.y).y, yaw: this.o.exact.yaw };
    }
    sp ??= findSpawn(this.world.index, px, pz, this.o.spec, this.world.region.drivesLeft, { radius: 600, flip: this.flip, yawHint: this.o.yawHint });
    if (!sp) {
      // Widen once the neighbours have loaded.
      for (let i = 0; i < 100 && !sp && !signal?.aborted; i++) { this.world.update(px, pz, 0, 0); await new Promise((r) => setTimeout(r, 100)); if (i % 10 === 9) sp = findSpawn(this.world.index, px, pz, this.o.spec, this.world.region.drivesLeft, { radius: 1200, flip: this.flip }); }
    }
    this.spawn = sp;
    onStage((this.status = sp ? 'Ready to drive.' : 'No public road found near this pin.'));
    return sp;
  }

  flipDirection() {
    if (!this.spawn?.canFlip) return this.spawn;
    this.flip = !this.flip;
    const [px, pz] = this.pinLocal();
    this.spawn = findSpawn(this.world.index, px, pz, this.o.spec, this.world.region.drivesLeft, { radius: 600, flip: this.flip }) ?? this.spawn;
    return this.spawn;
  }

  spawnLatLon() { return this.spawn ? this.frame.toLatLon(this.spawn.x + Math.cos(this.spawn.yaw) * 1.35, this.spawn.z - Math.sin(this.spawn.yaw) * 1.35) : null; }

  start(look: Look, traffic: number) {
    if (!this.spawn) throw new Error('no spawn');
    this.car = new CarSim(this.o.spec, this.spawn);
    this.model = new CarModel(this.o.spec, look, this.stage.shadows);
    this.world.root.add(this.model.root);
    this.lastSafe = { ...this.spawn };
    const m = this.world.mats;
    this.traffic = new Traffic(this.world.index, this.world.region.drivesLeft, m.parkedGeo, m.parked);
    this.traffic.density = traffic;
    this.world.root.add(this.traffic.mesh);
    this.rig.reset();
    this.paused = false;
    this.applyAtmosphere();
  }

  applyAtmosphere() { this.world.mats.setAtmosphere(this.stage.night, this.stage.wet); if (this.stage.night > 0.5 && this.model && !this.lights) this.toggleLights(true); }
  toggleLights(on = !this.lights) { this.lights = on; this.model?.setHeadlights(on, this.world.root); }
  cycleCamera(): CamMode { const i = CAM_MODES.indexOf(this.rig.mode); this.rig.mode = CAM_MODES[(i + 1) % CAM_MODES.length]; return this.rig.mode; }

  env(): Env {
    const idx = this.world.index;
    const tr = this.traffic;
    return {
      ground: (x, z, h) => idx.surface(x, z, h).y,
      walls: (a, b, c, d) => { const st = idx.walls.query(a, b, c, d); if (!tr?.bots.length) return st; return [...st, ...tr.walls(a, b, c, d)]; },
      speedCap: (x, z, yaw) => this.world.speedCap(x, z, yaw),
    };
  }

  /** Advance one animation frame. */
  tick(ts: number, dt: number, input: { drive: number; brake: number; steer: number; handbrake: boolean }) {
    if (!this.car || !this.model) return;
    const env = this.env();
    const alpha = this.paused ? 1 : this.car.frame(ts, input, env);
    const pose = this.car.pose(alpha);
    const s = this.car.s;
    this.world.update(s.x, s.z, s.yaw, s.v);
    if (!this.paused) {
      this.traffic?.update(dt, s.x, s.z);
      this.distance += Math.abs(s.v) * dt;
      // Last safe pose: on a road, steady, no recent impact.
      this.hadImpact = s.impact > 0.05 ? 1.5 : Math.max(0, this.hadImpact - dt);
      const sf = this.world.index.surface(s.x, s.z, s.y);
      this.safeT += dt;
      if (this.safeT > 1 && sf.onRoad && !s.airborne && this.hadImpact === 0 && this.world.isReadyAt(s.x, s.z)) { this.lastSafe = { x: s.x, z: s.z, y: s.y, yaw: s.yaw }; this.safeT = 0; }
      if (sf.seg?.road.name) this.streetLog.set(sf.seg.road.name, (this.streetLog.get(sf.seg.road.name) ?? 0) + Math.abs(s.v) * dt);
      this.updateRoute(dt);
    }
    this.model.update(pose, s, ts / 1000);
    this.rig.update(pose, s.v, this.o.spec, dt, (ax, az, bx, bz, y) => this.rayWalls(ax, az, bx, bz, y));
    // The world root is offset by the floating render origin; camera, sun and particles follow in render space.
    this.stage.camera.position.x -= this.world.origin.x; this.stage.camera.position.z -= this.world.origin.z;
    this.stage.camera.updateMatrixWorld();
    this.stage.follow(pose.x - this.world.origin.x, pose.y, pose.z - this.world.origin.z, dt);
  }

  /** Fraction (0..1) of the camera ray that is clear of building walls. */
  rayWalls(ax: number, az: number, bx: number, bz: number, y: number) {
    let best = 1;
    for (const w of this.world.index.walls.query(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))) {
      if (w.kind !== 'building' || w.ymax < y || w.ymin > y + 2) continue;
      const t = segInter(ax, az, bx, bz, w.ax, w.az, w.bx, w.bz);
      if (t !== null && t < best) best = t;
    }
    return best;
  }

  /** R: return to the last safe road pose, at rest. */
  recover() {
    if (!this.car) return;
    const p = this.lastSafe ?? this.spawn!;
    const sp = findSpawn(this.world.index, p.x, p.z, this.o.spec, this.world.region.drivesLeft, { radius: 120, yawHint: p.yaw });
    this.car.place(sp ? { x: sp.x, z: sp.z, y: sp.y, yaw: sp.yaw } : p);
    this.car.resetClock();
    this.rig.reset();
  }

  setDestination(lat: number, lon: number, name: string) { const [x, z] = this.frame.toLocal(lat, lon); this.dest = { x, z, name }; this.rerouteT = 0; this.computeRoute(); }
  clearDestination() { this.dest = null; this.route = null; this.routeNodes = null; }
  private computeRoute() {
    if (!this.dest || !this.car) return;
    const g = this.world.index.graph;
    const a = g.nearestNode(this.car.s.x + Math.cos(this.car.s.yaw) * 8, this.car.s.z - Math.sin(this.car.s.yaw) * 8, (n) => n.out.length > 0);
    const b = g.nearestNode(this.dest.x, this.dest.z, (n) => n.inc > 0);
    if (!a || !b) { this.route = null; return; }
    const path = g.route(a.id, b.id);
    this.routeNodes = path;
    this.route = path ? path.map((id) => { const n = g.nodes.get(id)!; return [n.x, n.z] as [number, number]; }) : null;
  }
  private updateRoute(dt: number) {
    if (!this.dest || !this.car) return;
    this.rerouteT -= dt;
    const off = this.offRoute();
    if ((off || !this.route) && this.rerouteT <= 0) { this.computeRoute(); this.rerouteT = 2; }
  }
  offRoute() {
    if (!this.route || !this.car) return false;
    let best = Infinity;
    const { x, z } = this.car.s;
    for (let i = 1; i < this.route.length; i++) best = Math.min(best, distSeg(x, z, this.route[i - 1], this.route[i]));
    return best > 30;
  }

  hud(): Hud {
    const s = this.car?.s;
    const sf = s ? this.world.index.surface(s.x, s.z, s.y) : null;
    const name = sf?.seg?.road.name || sf?.seg?.road.ref || (sf?.seg ? 'Unnamed road' : 'Off road');
    const ahead = s ? this.world.speedCap(s.x, s.z, s.yaw) < 30 : false;
    let failed = false;
    if (s) for (const d of [20, 60, 110]) if (this.world.stateAt(s.x + Math.cos(s.yaw) * d, s.z - Math.sin(s.yaw) * d) === 'failed') failed = true;
    return {
      street: name, place: this.o.place, speed: s ? Math.abs(s.v) * (this.units === 'mph' ? 2.23694 : 3.6) : 0, units: this.units,
      gear: !s ? 'P' : s.mode === 'R' ? 'R' : Math.abs(s.v) < 0.05 && this.paused ? 'P' : String(s.gear), rpm: s?.rpm ?? 0, redline: this.o.spec.redline, lights: this.lights,
      loadingAhead: ahead && !failed, failedAhead: failed,
      destination: this.dest?.name ?? null, destDistance: this.dest && s ? Math.hypot(this.dest.x - s.x, this.dest.z - s.z) : null, offRoute: this.offRoute(), onRoad: !!sf?.onRoad,
    };
  }

  /** Pose for saving a corner: geographic position plus road and heading. */
  snapshot() {
    const s = this.car!.s;
    const ll = this.frame.toLatLon(s.x, s.z);
    const sf = this.world.index.surface(s.x, s.z, s.y);
    return { lat: ll.lat, lon: ll.lon, y: s.y, yaw: s.yaw, roadId: sf.seg?.road.id ?? 0, street: sf.seg?.road.name ?? '', camera: this.rig.mode };
  }

  latLonNow() { const s = this.car?.s; return s ? this.frame.toLatLon(s.x, s.z) : this.origin; }

  dispose() {
    this.destroyed = true;
    this.model?.dispose(); this.traffic?.mesh.removeFromParent();
    this.world.dispose();
  }
}

function segInter(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): number | null {
  const rX = bx - ax, rZ = bz - az, sX = dx - cx, sZ = dz - cz;
  const den = rX * sZ - rZ * sX;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * sZ - (cz - az) * sX) / den, u = ((cx - ax) * rZ - (cz - az) * rX) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}
function distSeg(x: number, z: number, a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2));
  return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
}
export { vehicle, THREE };
