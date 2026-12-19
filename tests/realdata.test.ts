// Cases that only show up with real-world map data: long spans between
// distant nodes, hills crossing terrain-tile borders, slow terrain servers.
import { describe, it, expect } from 'vitest';
import { Frame, lonToTileX, latToTileY, tileBounds } from '../src/geo/proj';
import { normalize } from '../src/geo/osm';
import { buildCore, WorldIndex, type Heights, type Seg } from '../src/world/core';
import { Terrain } from '../src/geo/elevation';

const Z = 16;

describe('a long straight road between two distant map nodes (rural grid, desert highway)', () => {
  const lat = 40.0, lon0 = -100.0, lon1 = -99.975; // about 2.1 km, two nodes only
  const raw = { elements: [
    { type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'secondary', name: 'Section Road' } },
    { type: 'node', id: 1, lat, lon: lon0 }, { type: 'node', id: 2, lat, lon: lon1 },
  ] };
  const frame = new Frame({ lat, lon: lon0 });
  const heights: Heights = { at: () => 0 };
  const y = latToTileY(lat, Z), x0 = lonToTileX(lon0, Z), x1 = lonToTileX(lon1, Z);
  const tiles = Array.from({ length: x1 - x0 + 1 }, (_, i) => x0 + i);
  const cores = tiles.map((x) => buildCore(normalize(raw as any, `${Z}/${x}/${y}`, 'test'), x, y, Z, frame, heights, { parked: false }));

  it('every tile along the way holds its own stretch, with no gaps and no doubles', () => {
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    for (const c of cores) expect(c.segs.length).toBeGreaterThan(0);
    const all: Seg[] = cores.flatMap((c) => c.segs).sort((a, b) => a.ax - b.ax);
    const total = all.reduce((s, p) => s + Math.hypot(p.bx - p.ax, p.bz - p.az), 0);
    const [ex] = frame.toLocal(lat, lon1);
    expect(Math.abs(total - ex)).toBeLessThan(0.5);
    for (let i = 1; i < all.length; i++) expect(Math.abs(all[i].ax - all[i - 1].bx)).toBeLessThan(0.01);
  });

  it('the road is there under a car at the far end even when the middle tile is not loaded', () => {
    const index = new WorldIndex(heights);
    const nodePos = (id: number): [number, number, number] => { const n = id === 1 ? lon0 : lon1; const [px, pz] = frame.toLocal(lat, n); return [px, 0, pz]; };
    index.add(cores[0], nodePos); // only the first tile
    const s = index.surface(30, 0, 0);
    expect(s.onRoad).toBe(true);
    expect(s.seg?.road.name).toBe('Section Road');
  });

  it('the routing edge survives until the last tile holding the span unloads', () => {
    const index = new WorldIndex(heights);
    const nodePos = (id: number): [number, number, number] => { const n = id === 1 ? lon0 : lon1; const [px, pz] = frame.toLocal(lat, n); return [px, 0, pz]; };
    for (const c of cores) index.add(c, nodePos);
    expect(index.graph.nodes.get(1)!.out.length).toBe(1); // one edge, not one per tile
    expect(index.graph.route(1, 2)).toEqual([1, 2]);
    for (const c of cores.slice(0, -1)) index.remove(c.key);
    expect(index.graph.route(1, 2)).toEqual([1, 2]);
    index.remove(cores[cores.length - 1].key);
    expect(index.graph.nodes.size).toBe(0);
  });
});

describe('terrain tiles', () => {
  // Synthetic terrain: a steady 10% slope to the east, so any seam shows up as a step.
  const tilePx = (x: number) => { const h = new Float32Array(65536); for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) h[r * 256 + c] = (x * 256 + c + 0.5); return h; };
  const fake = (log: string[], delay = 5, failFirst = 0) => {
    let fails = failFirst;
    const fetcher = ((url: string, init: any) => new Promise((res, rej) => {
      log.push(String(url));
      init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
      if (fails-- > 0) return setTimeout(() => res({ ok: false, status: 503 } as any), delay);
      const x = +String(url).split('/').slice(-2)[0];
      setTimeout(() => res({ ok: true, status: 200, blob: async () => ({ x }) } as any), delay);
    })) as unknown as typeof fetch;
    return new Terrain(96, fetcher, async (b: any) => tilePx(b.x));
  };
  const lat = 43.7384; // Monaco
  const tb = tileBounds(8530 * 4, 5990 * 4, 16); void tb;

  it('two tiles asking for the same terrain share one download and both wait for it', async () => {
    const log: string[] = [];
    const t = fake(log, 30);
    const a = t.ensure(lat, 7.42), b = t.ensure(lat, 7.4201);
    expect(t.sample(lat, 7.42)).toBeNull();
    await Promise.all([a, b]);
    expect(log.length).toBe(1);
    expect(t.sample(lat, 7.42)).not.toBeNull();
  });

  it('heights are continuous across a terrain-tile border', async () => {
    const t = fake([]);
    // Border between two terrain tiles: lon of the western edge of tile x.
    const n = 2 ** t.zoom, pxPerDeg = (n * 256) / 360;
    const x = Math.floor(((7.42 + 180) / 360) * n) + 1, borderLon = (x / n) * 360 - 180;
    await t.ensureBox(lat - 0.001, borderLon - 0.002, lat + 0.001, borderLon + 0.002);
    const step = 0.00005;
    let prev = t.sample(lat, borderLon - 0.002)!, maxStep = 0;
    for (let d = -0.002 + step; d <= 0.002; d += step) { const h = t.sample(lat, borderLon + d)!; maxStep = Math.max(maxStep, Math.abs(h - prev)); prev = h; }
    // The slope is 1 unit per pixel, and the smoothing keeps a steady slope exactly, so no step exceeds one sample spacing.
    expect(maxStep).toBeLessThan(step * pxPerDeg * 1.01);
    const west = t.sample(lat, borderLon - 0.0002)!, east = t.sample(lat, borderLon + 0.0002)!;
    expect(Math.abs(east - west - 0.0004 * pxPerDeg)).toBeLessThan(0.01);
  });

  it('smooths away a spike the size of one pixel (a tower in radar data)', async () => {
    const spike = new Terrain(8, (async () => ({ ok: true, status: 200, blob: async () => ({}) })) as any, async () => { const h = new Float32Array(65536).fill(20); h[128 * 256 + 128] = 120; return h; });
    const n = 2 ** spike.zoom, tx = Math.floor(((7.42 + 180) / 360) * n), ty = Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
    const lonAt = (px: number) => ((tx + px / 256) / n) * 360 - 180, latAt = (py: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / 256)) / n))) * 180) / Math.PI;
    await spike.ensure(latAt(128.5), lonAt(128.5));
    const peak = spike.sample(latAt(128.5), lonAt(128.5))!;
    expect(peak).toBeGreaterThan(20);
    expect(peak).toBeLessThan(70); // 100 m spike reduced by more than half
    expect(spike.sample(latAt(128.5), lonAt(132.5))!).toBeCloseTo(20, 5); // and gone three pixels away
  });

  it('treats sea floor as sea level, except where land really lies below it', async () => {
    const deep = (async () => new Float32Array(65536).fill(-25)) as any, ok = (async () => ({ ok: true, status: 200, blob: async () => ({}) })) as any;
    const sf = new Terrain(8, ok, deep);
    await sf.ensure(37.80, -122.40); // San Francisco Bay: sea floor in the data
    expect(sf.sample(37.80, -122.40)).toBe(0);
    const dead = new Terrain(8, ok, deep);
    await dead.ensure(31.5, 35.48); // Dead Sea shore: genuinely below sea level
    expect(dead.sample(31.5, 35.48)).toBeCloseTo(-25, 5);
  });

  it('a failing terrain server is retried once, then the tile falls back to flat instead of hanging', async () => {
    const log: string[] = [];
    const t = fake(log, 5, 1);
    await t.ensure(lat, 7.42);
    expect(log.length).toBe(2);
    expect(t.sample(lat, 7.42)).not.toBeNull();
    const t2 = fake([], 5, 5);
    await t2.ensure(lat, 7.42);
    expect(t2.sample(lat, 7.42)).toBe(0);
  });
});
