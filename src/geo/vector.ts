// Vector-tile data source (OpenMapTiles schema, served by OpenFreeMap).
//
// Static tiles on a CDN answer in tens of milliseconds, so this is the default
// source. One z14 source tile is parsed into the same model the rest of the
// game already uses (roads with shared node ids, buildings, areas, waterways),
// then handed out as sixteen z16 game tiles.
//
// Vector tiles are made for drawing, not routing, so road topology is rebuilt:
//   * roads are cut exactly at the tile edge and re-joined across tiles,
//   * junction vertices that simplification removed are put back (a side
//     street ending on a through road, two roads crossing),
//   * bridges and tunnels only join other roads at their ends or at their own level.
import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { classifyRoad, type Area, type AreaKind, type Building, type LL, type Line, type Point, type Road, type TileData } from './osm';

export const SRC_Z = 14;
export const EXT = 4096;
const BUILDING_BUFFER = 224; // OpenMapTiles building layer: 14 px buffer at 256 px = 224 units
const CELL = 64;
const GW = Math.ceil(EXT / CELL) + 3;

type P2 = [number, number];
type BB = [number, number, number, number];
export type SrcRoad = Road & { bb: BB };
export type SrcBuilding = Building & { bb: BB; fa: number };
export type SrcArea = Area & { bb: BB };
export type SrcLine = Line & { bb: BB };
export type SrcPoint = Point & { px: number; py: number };
export interface BoundaryNode { edge: string; pos: number; group: number; id: number }
export type BoundaryRegistry = Map<string, { pos: number; group: number; id: number; ll: LL }[]>;

export interface SourceTile {
  x: number; y: number; key: string; version: string; empty: boolean;
  nodes: Record<number, LL>;
  roads: SrcRoad[]; buildings: SrcBuilding[]; areas: SrcArea[]; lines: SrcLine[]; points: SrcPoint[];
  boundary: BoundaryNode[];
  /** Share of the tile covered by building footprints (0..1): tells dense city from countryside. */
  cover: number;
  unitM: number;
  stats: { roads: number; drivable: number; inserted: number; snapped: number; crossings: number; named: number; buildings: number; split: number; ms: number };
}

const HIGHWAY: Record<string, string> = { motorway: 'motorway', trunk: 'trunk', primary: 'primary', secondary: 'secondary', tertiary: 'tertiary', minor: 'residential', service: 'service', track: 'track', raceway: 'unclassified' };
const LINKABLE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);

interface Raw { pts: P2[]; tags: Record<string, string>; group: number; drivable: boolean; closed: boolean; hw: string }

const vkey = (x: number, y: number) => x * 8192 + y;

/** Cut a polyline to the square [lo, hi]. Crossing points land exactly on the edge, on the integer grid. */
export function clipLine(pts: P2[], lo: number, hi: number): P2[][] {
  const out: P2[][] = [];
  let cur: P2[] | null = null;
  const snap = (x: number, y: number): P2 => [Math.abs(x - lo) < 1e-6 ? lo : Math.abs(x - hi) < 1e-6 ? hi : Math.round(x), Math.abs(y - lo) < 1e-6 ? lo : Math.abs(y - hi) < 1e-6 ? hi : Math.round(y)];
  const push = (p: P2) => { const l = cur![cur!.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) cur!.push(p); };
  const flush = () => { if (cur && cur.length > 1) out.push(cur); cur = null; };
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const dx = x1 - x0, dy = y1 - y0;
    let t0 = 0, t1 = 1, ok = true;
    const edge = (p: number, q: number) => {
      if (p === 0) { if (q < 0) ok = false; return; }
      const r = q / p;
      if (p < 0) { if (r > t1) ok = false; else if (r > t0) t0 = r; } else { if (r < t0) ok = false; else if (r < t1) t1 = r; }
    };
    edge(-dx, x0 - lo); if (ok) edge(dx, hi - x0); if (ok) edge(-dy, y0 - lo); if (ok) edge(dy, hi - y0);
    if (!ok) { flush(); continue; }
    const a: P2 = t0 > 0 ? snap(x0 + dx * t0, y0 + dy * t0) : [x0, y0];
    const b: P2 = t1 < 1 ? snap(x0 + dx * t1, y0 + dy * t1) : [x1, y1];
    if (!cur || t0 > 0) { flush(); cur = [a]; } else push(a);
    push(b);
    if (t1 < 1) flush();
  }
  flush();
  // A run lying entirely on the far edge belongs to the neighbouring tile.
  return out.filter((p) => !(p.every((q) => q[0] === hi) || p.every((q) => q[1] === hi)));
}

/** Sutherland-Hodgman: polygon (open ring) against the square [lo, hi]. */
function clipPoly(ring: P2[], lo: number, hi: number): P2[] {
  let pts = ring;
  for (let side = 0; side < 4 && pts.length; side++) {
    const inside = (p: P2) => (side === 0 ? p[0] >= lo : side === 1 ? p[0] <= hi : side === 2 ? p[1] >= lo : p[1] <= hi);
    const cut = (a: P2, b: P2): P2 => {
      if (side < 2) { const x = side === 0 ? lo : hi; return [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])]; }
      const y = side === 2 ? lo : hi; return [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), y];
    };
    const res: P2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ia = inside(a), ib = inside(b);
      if (ia) res.push(a);
      if (ia !== ib) res.push(cut(a, b));
    }
    pts = res;
  }
  return pts;
}

function ringArea(r: P2[]) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; }
function bbOf(pts: P2[]): BB { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const [x, y] of pts) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; } return [a, b, c, d]; }

/** Deterministic default height where the map has none (OpenMapTiles reports 5 m for those). */
function inferHeight(areaM2: number, cover: number, seed: number): { h: number; levels: number } {
  const r = ((seed * 2654435761) >>> 0) / 4294967296;
  const dense = cover > 0.22, mid = cover > 0.08;
  let lv: number;
  if (areaM2 < 45) lv = 1;
  else if (areaM2 < 180) lv = dense ? 3 + Math.floor(r * 3) : mid ? 2 + Math.floor(r * 2) : 1 + Math.floor(r * 2);
  else if (areaM2 < 900) lv = dense ? 4 + Math.floor(r * 4) : mid ? 2 + Math.floor(r * 3) : 1 + Math.floor(r * 2);
  else lv = dense ? 4 + Math.floor(r * 5) : mid ? 2 + Math.floor(r * 3) : 1 + Math.floor(r * 2);
  return { h: lv * 3.1 + 1, levels: lv };
}

export function parseVectorTile(buf: ArrayBuffer | Uint8Array, x: number, y: number, version = ''): SourceTile {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const N = 2 ** SRC_Z;
  const lonOf = (px: number) => ((x + px / EXT) / N) * 360 - 180;
  const latOf = (py: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / EXT)) / N))) * 180) / Math.PI;
  const ll = (p: P2): LL => [latOf(p[1]), lonOf(p[0])];
  const unitM = (40075016.686 * Math.cos((latOf(EXT / 2) * Math.PI) / 180)) / N / EXT;
  const tileSeq = x * N + y;
  const tile: SourceTile = { x, y, key: `${SRC_Z}/${x}/${y}`, version, empty: true, nodes: {}, roads: [], buildings: [], areas: [], lines: [], points: [], boundary: [], cover: 0, unitM,
    stats: { roads: 0, drivable: 0, inserted: 0, snapped: 0, crossings: 0, named: 0, buildings: 0, split: 0, ms: 0 } };
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (!bytes.length) return tile;
  const vt = new VectorTile(new PbfReader(bytes));
  tile.empty = Object.keys(vt.layers).length === 0;
  let areaId = tileSeq * 131072;

  // ── Buildings (first: how built-up the tile is decides how wide its streets are drawn) ──
  const bl = vt.layers.building;
  const pending: { outer: P2[]; h: number; min: number; split: boolean; colour: string }[] = [];
  let footprint = 0;
  for (let i = 0; bl && i < bl.length; i++) {
    const f = bl.feature(i), p = f.properties as Record<string, string | number | boolean>;
    if (f.type !== 3 || p.hide_3d) continue;
    const h = typeof p.render_height === 'number' ? p.render_height : 5, min = typeof p.render_min_height === 'number' ? p.render_min_height : 0;
    for (const poly of classifyRings(f.loadGeometry())) {
      let outer = poly[0].map((q): P2 => [q.x, q.y]);
      if (outer.length < 4) continue;
      const bb = bbOf(outer);
      // Both tiles that see a building across their shared edge must agree who draws it.
      // If it reaches further than the buffer on either side, each tile draws its own part.
      const crosses = bb[0] < 0 || bb[1] < 0 || bb[2] > EXT || bb[3] > EXT;
      let split = false;
      if (crosses) {
        const B = BUILDING_BUFFER - 1;
        const cut = bb[0] <= -B || bb[1] <= -B || bb[2] >= EXT + B || bb[3] >= EXT + B;
        const deep = (bb[0] < 0 && bb[2] > B) || (bb[2] > EXT && bb[0] < EXT - B) || (bb[1] < 0 && bb[3] > B) || (bb[3] > EXT && bb[1] < EXT - B);
        split = cut || deep;
      }
      if (split) {
        const open = outer.slice(0, -1);
        const c = clipPoly(open, 0, EXT);
        if (c.length < 3 || Math.abs(ringArea(c)) < 4) continue;
        outer = [...c, c[0]];
        tile.stats.split++;
      }
      const a = Math.abs(ringArea(outer));
      if (!split && bb[0] >= 0 && bb[1] >= 0 && bb[2] <= EXT && bb[3] <= EXT) footprint += a; else if (split) footprint += a;
      pending.push({ outer, h, min, split, colour: typeof p.colour === 'string' ? p.colour : '' });
    }
  }
  tile.cover = Math.min(1, footprint / (EXT * EXT));
  const cover = tile.cover, urban = cover > 0.15;
  let bid = tileSeq * 131072;
  for (const b of pending) {
    const id = bid++;
    const areaM2 = Math.abs(ringArea(b.outer)) * unitM * unitM;
    let h = b.h, levels = Math.max(1, Math.round((b.h - b.min) / 3.2)), src: Building['heightSource'] = 'tag';
    if (b.h === 5 && b.min === 0) { const g = inferHeight(areaM2, tile.cover, id); h = g.h; levels = g.levels; src = 'default'; }
    if (h <= b.min) h = b.min + 3;
    tile.buildings.push({ id, ring: b.outer.map(ll), height: h, minHeight: b.min, levels, roof: b.split ? 'flat' : '', kind: '', name: '', landmark: false, heightSource: src, colour: b.colour || undefined, bb: bbOf(b.outer), fa: Math.abs(ringArea(b.outer)) });
  }
  tile.stats.buildings = tile.buildings.length;

  // ── Roads ──
  const raws: Raw[] = [];
  const tr = vt.layers.transportation;
  for (let i = 0; tr && i < tr.length; i++) {
    const f = tr.feature(i), p = f.properties as Record<string, string | number | boolean>;
    const cls = String(p.class ?? '');
    const ped = cls === 'path' && p.subclass === 'pedestrian';
    if (f.type === 3) {
      if (!ped || p.brunnel === 'tunnel') continue;
      for (const poly of classifyRings(f.loadGeometry())) {
        const outer = poly[0].map((q): P2 => [q.x, q.y]);
        if (outer.length < 4) continue;
        tile.areas.push({ id: areaId++, kind: 'pedestrian', ring: outer.map(ll), holes: poly.slice(1).map((h) => h.map((q) => ll([q.x, q.y]))), bb: bbOf(outer) });
      }
      continue;
    }
    if (f.type !== 2) continue;
    let hw = HIGHWAY[cls];
    if (ped) hw = 'pedestrian';
    if (!hw) continue;
    if (p.ramp && LINKABLE.has(hw)) hw += '_link';
    const bridge = p.brunnel === 'bridge', tunnel = p.brunnel === 'tunnel';
    const level = typeof p.layer === 'number' ? p.layer : bridge ? 1 : tunnel ? -1 : 0;
    const tags: Record<string, string> = { highway: hw, layer: String(level) };
    if (bridge) tags.bridge = 'yes';
    if (tunnel) tags.tunnel = 'yes';
    if (p.oneway === 1) tags.oneway = 'yes'; else if (p.oneway === -1) tags.oneway = '-1';
    // The tiles carry no lane counts or widths, so each class gets a typical cross-section,
    // wider where the tile is built-up.
    const one = !!tags.oneway || hw === 'motorway';
    const shape: [number, number] | null =
      hw === 'motorway' ? [one ? 3 : 4, 0] :
      hw.endsWith('_link') ? [1, 4.4] :
      hw === 'trunk' || hw === 'primary' ? (one ? [urban ? 3 : 2, 0] : [urban ? 4 : 2, 0]) :
      hw === 'secondary' ? (one ? [2, 6.6] : [2, urban ? 7.6 : 6.6]) :
      hw === 'tertiary' ? (one ? (urban ? [2, 6.2] : [1, 4.6]) : [2, urban ? 7.2 : 6.2]) :
      hw === 'residential' || hw === 'unclassified' ? (one ? [1, urban ? 5 : 4.4] : [2, urban ? 7 : 5.8]) :
      null;
    if (shape) { tags.lanes = String(shape[0]); if (shape[1]) tags.width = String(shape[1]); }
    if (!urban && cover < 0.04) tags.sidewalk = 'no';
    if (p.access === 'no') tags.access = 'private';
    if (typeof p.service === 'string') tags.service = p.service;
    if (typeof p.surface === 'string') tags.surface = p.surface;
    const group = level * 4 + (bridge ? 1 : tunnel ? 2 : 0);
    for (const line of f.loadGeometry()) {
      for (const part of clipLine(line.map((q): P2 => [q.x, q.y]), 0, EXT)) {
        const closed = part.length > 3 && part[0][0] === part[part.length - 1][0] && part[0][1] === part[part.length - 1][1];
        raws.push({ pts: part, tags: { ...tags }, group, drivable: hw !== 'pedestrian' && tags.access !== 'private', closed, hw });
      }
    }
  }
  tile.stats.roads = raws.length;

  // ── Rebuild junctions among drivable roads ──
  const drv = raws.filter((r) => r.drivable);
  tile.stats.drivable = drv.length;
  // Flat segment table and a grid over it.
  const segRoad: number[] = [], segIdx: number[] = [];
  const grid = new Map<number, number[]>();
  const cellsOf = (ax: number, ay: number, bx: number, by: number, pad: number, fn: (c: number) => void) => {
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - pad) / CELL)), x1 = Math.min(GW - 1, Math.floor((Math.max(ax, bx) + pad) / CELL));
    const y0 = Math.max(0, Math.floor((Math.min(ay, by) - pad) / CELL)), y1 = Math.min(GW - 1, Math.floor((Math.max(ay, by) + pad) / CELL));
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) fn(cx + cy * GW);
  };
  drv.forEach((r, ri) => {
    for (let j = 0; j + 1 < r.pts.length; j++) {
      const s = segRoad.length; segRoad.push(ri); segIdx.push(j);
      cellsOf(r.pts[j][0], r.pts[j][1], r.pts[j + 1][0], r.pts[j + 1][1], 3, (c) => { const l = grid.get(c); if (l) l.push(s); else grid.set(c, [s]); });
    }
  });
  const vcount = new Map<number, number>();
  for (const r of drv) for (const p of r.pts) vcount.set(vkey(p[0], p[1]), (vcount.get(vkey(p[0], p[1])) ?? 0) + 1);
  const inserts = new Map<number, { t: number; x: number; y: number }[]>(); // by segment id
  const addInsert = (s: number, t: number, px: number, py: number) => { const l = inserts.get(s); if (l) l.push({ t, x: px, y: py }); else inserts.set(s, [{ t, x: px, y: py }]); };
  const onEdge = (p: P2) => p[0] === 0 || p[0] === EXT || p[1] === 0 || p[1] === EXT;

  // (a) A vertex lying on another road's segment, where that road has no vertex: a side street
  // meeting a straight through road, or a bend touching a crossing road.
  drv.forEach((r, ri) => {
    const last = r.pts.length - 1;
    for (let vi = 0; vi <= last; vi++) {
      const v = r.pts[vi];
      const isEnd = !r.closed && (vi === 0 || vi === last);
      if (onEdge(v)) continue;
      if ((vcount.get(vkey(v[0], v[1])) ?? 0) > 1) continue; // already shares a vertex with something
      const tau = isEnd ? 2.5 : 1.5;
      let best: { d: number; s: number; t: number } | null = null;
      const seen = new Set<number>();
      cellsOf(v[0], v[1], v[0], v[1], 3, (c) => {
        for (const s of grid.get(c) ?? []) {
          if (seen.has(s)) continue; seen.add(s);
          const k = segRoad[s], j = segIdx[s];
          if (k === ri && (j === vi || j === vi - 1)) continue;
          if (drv[k].group !== r.group) continue;
          const a = drv[k].pts[j], b = drv[k].pts[j + 1];
          const ex = b[0] - a[0], ey = b[1] - a[1], L2 = ex * ex + ey * ey; if (!L2) continue;
          const t = Math.max(0, Math.min(1, ((v[0] - a[0]) * ex + (v[1] - a[1]) * ey) / L2));
          const d = Math.hypot(v[0] - a[0] - ex * t, v[1] - a[1] - ey * t);
          if (d <= tau && (!best || d < best.d)) best = { d, s, t };
        }
      });
      if (!best) continue;
      const bs = best as { d: number; s: number; t: number };
      const k = segRoad[bs.s], j = segIdx[bs.s];
      const a = drv[k].pts[j], b = drv[k].pts[j + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (bs.t * L <= 2.5) { if (isEnd) { r.pts[vi] = [a[0], a[1]]; tile.stats.snapped++; } }
      else if ((1 - bs.t) * L <= 2.5) { if (isEnd) { r.pts[vi] = [b[0], b[1]]; tile.stats.snapped++; } }
      else { addInsert(bs.s, bs.t, v[0], v[1]); tile.stats.inserted++; }
    }
  });

  // (b) Two roads at the same level crossing where neither kept a vertex.
  const orient = (a: P2, b: P2, c: P2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const tested = new Set<number>();
  const NS = segRoad.length + 1;
  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const s1 = list[i], s2 = list[j];
      const r1 = segRoad[s1], r2 = segRoad[s2];
      if (r1 === r2 || drv[r1].group !== drv[r2].group) continue;
      const pk = s1 < s2 ? s1 * NS + s2 : s2 * NS + s1;
      if (tested.has(pk)) continue; tested.add(pk);
      const a1 = drv[r1].pts[segIdx[s1]], b1 = drv[r1].pts[segIdx[s1] + 1], a2 = drv[r2].pts[segIdx[s2]], b2 = drv[r2].pts[segIdx[s2] + 1];
      const d1 = orient(a2, b2, a1), d2 = orient(a2, b2, b1), d3 = orient(a1, b1, a2), d4 = orient(a1, b1, b2);
      if (!((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) || !((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) continue;
      const t = d1 / (d1 - d2), u = d3 / (d3 - d4);
      const px = Math.round(a1[0] + (b1[0] - a1[0]) * t), py = Math.round(a1[1] + (b1[1] - a1[1]) * t);
      addInsert(s1, t, px, py); addInsert(s2, u, px, py);
      tile.stats.crossings++;
    }
  }
  // Apply the insertions.
  if (inserts.size) {
    const perRoad = new Map<number, Map<number, { t: number; x: number; y: number }[]>>();
    for (const [s, list] of inserts) { let m = perRoad.get(segRoad[s]); if (!m) perRoad.set(segRoad[s], (m = new Map())); m.set(segIdx[s], list); }
    for (const [ri, m] of perRoad) {
      const r = drv[ri], out: P2[] = [];
      for (let j = 0; j < r.pts.length; j++) {
        out.push(r.pts[j]);
        const l = m.get(j);
        if (l) for (const q of l.sort((a, b) => a.t - b.t)) out.push([q.x, q.y]);
      }
      r.pts = out;
    }
  }
  for (const r of raws) { // drop repeated points left by snapping and rounding
    const out: P2[] = [];
    for (const p of r.pts) { const l = out[out.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) out.push(p); }
    r.pts = out;
    r.closed = out.length > 3 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1];
  }

  // ── Street names: the name layer carries the same centre lines, merged per name ──
  const nameGrid = new Map<number, { ax: number; ay: number; bx: number; by: number; name: string; ref: string }[]>();
  const tn = vt.layers.transportation_name;
  for (let i = 0; tn && i < tn.length; i++) {
    const f = tn.feature(i), p = f.properties as Record<string, string | number | boolean>;
    if (f.type !== 2) continue;
    const name = String(p['name:latin'] ?? p.name ?? ''), ref = String(p.ref ?? '');
    if (!name && !ref) continue;
    for (const line of f.loadGeometry()) for (let j = 0; j + 1 < line.length; j++) {
      const e = { ax: line[j].x, ay: line[j].y, bx: line[j + 1].x, by: line[j + 1].y, name, ref };
      cellsOf(e.ax, e.ay, e.bx, e.by, 4, (c) => { const l = nameGrid.get(c); if (l) l.push(e); else nameGrid.set(c, [e]); });
    }
  }
  const nameAt = (px: number, py: number, dx: number, dy: number) => {
    let best: { d: number; name: string; ref: string } | null = null;
    const dl = Math.hypot(dx, dy) || 1;
    cellsOf(px, py, px, py, 4, (c) => {
      for (const e of nameGrid.get(c) ?? []) {
        const ex = e.bx - e.ax, ey = e.by - e.ay, L2 = ex * ex + ey * ey; if (!L2) continue;
        if (Math.abs(ex * dx + ey * dy) / (Math.sqrt(L2) * dl) < 0.8) continue;
        const t = Math.max(0, Math.min(1, ((px - e.ax) * ex + (py - e.ay) * ey) / L2));
        const d = Math.hypot(px - e.ax - ex * t, py - e.ay - ey * t);
        if (d <= 4 && (!best || d < best.d)) best = { d, name: e.name, ref: e.ref };
      }
    });
    return best as { d: number; name: string; ref: string } | null;
  };
  if (nameGrid.size) for (const r of raws) {
    // Sample the middle of the longest stretch, then the quarter points.
    let total = 0; const cum = [0];
    for (let j = 1; j < r.pts.length; j++) { total += Math.hypot(r.pts[j][0] - r.pts[j - 1][0], r.pts[j][1] - r.pts[j - 1][1]); cum.push(total); }
    for (const frac of [0.5, 0.25, 0.75]) {
      const want = total * frac; let j = 1; while (j < cum.length - 1 && cum[j] < want) j++;
      const a = r.pts[j - 1], b = r.pts[j], segL = cum[j] - cum[j - 1] || 1, t = (want - cum[j - 1]) / segL;
      const hit = nameAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, b[0] - a[0], b[1] - a[1]);
      if (hit) { if (hit.name) r.tags.name = hit.name; if (hit.ref) r.tags.ref = hit.ref; tile.stats.named++; break; }
    }
  }

  // ── Node ids: same position means same node, except that bridges and tunnels
  // do not join a road at another level unless one of them ends there ──
  const sites = new Map<number, { end: boolean; groups: number[] }>();
  for (const r of raws) {
    const last = r.pts.length - 1;
    r.pts.forEach((p, i) => {
      const k = vkey(p[0], p[1]);
      let s = sites.get(k); if (!s) sites.set(k, (s = { end: false, groups: [] }));
      if (!r.closed && (i === 0 || i === last)) s.end = true;
      if (!s.groups.includes(r.group)) s.groups.push(r.group);
    });
  }
  const WORLD = N * EXT; // 2^26 positions around the globe at this zoom
  const idOf = (p: P2, group: number): number => {
    // Position on the global grid, so the same spot gets the same id from either side of a tile edge.
    const base = ((x * EXT + p[0]) % WORLD) * WORLD + (y * EXT + p[1]) + 1;
    const s = sites.get(vkey(p[0], p[1]))!;
    if (s.end || s.groups.length === 1) return base;
    const gi = Math.min(3, s.groups.slice().sort((a, b) => a - b).indexOf(group));
    return gi === 0 ? base : gi === 1 ? -base : gi === 2 ? base + 4503599627370496 : -base - 4503599627370496;
  };
  const seenBoundary = new Set<number>();
  let rid = tileSeq * 131072;
  for (const r of raws) {
    if (r.pts.length < 2) continue;
    // A small closed ring without a direction is a roundabout: orient it anticlockwise
    // (as seen on the map), the direction of travel where traffic keeps right.
    let pts = r.pts, inferred = false;
    if (r.drivable && r.closed && !r.tags.oneway && r.hw !== 'service' && r.hw !== 'track') {
      const A = Math.abs(ringArea(pts)) * unitM * unitM;
      let per = 0; for (let j = 1; j < pts.length; j++) per += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]) * unitM;
      if (per < 400 && per > 20 && (4 * Math.PI * A) / (per * per) > 0.55) {
        // Screen coordinates (y down): a positive shoelace area is clockwise on the map.
        if (ringArea(pts) < 0) pts = pts.slice().reverse();
        r.tags.junction = 'roundabout'; inferred = true;
      }
    }
    const ids = pts.map((p) => idOf(p, r.group));
    const road = classifyRoad(rid++, ids, r.tags) as SrcRoad | null;
    if (!road) continue;
    if (inferred) road.inferredRing = true;
    road.bb = bbOf(pts);
    tile.roads.push(road);
    pts.forEach((p, i) => {
      tile.nodes[ids[i]] = ll(p);
      if (!r.drivable || !onEdge(p) || seenBoundary.has(ids[i])) return;
      seenBoundary.add(ids[i]);
      // Vertical edges are named by the tile to their right, horizontal ones by the tile below.
      const edge = p[0] === 0 ? `V:${x}:${y}` : p[0] === EXT ? `V:${x + 1}:${y}` : p[1] === 0 ? `H:${x}:${y}` : `H:${x}:${y + 1}`;
      tile.boundary.push({ edge, pos: p[0] === 0 || p[0] === EXT ? p[1] : p[0], group: r.group, id: ids[i] });
    });
  }

  // ── Water, land cover, land use ──
  const polys = (layerName: string, kindOf: (p: Record<string, string | number | boolean>) => { kind: AreaKind; sea?: boolean } | null) => {
    const layer = vt.layers[layerName];
    for (let i = 0; layer && i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 3) continue;
      const k = kindOf(f.properties as Record<string, string | number | boolean>);
      if (!k) continue;
      for (const poly of classifyRings(f.loadGeometry())) {
        const outer = poly[0].map((q): P2 => [q.x, q.y]);
        if (outer.length < 4) continue;
        const area: SrcArea = { id: areaId++, kind: k.kind, ring: outer.map(ll), holes: poly.slice(1).filter((h) => h.length >= 4).map((h) => h.map((q) => ll([q.x, q.y]))), bb: bbOf(outer) };
        if (k.sea) area.sea = true;
        tile.areas.push(area);
      }
    }
  };
  polys('landuse', (p) => {
    const c = String(p.class ?? '');
    if (/^(pitch|playground|cemetery|stadium|track)$/.test(c)) return { kind: 'park' };
    if (/^(retail|commercial|industrial|railway|school|university|college|hospital|library|bus_station|military|garages|kindergarten)$/.test(c)) return { kind: 'paved' };
    return null;
  });
  polys('landcover', (p) => {
    const c = String(p.class ?? ''), sc = String(p.subclass ?? '');
    if (c === 'wood') return { kind: 'wood' };
    if (c === 'grass') return { kind: /^(park|garden|recreation_ground|village_green|golf_course)$/.test(sc) ? 'park' : 'grass' };
    if (c === 'wetland') return { kind: 'grass' };
    if (c === 'farmland') return { kind: 'farmland' };
    if (c === 'sand') return { kind: 'sand' };
    return null;
  });
  polys('water', (p) => (p.brunnel === 'tunnel' ? null : { kind: 'water', sea: p.class === 'ocean' }));

  // ── Rivers, streams and canals as centre lines ──
  const ww = vt.layers.waterway;
  for (let i = 0; ww && i < ww.length; i++) {
    const f = ww.feature(i), p = f.properties as Record<string, string | number | boolean>;
    if (f.type !== 2 || p.brunnel === 'tunnel') continue;
    const c = String(p.class ?? '');
    const kind: Line['kind'] | null = c === 'river' ? 'river' : c === 'canal' ? 'canal' : c === 'stream' ? 'stream' : null;
    if (!kind) continue;
    for (const line of f.loadGeometry()) for (const part of clipLine(line.map((q): P2 => [q.x, q.y]), 0, EXT)) {
      tile.lines.push({ id: areaId++, kind, nodes: part.map(ll), width: kind === 'river' ? 12 : kind === 'canal' ? 8 : 3, bb: bbOf(part) });
    }
  }

  // ── Points worth showing ──
  const poi = vt.layers.poi;
  for (let i = 0; poi && i < poi.length; i++) {
    const f = poi.feature(i), p = f.properties as Record<string, string | number | boolean>;
    if (f.type !== 1 || p.subclass !== 'bus_stop') continue;
    const g = f.loadGeometry()[0]?.[0]; if (!g || g.x < 0 || g.y < 0 || g.x >= EXT || g.y >= EXT) continue;
    tile.points.push({ id: areaId++, kind: 'bus_stop', lat: latOf(g.y), lon: lonOf(g.x), name: typeof p.name === 'string' ? p.name : undefined, px: g.x, py: g.y });
  }
  tile.stats.ms = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
  return tile;
}

/**
 * Join a freshly parsed tile to its neighbours. Roads were cut at the tile edge by each
 * tile on its own, so the two cut points can differ by a fraction of a metre. The first
 * tile to arrive names the node; later tiles adopt its id and exact position.
 */
export function stitchBoundary(tile: SourceTile, registry: BoundaryRegistry, tolerance = 4) {
  const alias = new Map<number, number>();
  for (const b of tile.boundary) {
    let list = registry.get(b.edge);
    if (!list) registry.set(b.edge, (list = []));
    let best: { pos: number; group: number; id: number; ll: LL } | null = null;
    for (const e of list) if (e.group === b.group && Math.abs(e.pos - b.pos) <= tolerance && (!best || Math.abs(e.pos - b.pos) < Math.abs(best.pos - b.pos))) best = e;
    if (!best) { list.push({ pos: b.pos, group: b.group, id: b.id, ll: tile.nodes[b.id] }); continue; }
    if (best.id !== b.id) { alias.set(b.id, best.id); delete tile.nodes[b.id]; }
    tile.nodes[best.id] = best.ll;
    b.id = best.id;
  }
  if (alias.size) for (const r of tile.roads) for (let i = 0; i < r.nodes.length; i++) { const a = alias.get(r.nodes[i]); if (a !== undefined) r.nodes[i] = a; }
  return alias.size;
}

/** One of the sixteen z16 game tiles inside a z14 source tile. Shares objects with the source; nothing is copied. */
export function childTile(src: SourceTile, x16: number, y16: number): TileData {
  const ox = (x16 & 3) * (EXT / 4), oy = (y16 & 3) * (EXT / 4), size = EXT / 4;
  const m = Math.ceil(140 / src.unitM);
  const hit = (bb: BB, pad: number) => bb[2] >= ox - pad && bb[0] <= ox + size + pad && bb[3] >= oy - pad && bb[1] <= oy + size + pad;
  const buildings = src.buildings.filter((b) => hit(b.bb, m));
  // Built-up share of this game tile: footprints centred inside it.
  let fa = 0;
  for (const b of buildings) { const cx = (b.bb[0] + b.bb[2]) / 2, cy = (b.bb[1] + b.bb[3]) / 2; if (cx >= ox && cx < ox + size && cy >= oy && cy < oy + size) fa += b.fa; }
  return {
    key: `16/${x16}/${y16}`, fetchedAt: src.version, source: 'openfreemap', nodes: src.nodes,
    roads: src.roads.filter((r) => hit(r.bb, m)), buildings,
    areas: src.areas.filter((a) => hit(a.bb, 0)), lines: src.lines.filter((l) => hit(l.bb, 8)),
    points: src.points.filter((p) => p.px >= ox && p.px < ox + size && p.py >= oy && p.py < oy + size),
    empty: src.empty, cover: Math.min(1, fa / (size * size)),
  };
}
