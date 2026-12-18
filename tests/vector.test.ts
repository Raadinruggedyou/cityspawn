// The vector-tile reader, checked against real tiles (see tests/fixtures/README.md).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseVectorTile, stitchBoundary, childTile, clipLine, EXT, type BoundaryRegistry, type SourceTile } from '../src/geo/vector';
import { buildCore, WorldIndex, type Heights, type ChunkCore } from '../src/world/core';
import { Frame } from '../src/geo/proj';

const read = (x: number, y: number) => new Uint8Array(readFileSync(new URL(`./fixtures/omt/14/${x}/${y}.pbf`, import.meta.url)));
const load = (x: number, y: number) => parseVectorTile(read(x, y), x, y, 'fixture');
const flat: Heights = { at: () => 0 };

/** Build every game tile of the given source tiles into one world index, as the game does. */
function world(tiles: SourceTile[], origin: { lat: number; lon: number }) {
  const frame = new Frame(origin);
  const index = new WorldIndex(flat);
  const cores: ChunkCore[] = [];
  const nodes = new Map<number, [number, number]>();
  for (const t of tiles) for (const [id, ll] of Object.entries(t.nodes)) nodes.set(+id, ll);
  const nodePos = (id: number): [number, number, number] | null => { const n = nodes.get(id); if (!n) return null; const [x, z] = frame.toLocal(n[0], n[1]); return [x, 0, z]; };
  for (const t of tiles) for (let dx = 0; dx < 4; dx++) for (let dy = 0; dy < 4; dy++) {
    const x = t.x * 4 + dx, y = t.y * 4 + dy;
    const core = buildCore(childTile(t, x, y), x, y, 16, frame, flat, { parked: false });
    cores.push(core); index.add(core, nodePos);
  }
  return { frame, index, cores };
}
const roadLength = (t: SourceTile, frame: Frame) => {
  let L = 0;
  for (const r of t.roads) for (let i = 1; i < r.nodes.length; i++) { const a = frame.toLocal(...t.nodes[r.nodes[i - 1]]), b = frame.toLocal(...t.nodes[r.nodes[i]]); L += Math.hypot(a[0] - b[0], a[1] - b[1]); }
  return L;
};

describe('cutting roads at the tile edge', () => {
  it('cuts exactly on the edge, on whole coordinates', () => {
    const parts = clipLine([[-100, 50], [200, 50]], 0, EXT);
    expect(parts).toEqual([[[0, 50], [200, 50]]]);
  });
  it('keeps both stretches of a road that leaves and comes back', () => {
    const parts = clipLine([[100, 100], [100, -50], [300, -50], [300, 100]], 0, EXT);
    expect(parts.length).toBe(2);
    expect(parts[0][parts[0].length - 1]).toEqual([100, 0]);
    expect(parts[1][0]).toEqual([300, 0]);
  });
  it('leaves a road running along the far edge to the neighbouring tile', () => {
    expect(clipLine([[10, EXT], [500, EXT]], 0, EXT)).toEqual([]);
    expect(clipLine([[10, 0], [500, 0]], 0, EXT).length).toBe(1);
  });
});

describe('Monaco (dense, steep, tunnels, sea)', () => {
  const t = load(8529, 5974);
  const drv = t.roads.filter((r) => r.drivable);
  it('reads roads, names, buildings and water', () => {
    expect(drv.length).toBeGreaterThan(500);
    expect(t.buildings.length).toBeGreaterThan(1500);
    const named = drv.filter((r) => r.highway !== 'service' && (r.name || r.ref)).length, all = drv.filter((r) => r.highway !== 'service').length;
    expect(named / all).toBeGreaterThan(0.7);
    expect(t.areas.some((a) => a.sea)).toBe(true);
    for (const r of drv) { expect(r.width).toBeGreaterThanOrEqual(2.8); expect(r.width).toBeLessThanOrEqual(16); }
  });
  it('joins the street network into one piece', () => {
    const parent = new Map<number, number>();
    const find = (a: number): number => { while (parent.get(a) !== a) a = parent.get(a)!; return a; };
    for (const r of drv) for (const n of r.nodes) if (!parent.has(n)) parent.set(n, n);
    for (const r of drv) for (let i = 1; i < r.nodes.length; i++) parent.set(find(r.nodes[i - 1]), find(r.nodes[i]));
    const size = new Map<number, number>();
    for (const r of drv) size.set(find(r.nodes[0]), (size.get(find(r.nodes[0])) ?? 0) + r.nodes.length);
    const total = [...size.values()].reduce((a, b) => a + b, 0);
    expect(Math.max(...size.values()) / total).toBeGreaterThan(0.9);
  });
  it('keeps tunnels and bridges apart from the streets they pass, joining only at their ends', () => {
    const uses = new Map<number, { level: string; end: boolean }[]>();
    for (const r of drv) r.nodes.forEach((n, i) => { const l = uses.get(n) ?? []; l.push({ level: `${r.layer}:${r.bridge}:${r.tunnel}`, end: i === 0 || i === r.nodes.length - 1 }); uses.set(n, l); });
    let mixed = 0;
    for (const l of uses.values()) if (new Set(l.map((u) => u.level)).size > 1) { mixed++; expect(l.some((u) => u.end)).toBe(true); }
    expect(mixed).toBeGreaterThan(10); // tunnel mouths and bridge ends do join the street network
  });
  it('recognises roundabouts by their shape and gives them a direction', () => {
    const rings = t.roads.filter((r) => r.inferredRing);
    expect(rings.length).toBeGreaterThan(0);
    for (const r of rings) { expect(r.nodes[0]).toBe(r.nodes[r.nodes.length - 1]); expect(r.roundabout).toBe(true); expect(r.oneway).toBe(1); }
  });
});

describe('Hallstatt: four neighbouring source tiles', () => {
  const registry: BoundaryRegistry = new Map();
  const tiles = [[8812, 5724], [8813, 5724], [8812, 5725], [8813, 5725]].map(([x, y]) => { const t = load(x, y); stitchBoundary(t, registry); return t; });
  const { frame, index, cores } = world(tiles, { lat: 47.5622, lon: 13.6493 });

  it('roads cut at a tile edge meet again on the other side', () => {
    let shared = 0;
    const ids = tiles.map((t) => new Set(t.boundary.map((b) => b.id)));
    for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) for (const id of ids[i]) if (ids[j].has(id)) shared++;
    expect(shared).toBeGreaterThan(8);
  });
  it('every stretch of road is built exactly once across all game tiles', () => {
    const built = cores.reduce((s, c) => s + c.segs.reduce((a, p) => a + Math.hypot(p.bx - p.ax, p.bz - p.az), 0), 0);
    const source = tiles.reduce((s, t) => s + roadLength(t, frame), 0);
    expect(Math.abs(built - source) / source).toBeLessThan(0.002);
  });
  it('a route can be driven from one source tile into another', () => {
    const g = index.graph;
    const tileOf = (roadId: number) => Math.floor(roadId / 131072);
    let crossings = 0, routed = 0;
    for (let i = 0; i < tiles.length; i++) for (const bn of tiles[i].boundary) {
      const node = g.nodes.get(bn.id);
      if (!node) continue;
      // Neighbours of the edge node reached over roads of two different source tiles.
      // (The router leaves farm tracks out, so only proper roads count here.)
      const links = new Map<number, number>();
      for (const e of node.out) if (e.road.routable) links.set(tileOf(e.road.id), e.to);
      for (const n of g.nodes.values()) for (const e of n.out) if (e.to === bn.id && e.road.routable) links.set(tileOf(e.road.id), e.from);
      if (links.size < 2) continue;
      crossings++;
      const [n1, n2] = [...links.values()];
      if (g.route(n1, n2) || g.route(n2, n1)) routed++;
    }
    expect(crossings).toBeGreaterThan(5);
    expect(routed).toBe(crossings);
  });
  it('a building that straddles a tile edge is built once, not twice', () => {
    const seen = new Map<string, number>();
    for (const c of cores) for (const b of c.buildings) {
      let cx = 0, cz = 0; for (const [x, z] of b.pts) { cx += x; cz += z; }
      const k = `${Math.round(cx / b.pts.length / 2)}:${Math.round(cz / b.pts.length / 2)}:${Math.round(b.b.height)}`;
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    const doubles = [...seen.values()].filter((n) => n > 1).length;
    expect(doubles).toBeLessThanOrEqual(1);
    expect(cores.reduce((s, c) => s + c.buildings.length, 0)).toBeGreaterThan(800);
  });
});

describe('places with little or nothing mapped', () => {
  it('open sea is one sheet of water and no roads', () => {
    const t = load(6371, 6489);
    expect(t.empty).toBe(false);
    expect(t.roads.length).toBe(0);
    expect(t.areas.length).toBe(1);
    expect(t.areas[0].sea).toBe(true);
  });
  it('a tile the server has nothing for is empty land, not an error', () => {
    const t = parseVectorTile(new Uint8Array(0), 100, 100, 'fixture');
    expect(t.empty).toBe(true);
    expect(childTile(t, 400, 400).roads.length).toBe(0);
  });
  it('sparse countryside still gives drivable tracks and roads', () => {
    const t = load(12869, 5811);
    expect(t.roads.filter((r) => r.drivable).length).toBeGreaterThan(100);
    expect(t.cover).toBeLessThan(0.1);
  });
});
