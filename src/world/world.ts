// Streams geographic tiles around the car: nearby roads first, predictive
// preloading ahead, cancellation of stale requests, bounded cache, GPU disposal.
import * as THREE from 'three';
import { Frame, lonToTileX, latToTileY, tileBounds } from '../geo/proj';
import { TileProvider, TILE_Z, stats as fetchStats } from '../geo/provider';
import type { TileData } from '../geo/osm';
import { Terrain, type HeightSource } from '../geo/elevation';
import { regionFor, type RegionRules } from '../geo/region';
import { buildCore, WorldIndex, type ChunkCore, type Heights } from './core';
import { buildChunk, SharedMaterials, type BuiltChunk, type Quality } from './builder';

export type ChunkState = 'queued' | 'loading' | 'building' | 'ready' | 'failed';
interface Chunk { key: string; x: number; y: number; state: ChunkState; data?: TileData; core?: ChunkCore; built?: BuiltChunk; error?: string; dist: number }

export interface WorldEvents { onProgress?(stage: string): void; onChunk?(key: string, state: ChunkState): void }

export class World {
  readonly root = new THREE.Group();
  readonly index: WorldIndex;
  readonly heights: Heights;
  chunks = new Map<string, Chunk>();
  region: RegionRules;
  mats: SharedMaterials;
  private buildQueue: Chunk[] = [];
  private renderOrigin = { x: 0, z: 0 };
  loadRadius = 650; unloadRadius = 1150; maxChunks = 36;

  constructor(public frame: Frame, public provider: TileProvider, public terrain: HeightSource & { ensure?(lat: number, lon: number): Promise<void>; ensureBox?(s: number, w: number, n: number, e: number): Promise<void> }, country: string, public quality: Quality, private ev: WorldEvents = {}) {
    this.region = regionFor(country);
    // Where terrain is not loaded (a building reaching past the loaded area), use the last known height rather than sea level.
    let last = 0;
    this.heights = { at: (x, z) => { const ll = frame.toLatLon(x, z); const v = terrain.sample(ll.lat, ll.lon); return v === null ? last : (last = v); } };
    this.index = new WorldIndex(this.heights);
    this.mats = new SharedMaterials(quality.aniso);
  }

  tileAt(x: number, z: number) { const ll = this.frame.toLatLon(x, z); return { x: lonToTileX(ll.lon, TILE_Z), y: latToTileY(ll.lat, TILE_Z) }; }
  isReadyAt(x: number, z: number) { const t = this.tileAt(x, z); return this.chunks.get(`${TILE_Z}/${t.x}/${t.y}`)?.state === 'ready'; }
  stateAt(x: number, z: number): ChunkState | 'none' { const t = this.tileAt(x, z); return this.chunks.get(`${TILE_Z}/${t.x}/${t.y}`)?.state ?? 'none'; }

  /** Desired tiles around a point plus a predicted point ahead. */
  wanted(x: number, z: number, yaw: number, speed: number) {
    const out = new Map<string, { x: number; y: number; d: number }>();
    const ahead = Math.min(500, Math.abs(speed) * 8);
    const hx = Math.cos(yaw) * Math.sign(speed || 1), hz = -Math.sin(yaw) * Math.sign(speed || 1);
    const probe = (px: number, pz: number, r: number, bias: number) => {
      for (let dx = -r; dx <= r; dx += 150) for (let dz = -r; dz <= r; dz += 150) {
        if (dx * dx + dz * dz > r * r) continue;
        const t = this.tileAt(px + dx, pz + dz);
        const k = `${TILE_Z}/${t.x}/${t.y}`;
        const d = Math.hypot(px + dx - x, pz + dz - z) + bias;
        const prev = out.get(k);
        if (!prev || d < prev.d) out.set(k, { x: t.x, y: t.y, d });
      }
    };
    probe(x, z, this.loadRadius, 0);
    if (ahead > 50) probe(x + hx * ahead, z + hz * ahead, 350, -100);
    return out;
  }

  /** Call every frame (cheap). Builds at most one chunk per call. */
  update(x: number, z: number, yaw: number, speed: number, camera?: THREE.Camera) {
    const want = this.wanted(x, z, yaw, speed);
    for (const [k, w] of want) {
      let c = this.chunks.get(k);
      if (!c) { c = { key: k, x: w.x, y: w.y, state: 'queued', dist: w.d }; this.chunks.set(k, c); this.fetch(c); }
      c.dist = w.d;
      if (c.state === 'loading' || c.state === 'queued') this.provider.setPriority(c.x, c.y, w.d);
    }
    // Unload far chunks (never the one under the car), and cancel stale requests.
    const here = this.tileAt(x, z);
    const hereKey = `${TILE_Z}/${here.x}/${here.y}`;
    for (const c of [...this.chunks.values()]) {
      if (want.has(c.key) || c.key === hereKey) continue;
      const cx = c.core ? Math.hypot(c.core.cx - x, c.core.cz - z) : Infinity;
      if (c.state === 'ready' && cx < this.unloadRadius && this.chunks.size <= this.maxChunks) continue;
      this.unload(c);
    }
    this.provider.cancelExcept(new Set([...this.chunks.keys()]));
    // Build one queued chunk per frame, nearest first.
    if (this.buildQueue.length) {
      this.buildQueue.sort((a, b) => a.dist - b.dist);
      const c = this.buildQueue.shift()!;
      if (this.chunks.get(c.key) === c && c.data) this.build(c);
    }
    // Detail LOD and floating render origin.
    for (const c of this.chunks.values()) if (c.built) c.built.detail.visible = Math.hypot(c.core!.cx - x, c.core!.cz - z) < (this.quality.level >= 2 ? 650 : 420);
    if (Math.hypot(x - this.renderOrigin.x, z - this.renderOrigin.z) > 2000) this.renderOrigin = { x, z };
    this.root.position.set(-this.renderOrigin.x, 0, -this.renderOrigin.z);
    void camera;
  }
  get origin() { return this.renderOrigin; }

  private async fetch(c: Chunk) {
    c.state = 'loading'; this.ev.onChunk?.(c.key, c.state);
    try {
      const data = await this.provider.get(c.x, c.y, c.dist);
      if (this.chunks.get(c.key) !== c) return;
      // Terrain for the tile and its surroundings must be ready before geometry.
      if (this.terrain.ensureBox) {
        // Heights are sampled inside the tile (plus a margin so they blend across terrain
        // tiles), and along the whole length of bridges and tunnels for their deck profile.
        const tb = tileBounds(c.x, c.y, TILE_Z);
        const jobs = [this.terrain.ensureBox(tb.s, tb.w, tb.n, tb.e)];
        if (this.terrain.ensure) for (const r of data.roads) if (r.bridge || r.tunnel) for (const id of r.nodes) { const n = data.nodes[id]; if (n) jobs.push(this.terrain.ensure(n[0], n[1])); }
        await Promise.all(jobs);
        if (this.chunks.get(c.key) !== c) return;
      }
      c.data = data; c.state = 'building'; this.buildQueue.push(c); this.ev.onChunk?.(c.key, c.state);
    } catch (e: any) {
      if (e?.name === 'AbortError') { this.chunks.delete(c.key); return; }
      c.state = 'failed'; c.error = String(e?.message ?? e); this.ev.onChunk?.(c.key, c.state);
    }
  }

  retryFailed() { for (const c of this.chunks.values()) if (c.state === 'failed') this.fetch(c); }

  /** Build immediately (used for the spawn tile so the car never waits a frame on empty ground). */
  buildNow(key: string) { const c = this.chunks.get(key); if (c?.state === 'building' && c.data) { this.buildQueue = this.buildQueue.filter((q) => q !== c); this.build(c); } }

  private build(c: Chunk) {
    const t0 = performance.now();
    const core = buildCore(c.data!, c.x, c.y, TILE_Z, this.frame, this.heights, { drivesLeft: this.region.drivesLeft, parked: this.quality.props, groundStep: this.quality.level >= 2 ? 6.5 : 9 });
    const nodePos = (id: number): [number, number, number] | null => {
      for (const ch of [c, ...this.chunks.values()]) { const n = ch.data?.nodes[id]; if (n) { const [x, z] = this.frame.toLocal(n[0], n[1]); return [x, this.heights.at(x, z), z]; } }
      return null;
    };
    this.index.add(core, nodePos);
    c.core = core;
    try {
      c.built = buildChunk(core, c.data!, this.frame, this.heights, this.region, this.quality, this.mats);
      this.root.add(c.built.group);
    } catch (e) { console.warn('chunk render failed', c.key, e); }
    c.state = 'ready';
    this.ev.onChunk?.(c.key, c.state);
    buildTimes.push(performance.now() - t0);
  }

  private unload(c: Chunk) {
    if (c.core) this.index.remove(c.key); // colliders retire with their meshes
    c.built?.dispose();
    this.chunks.delete(c.key);
    this.buildQueue = this.buildQueue.filter((q) => q !== c);
  }

  /** Slow safely before driving into a tile that is not ready. */
  speedCap(x: number, z: number, yaw: number) {
    const hx = Math.cos(yaw), hz = -Math.sin(yaw);
    let cap = Infinity;
    for (const d of [8, 20, 40, 70, 110]) {
      for (const sgn of [1, -1]) {
        const st = this.stateAt(x + hx * d * sgn, z + hz * d * sgn);
        if (st !== 'ready') cap = Math.min(cap, Math.sqrt(2 * 5 * Math.max(0, d - 6)));
      }
      if (cap < Infinity) break;
    }
    return cap;
  }

  /** Numbers that describe how well roads sit on the terrain (used by the live checks). */
  diagnose() {
    const slopes: number[] = []; let pieces = 0, buried = 0, floating = 0, minY = Infinity, maxY = -Infinity, steps = 0;
    for (const c of this.chunks.values()) for (const s of c.core?.segs ?? []) {
      if (!s.road.drivable) continue;
      const len = Math.hypot(s.bx - s.ax, s.bz - s.az); if (len < 0.5) continue;
      pieces++; slopes.push(Math.abs(s.by - s.ay) / len);
      minY = Math.min(minY, s.ay); maxY = Math.max(maxY, s.ay);
      if (s.deck) continue;
      // Ground beside the road compared with the road surface: above = the road looks buried, far below = it floats.
      const nx = -(s.bz - s.az) / len, nz = (s.bx - s.ax) / len, mx = (s.ax + s.bx) / 2, mz = (s.az + s.bz) / 2, my = (s.ay + s.by) / 2;
      let worstUp = 0, worstDown = 0;
      for (const side of [1, -1]) { const g = this.groundAt(mx + nx * s.hw * side, mz + nz * s.hw * side) - my; worstUp = Math.max(worstUp, g); worstDown = Math.min(worstDown, g); }
      if (worstUp > 0.02) buried++;
      if (worstDown < -0.6) floating++;
    }
    slopes.sort((a, b) => a - b);
    const q = (p: number) => (slopes.length ? +(slopes[Math.min(slopes.length - 1, Math.floor(slopes.length * p))] * 100).toFixed(1) : 0);
    return { pieces, slopePct: { p50: q(0.5), p90: q(0.9), p99: q(0.99), max: q(1) }, buriedPct: pieces ? +((buried / pieces) * 100).toFixed(1) : 0, floatingPct: pieces ? +((floating / pieces) * 100).toFixed(1) : 0, heightRange: pieces ? [Math.round(minY), Math.round(maxY)] : [0, 0], steps };
  }
  /** Height of the drawn ground surface at a point (the same surface the ground mesh shows). */
  groundAt(x: number, z: number) { return this.index.groundAt(x, z); }

  dispose() { for (const c of [...this.chunks.values()]) this.unload(c); this.root.removeFromParent(); }
  get readyCount() { let n = 0; for (const c of this.chunks.values()) if (c.state === 'ready') n++; return n; }
  get failedCount() { let n = 0; for (const c of this.chunks.values()) if (c.state === 'failed') n++; return n; }
  get stats() { return { chunks: this.chunks.size, ready: this.readyCount, failed: this.failedCount, pending: this.provider.pending, walls: this.index.walls.itemCount, segs: this.index.segs.itemCount, graphNodes: this.index.graph.nodes.size, fetch: { ...fetchStats }, avgBuildMs: buildTimes.length ? buildTimes.reduce((a, b) => a + b, 0) / buildTimes.length : 0 }; }
}
const buildTimes: number[] = [];
export { Terrain };
