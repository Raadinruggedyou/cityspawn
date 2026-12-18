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
    // Border between two z14 tiles: lon of the western edge of tile x.
    const x = Math.floor(((7.42 + 180) / 360) * 16384) + 1, borderLon = (x / 16384) * 360 - 180;
    await t.ensureBox(lat - 0.001, borderLon - 0.002, lat + 0.001, borderLon + 0.002);
    let prev = t.sample(lat, borderLon - 0.0004)!, maxStep = 0;
    for (let d = -0.0004; d <= 0.0004; d += 0.00001) { const h = t.sample(lat, borderLon + d)!; maxStep = Math.max(maxStep, Math.abs(h - prev)); prev = h; }
    // The slope is 1 unit per pixel and each step is 0.1165 px, so a seamless surface never steps more than that.
    expect(maxStep).toBeLessThan(0.118);
    const west = t.sample(lat, borderLon - 0.00002)!, east = t.sample(lat, borderLon + 0.00002)!;
    expect(Math.abs(east - west - 0.466)).toBeLessThan(0.01);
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
