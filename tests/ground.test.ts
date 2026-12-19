// The drawn ground: one grid per tile, shared by the mesh and the physics.
import { describe, it, expect } from 'vitest';
import { Frame, lonToTileX, latToTileY, tileBounds } from '../src/geo/proj';
import { classifyRoad, type TileData, type Area } from '../src/geo/osm';
import { buildCore, sampleGround, rasterPolygon, WorldIndex, SEA_LEVEL, type Heights } from '../src/world/core';
import { findSpawn } from '../src/world/spawn';
import { vehicle } from '../src/sim/vehicles';

const Z = 16, lat0 = 45.0, lon0 = 7.0;
const tx = lonToTileX(lon0, Z), ty = latToTileY(lat0, Z), tb = tileBounds(tx, ty, Z);
const mid = { lat: (tb.s + tb.n) / 2, lon: (tb.w + tb.e) / 2 };
const frame = new Frame(mid);
const ll = (x: number, z: number): [number, number] => { const p = frame.toLatLon(x, z); return [p.lat, p.lon]; };
function tile(part: Partial<TileData>): TileData { return { key: `${Z}/${tx}/${ty}`, fetchedAt: '', source: 'test', nodes: {}, roads: [], buildings: [], areas: [], lines: [], points: [], ...part }; }
const square = (cx: number, cz: number, r: number) => [ll(cx - r, cz - r), ll(cx + r, cz - r), ll(cx + r, cz + r), ll(cx - r, cz + r), ll(cx - r, cz - r)];

describe('ground beside a road on a steep hillside', () => {
  // Terrain climbs 30 % towards the north (-z); the road runs east-west across the slope.
  const heights: Heights = { at: (_x, z) => 100 - z * 0.3 };
  const road = classifyRoad(1, [1, 2], { highway: 'secondary', lanes: '2' })!;
  const core = buildCore(tile({ nodes: { 1: ll(-150, 0), 2: ll(150, 0) }, roads: [road] }), tx, ty, Z, frame, heights, { parked: false });
  const hw = road.width / 2;

  it('is level with the road across its width and a little beyond: not buried uphill, not hanging downhill', () => {
    for (const x of [-100, -37, 0, 61, 120, 143.3]) for (const off of [-hw - 2.2, -hw, -1, 0, 1.7, hw, hw + 2.2]) {
      const g = sampleGround(core.ground, x, off);
      // Under the carriageway the ground stays below the road surface (100.02); under the kerbside it stays below the pavement (100.14).
      expect(g).toBeLessThan(Math.abs(off) <= hw ? 99.98 : 100.1);
      expect(g).toBeGreaterThan(99.6); // and never far below either
    }
  });
  it('returns to the natural slope away from the road', () => {
    expect(sampleGround(core.ground, 0, -60)).toBeCloseTo(100 + 18 - 0.12, 1);
    expect(sampleGround(core.ground, 0, 60)).toBeCloseTo(100 - 18 - 0.12, 1);
  });
  it('the car drives on the same surface the mesh shows', () => {
    const index = new WorldIndex(heights);
    index.add(core, () => null);
    expect(index.groundAt(20, 30)).toBe(sampleGround(core.ground, 20, 30));
    const off = index.surface(20, 40, 90);
    expect(off.onRoad).toBe(false);
    expect(off.y).toBe(sampleGround(core.ground, 20, 40));
    expect(index.surface(20, 0, 100).onRoad).toBe(true);
  });
});

describe('water', () => {
  const flat: Heights = { at: () => 100 };
  const lake: Area = { id: 1, kind: 'water', ring: square(0, 0, 60), holes: [] };
  const core = buildCore(tile({ areas: [lake] }), tx, ty, Z, frame, flat, { parked: false });
  const g = core.ground;

  it('lies flat just below the surrounding ground', () => {
    const levels = new Set(Array.from(g.water).filter((v) => v === v));
    expect([...levels]).toEqual([99.75]);
  });
  it('the bed is under the water, the bank above it, and they cross at the mapped shoreline', () => {
    expect(sampleGround(g, 0, 0)).toBeLessThan(99.75 - 0.4);
    expect(sampleGround(g, 80, 0)).toBeGreaterThan(99.75);
    // Walk outwards across the east shore (x = 60) and find where the ground rises through the water level.
    let cross = NaN;
    for (let x = 40; x < 80; x += 0.25) if (sampleGround(g, x, 0) <= 99.75 && sampleGround(g, x + 0.25, 0) > 99.75) cross = x;
    expect(Math.abs(cross - 60)).toBeLessThan(2.5);
  });
  it('the sea sits at sea level whatever the elevation data says', () => {
    const sea = buildCore(tile({ areas: [{ ...lake, sea: true }] }), tx, ty, Z, frame, { at: () => 3 }, { parked: false });
    expect(new Set(Array.from(sea.ground.water).filter((v) => v === v))).toEqual(new Set([Math.fround(SEA_LEVEL)]));
    expect(sampleGround(sea.ground, 0, 0)).toBeLessThan(SEA_LEVEL);
    expect(sampleGround(sea.ground, 120, 0)).toBeCloseTo(3 - 0.12, 2);
  });
  it('a road keeps its level next to water', () => {
    const road = classifyRoad(2, [1, 2], { highway: 'residential' })!;
    const c = buildCore(tile({ nodes: { 1: ll(-150, 66), 2: ll(150, 66) }, roads: [road], areas: [lake] }), tx, ty, Z, frame, flat, { parked: false });
    for (const x of [-40, 0, 40]) { const v = sampleGround(c.ground, x, 66); expect(v).toBeLessThan(100); expect(v).toBeGreaterThan(99.6); }
  });
});

describe('painting polygons onto the grid', () => {
  const grid = { n: 10, x0: 0, z0: 0, sx: 1, sz: 1 };
  it('covers the vertices inside and leaves holes out', () => {
    const hit = new Set<number>();
    rasterPolygon(grid, [[[1.5, 1.5], [8.5, 1.5], [8.5, 8.5], [1.5, 8.5]], [[3.5, 3.5], [6.5, 3.5], [6.5, 6.5], [3.5, 6.5]]], (i) => hit.add(i));
    expect(hit.size).toBe(7 * 7 - 3 * 3);
    expect(hit.has(2 * 11 + 2)).toBe(true);
    expect(hit.has(5 * 11 + 5)).toBe(false);
  });
  it('handles shapes reaching beyond the grid', () => {
    let n = 0;
    rasterPolygon(grid, [[[-50, -50], [50, -50], [50, 50], [-50, 50]]], () => n++);
    expect(n).toBe(121);
  });
});

describe('steep streets and hairpins', () => {
  const sec = (id: number, a: number, b: number, tags: Record<string, string> = {}) => classifyRoad(id, [a, b], { highway: 'residential', sidewalk: 'both', ...tags })!;
  it('recovery puts the car at the road height under its rear axle, not under its middle', () => {
    const heights: Heights = { at: (x) => 100 + x * 0.27 }; // a 27 % street, as steep as Lombard Street in San Francisco
    const road = sec(1, 1, 2);
    const core = buildCore(tile({ nodes: { 1: ll(-150, 0), 2: ll(150, 0) }, roads: [road] }), tx, ty, Z, frame, heights, { parked: false });
    const index = new WorldIndex(heights);
    index.add(core, () => null);
    const sp = findSpawn(index, 0, 0, vehicle('coupe'), false)!;
    expect(sp).toBeTruthy();
    const under = index.surface(sp.x, sp.z, sp.y);
    expect(under.onRoad).toBe(true);
    expect(Math.abs(sp.y - under.y)).toBeLessThan(0.06);
  });
  it('the carriageway wins over the kerb of a neighbouring leg that is a little lower', () => {
    // Two legs of a hairpin 3.6 m apart; the lower one is 0.3 m lower, so its pavement is closer to the car's height than the road it is on.
    const heights: Heights = { at: (_x, z) => 100 - z * (0.3 / 3.6) };
    const narrow = { oneway: 'yes', lanes: '1' }; // 5 m wide or less, like the crooked block of Lombard Street
    const a = sec(1, 1, 2, narrow), b = sec(2, 3, 4, narrow);
    const core = buildCore(tile({ nodes: { 1: ll(-100, 0), 2: ll(100, 0), 3: ll(-100, 3.6), 4: ll(100, 3.6) }, roads: [a, b] }), tx, ty, Z, frame, heights, { parked: false });
    const index = new WorldIndex(heights);
    index.add(core, () => null);
    const sf = index.surface(0, 0, 99.75);
    expect(sf.onRoad).toBe(true);
    expect(sf.y).toBeGreaterThan(99.95);
    expect(sf.seg?.road.id).toBe(1);
  });
});
