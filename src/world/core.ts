// Non-rendering world model shared by physics, minimap, routing and spawning.
// Everything is derived from the same normalised OSM tiles.
import type { TileData, Road } from '../geo/osm';
import { ROAD_RANK } from '../geo/osm';
import type { Frame } from '../geo/proj';
import { tileBounds } from '../geo/proj';
import { SpatialHash } from './spatial';

export interface Heights { at(x: number, z: number): number }

export interface Seg {
  owner: string; road: Road; ax: number; az: number; ay: number; bx: number; bz: number; by: number;
  hw: number; deck: boolean; nodeA: number; nodeB: number; // nodeA/B: OSM nodes bounding the parent edge
}
export interface Wall { owner: string; ax: number; az: number; bx: number; bz: number; ymin: number; ymax: number; kind: 'building' | 'rail' }
export interface GNode { id: number; x: number; z: number; y: number; out: GEdge[]; inc: number }
export interface GEdge { owner: string; from: number; to: number; road: Road; len: number; forward: boolean; refs?: number }
export interface Flag { kind: 'hairpin' | 'step'; x: number; z: number; roadId: number }

export interface ChunkCore {
  key: string; tile: { x: number; y: number }; segs: Seg[]; walls: Wall[]; edges: GEdge[]; flags: Flag[];
  parked: { x: number; z: number; y: number; yaw: number; seed: number }[];
  buildings: { b: TileData['buildings'][number]; pts: [number, number][]; base: number; collide: boolean }[];
  cx: number; cz: number; bounds: { minx: number; minz: number; maxx: number; maxz: number };
}

const SUB = 10; // metres between height samples along roads

function smooth(t: number) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }

/** Height profile for one road at each of its nodes (bridge/tunnel decks lifted or sunk). */
export function roadProfile(road: Road, pts: [number, number][], heights: Heights): (i: number, t: number) => number {
  const ground = pts.map(([x, z]) => heights.at(x, z));
  if (!road.bridge && !road.tunnel) return (i, t) => ground[i - 1] + (ground[i] - ground[i - 1]) * t;
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = s[s.length - 1];
  const h0 = ground[0], h1 = ground[ground.length - 1];
  const lin = (i: number, t: number) => { const si = s[i - 1] + (s[i] - s[i - 1]) * t; return { si, b: h0 + (h1 - h0) * (L ? si / L : 0) }; };
  if (L < 25) return (i, t) => lin(i, t).b;
  const ramp = Math.min(L / 2.2, 70);
  // Sample the span every ~8 m to find how far the deck must rise (or sink) for clearance.
  const along = (fn: (base: number, ground: number, sh: number) => void) => {
    for (let i = 1; i < pts.length; i++) {
      const segL = s[i] - s[i - 1], n = Math.max(1, Math.ceil(segL / 8));
      for (let k = 0; k <= n; k++) {
        const t = k / n, si = s[i - 1] + segL * t;
        const x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, z = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t;
        const b = h0 + (h1 - h0) * (L ? si / L : 0);
        fn(b, heights.at(x, z), smooth(Math.min(si, L - si) / ramp));
      }
    }
  };
  if (road.bridge) {
    const clearance = 5.5 * Math.max(1, road.layer);
    let need = 0;
    along((b, g, sh) => { if (sh > 0.6) need = Math.max(need, clearance - (b - g)); });
    need = Math.min(need, 0.14 * ramp);
    return (i, t) => { const { si, b } = lin(i, t); return b + need * smooth(Math.min(si, L - si) / ramp); };
  }
  const depth = 5.5 * Math.max(1, -road.layer);
  let need = 0;
  along((b, g, sh) => { if (sh > 0.6) need = Math.max(need, depth - (g - b)); });
  need = Math.min(need, 0.14 * ramp);
  return (i, t) => { const { si, b } = lin(i, t); return b - need * smooth(Math.min(si, L - si) / ramp); };
}

function pointInPoly(x: number, z: number, poly: [number, number][]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/** Build the physics/navigation core for one tile. Segments are owned by the tile holding their midpoint. */
export function buildCore(tile: TileData, tx: number, ty: number, z: number, frame: Frame, heights: Heights, opts: { drivesLeft?: boolean; parked?: boolean } = {}): ChunkCore {
  const tb = tileBounds(tx, ty, z);
  const [minx, maxz] = frame.toLocal(tb.s, tb.w);
  const [maxx, minz] = frame.toLocal(tb.n, tb.e);
  const inside = (x: number, zz: number) => x >= minx && x < maxx && zz >= minz && zz < maxz;
  const key = tile.key;
  const P = (id: number) => { const n = tile.nodes[id]; return n ? frame.toLocal(n[0], n[1]) : null; };
  const core: ChunkCore = { key, tile: { x: tx, y: ty }, segs: [], walls: [], edges: [], flags: [], buildings: [], parked: [], cx: (minx + maxx) / 2, cz: (minz + maxz) / 2, bounds: { minx, minz, maxx, maxz } };

  // A roundabout recognised from its shape runs anticlockwise where traffic keeps right, clockwise where it keeps left.
  for (const road of tile.roads) if (road.inferredRing) road.oneway = opts.drivesLeft ? -1 : 1;
  const NEAR = 120;
  const nearRoad: number[] = []; // midpoints of drivable ground-level pieces in or just outside the tile (x, z pairs)
  for (const road of tile.roads) {
    const ids = road.nodes.filter((n) => tile.nodes[n]);
    const pts = ids.map((n) => P(n)!) as [number, number][];
    if (pts.length < 2) continue;
    const deck = road.bridge || road.tunnel;
    let profFn: ((i: number, t: number) => number) | null = null;
    const prof = (i: number, t: number) => (profFn ??= roadProfile(road, pts, heights))(i, t);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.01) continue;
      // Quick reject: the node-to-node span never comes near this tile.
      if (Math.max(ax, bx) < minx - NEAR || Math.min(ax, bx) > maxx + NEAR || Math.max(az, bz) < minz - NEAR || Math.min(az, bz) > maxz + NEAR) continue;
      const n = Math.max(1, Math.ceil(len / SUB));
      let owned = 0;
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n;
        const sx = ax + (bx - ax) * t0, sz = az + (bz - az) * t0, ex = ax + (bx - ax) * t1, ez = az + (bz - az) * t1;
        const mx = (sx + ex) / 2, mz = (sz + ez) / 2;
        if (road.drivable && !deck && mx > minx - NEAR && mx < maxx + NEAR && mz > minz - NEAR && mz < maxz + NEAR) nearRoad.push(mx, mz);
        // Each ~10 m piece belongs to the tile under its midpoint, so a long straight road
        // between two distant map nodes exists wherever the car is, not only near its middle.
        if (!inside(mx, mz)) continue;
        owned++;
        const sy = deck ? prof(i, t0) : heights.at(sx, sz);
        const ey = deck ? prof(i, t1) : heights.at(ex, ez);
        core.segs.push({ owner: key, road, ax: sx, az: sz, ay: sy, bx: ex, bz: ez, by: ey, hw: road.width / 2, deck, nodeA: ids[i - 1], nodeB: ids[i] });
        // Railings on bridges and walls in tunnels keep both axles on the deck. Each piece
        // spans only its own deck height, so roads passing underneath stay open.
        const sAlong = cum[i - 1] + len * t0;
        if (deck && road.drivable && sAlong > 6 && sAlong + len / n < cum[cum.length - 1] - 6) {
          const nx = -(ez - sz) / (len / n), nz = (ex - sx) / (len / n), off = road.width / 2 + 0.4;
          const y0 = Math.min(sy, ey) - 0.4, y1 = Math.max(sy, ey) + (road.tunnel ? 5 : 1.1);
          for (const side of [1, -1]) core.walls.push({ owner: key, kind: 'rail', ax: sx + nx * off * side, az: sz + nz * off * side, bx: ex + nx * off * side, bz: ez + nz * off * side, ymin: y0, ymax: y1 });
        }
      }
      if (!owned) continue;
      // Hairpin check: a reversal > 150 degrees between two short segments is implausible.
      if (i >= 2) {
        const [px, pz] = pts[i - 2];
        const d1x = ax - px, d1z = az - pz, d2x = bx - ax, d2z = bz - az;
        const l1 = Math.hypot(d1x, d1z);
        const cos = (d1x * d2x + d1z * d2z) / (l1 * len || 1);
        if (cos < -0.866 && (l1 < 15 || len < 15) && inside(ax, az)) core.flags.push({ kind: 'hairpin', x: ax, z: az, roadId: road.id });
      }
      // Every tile that holds part of the span contributes its graph edge; the graph counts references.
      if (road.drivable) {
        const fwd = road.oneway !== -1, back = road.oneway !== 1;
        if (fwd) core.edges.push({ owner: key, from: ids[i - 1], to: ids[i], road, len, forward: true });
        if (back) core.edges.push({ owner: key, from: ids[i], to: ids[i - 1], road, len, forward: false });
      }
    }
  }

  // Deterministic parked cars along the kerb of two-way local streets; they have real colliders.
  if (opts.parked !== false) {
    const nodeDeg = new Map<number, number>();
    for (const r of tile.roads) for (const n of r.nodes) nodeDeg.set(n, (nodeDeg.get(n) ?? 0) + 1);
    const junctions: [number, number][] = [];
    for (const [id, d] of nodeDeg) if (d >= 2 && tile.nodes[id]) junctions.push(frame.toLocal(tile.nodes[id][0], tile.nodes[id][1]));
    const drv = opts.drivesLeft ? -1 : 1;
    for (const s of core.segs) {
      const road = s.road;
      if (s.deck || !road.drivable || road.oneway || road.width < 6.5 || !/^(residential|tertiary|unclassified|living_street)$/.test(road.highway)) continue;
      const len = Math.hypot(s.bx - s.ax, s.bz - s.az); if (len < 7) continue;
      const dx = (s.bx - s.ax) / len, dz = (s.bz - s.az) / len;
      let seed = (road.id * 2654435761 + Math.round(s.ax * 10) * 40503 + Math.round(s.az * 10)) >>> 0;
      const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
      for (let t = 3.5; t < len - 3.5; t += 6.5) {
        if (rnd() > 0.36) continue;
        const o = (s.hw - 1.05) * drv;
        const x = s.ax + dx * t + dz * o, zz = s.az + dz * t - dx * o;
        if (junctions.some(([jx, jz]) => Math.abs(jx - x) < 18 && Math.abs(jz - zz) < 18 && Math.hypot(jx - x, jz - zz) < 16)) continue;
        const y = s.ay + ((s.by - s.ay) * t) / len;
        core.parked.push({ x, z: zz, y, yaw: Math.atan2(-dz, dx), seed });
        const hl = 2.1, hw2 = 0.85, cs = [[hl, hw2], [hl, -hw2], [-hl, -hw2], [-hl, hw2]].map(([u, v]) => [x + dx * u + dz * v, zz + dz * u - dx * v]);
        for (let k = 0; k < 4; k++) core.walls.push({ owner: key, kind: 'building', ax: cs[k][0], az: cs[k][1], bx: cs[(k + 1) % 4][0], bz: cs[(k + 1) % 4][1], ymin: y - 0.5, ymax: y + 1.5 });
      }
    }
  }

  for (const b of tile.buildings) {
    const pts = b.ring.map(([la, lo]) => frame.toLocal(la, lo));
    let cx = 0, cz = 0;
    for (const [x, zz] of pts) { cx += x; cz += zz; }
    cx /= pts.length; cz /= pts.length;
    if (!inside(cx, cz)) continue;
    let base = Infinity;
    for (const [x, zz] of pts) base = Math.min(base, heights.at(x, zz));
    // No collider for overhangs, canopies, or footprints that a drivable road passes through.
    let collide = b.minHeight < 2.5 && b.kind !== 'roof' && b.kind !== 'carport';
    if (collide) {
      let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
      for (const [x, zz] of pts) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, zz); bz1 = Math.max(bz1, zz); }
      for (let k = 0; k < nearRoad.length; k += 2) {
        const x = nearRoad[k], zz = nearRoad[k + 1];
        if (x < bx0 || x > bx1 || zz < bz0 || zz > bz1) continue;
        if (pointInPoly(x, zz, pts)) { collide = false; break; }
      }
    }
    core.buildings.push({ b, pts, base, collide });
    if (collide) for (let i = 0; i < pts.length - 1; i++) core.walls.push({ owner: key, kind: 'building', ax: pts[i][0], az: pts[i][1], bx: pts[i + 1][0], bz: pts[i + 1][1], ymin: base - 1, ymax: base + b.height });
  }
  return core;
}

/** Graph of directed edges joined only at shared OSM node IDs. */
export class RoadGraph {
  nodes = new Map<number, GNode>();
  private byOwner = new Map<string, GEdge[]>();
  add(core: ChunkCore, pos: (id: number) => [number, number, number] | null) {
    this.byOwner.set(core.key, core.edges);
    for (const e of core.edges) {
      for (const id of [e.from, e.to]) if (!this.nodes.has(id)) { const p = pos(id); if (p) this.nodes.set(id, { id, x: p[0], y: p[1], z: p[2], out: [], inc: 0 }); }
      const a = this.nodes.get(e.from), b = this.nodes.get(e.to);
      if (!a || !b) continue;
      // A span crossing several tiles is offered by each of them: keep one edge, count its holders.
      const same = a.out.find((x) => x.to === e.to && x.road.id === e.road.id);
      if (same) same.refs = (same.refs ?? 1) + 1;
      else { e.refs = 1; a.out.push(e); b.inc++; }
    }
  }
  remove(key: string) {
    for (const e of this.byOwner.get(key) ?? []) {
      const a = this.nodes.get(e.from), b = this.nodes.get(e.to);
      if (!a) continue;
      const same = a.out.find((x) => x.to === e.to && x.road.id === e.road.id);
      if (!same) continue;
      same.refs = (same.refs ?? 1) - 1;
      if (same.refs <= 0) { a.out = a.out.filter((x) => x !== same); if (b) b.inc--; }
    }
    this.byOwner.delete(key);
    for (const [id, n] of this.nodes) if (!n.out.length && n.inc <= 0) this.nodes.delete(id);
  }
  /** A* shortest path over directed edges. */
  route(from: number, to: number, maxNodes = 40000): number[] | null {
    const goal = this.nodes.get(to);
    if (!goal || !this.nodes.has(from)) return null;
    const g = new Map<number, number>([[from, 0]]);
    const prev = new Map<number, number>();
    const open: [number, number][] = [[0, from]];
    const h = (id: number) => { const n = this.nodes.get(id)!; return Math.hypot(n.x - goal.x, n.z - goal.z); };
    let visited = 0;
    while (open.length && visited++ < maxNodes) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      const [, cur] = open.splice(bi, 1)[0];
      if (cur === to) {
        const path = [to];
        while (path[0] !== from) path.unshift(prev.get(path[0])!);
        return path;
      }
      for (const e of this.nodes.get(cur)?.out ?? []) {
        if (!e.road.routable && e.to !== to) continue;
        if (!this.nodes.has(e.to)) continue;
        const cost = g.get(cur)! + e.len * (e.road.highway === 'service' ? 2 : 1);
        if (cost < (g.get(e.to) ?? Infinity)) { g.set(e.to, cost); prev.set(e.to, cur); open.push([cost + h(e.to), e.to]); }
      }
    }
    return null;
  }
  nearestNode(x: number, z: number, filter?: (n: GNode) => boolean) {
    let best: GNode | null = null, bd = Infinity;
    for (const n of this.nodes.values()) {
      if (filter && !filter(n)) continue;
      const d = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
}

/** All loaded cores, indexed for surface height, collisions and nearest-road queries. */
export class WorldIndex {
  segs = new SpatialHash<Seg>(24);
  walls = new SpatialHash<Wall>(24);
  graph = new RoadGraph();
  cores = new Map<string, ChunkCore>();
  constructor(public heights: Heights) {}
  add(core: ChunkCore, nodePos: (id: number) => [number, number, number] | null) {
    this.cores.set(core.key, core);
    for (const s of core.segs) { const pad = s.hw + 2.5; this.segs.insert(core.key, s, Math.min(s.ax, s.bx) - pad, Math.min(s.az, s.bz) - pad, Math.max(s.ax, s.bx) + pad, Math.max(s.az, s.bz) + pad); }
    for (const w of core.walls) this.walls.insert(core.key, w, Math.min(w.ax, w.bx), Math.min(w.az, w.bz), Math.max(w.ax, w.bx), Math.max(w.az, w.bz));
    this.graph.add(core, nodePos);
  }
  remove(key: string) { this.segs.removeOwner(key); this.walls.removeOwner(key); this.graph.remove(key); this.cores.delete(key); }
  covers(x: number, z: number) {
    for (const c of this.cores.values()) { const b = c.bounds; if (x >= b.minx && x < b.maxx && z >= b.minz && z < b.maxz) return true; }
    return false;
  }

  /** Height of the ground surface (not road decks) at a point. */
  groundAt(x: number, z: number) { return this.heights.at(x, z) - 0.18; }

  /** Road surface under a point. Picks the deck nearest the hint height so bridges and the road below stay separate. */
  surface(x: number, z: number, hint: number): { y: number; seg: Seg | null; onRoad: boolean } {
    let best: Seg | null = null, by = 0, bd = Infinity, walk = false;
    for (const s of this.segs.query(x, z, x, z)) {
      const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (L2 || 1)));
      const px = s.ax + dx * t, pz = s.az + dz * t;
      const d = Math.hypot(x - px, z - pz);
      const sidewalk = s.road.sidewalk && !s.deck ? 2.2 : 0;
      if (d > s.hw + sidewalk + (s.deck ? 0.6 : 0.1)) continue;
      const y = s.ay + (s.by - s.ay) * t + (d > s.hw + 0.1 ? 0.14 : 0);
      if (y > hint + 0.9) continue; // can't step up onto a deck from below
      const score = Math.abs(y - hint);
      if (score < bd) { bd = score; best = s; by = y; walk = d > s.hw + 0.1; }
    }
    const g = this.heights.at(x, z) - 0.12;
    if (best && (best.deck || Math.abs(by - hint) <= Math.abs(g - hint) + 0.3)) return { y: by, seg: best, onRoad: !walk };
    return { y: g, seg: null, onRoad: false };
  }

  /** Nearest drivable segment for spawning (prefers routable roads, skips flagged hairpins). */
  nearestRoad(x: number, z: number, radius = 400, opts: { routable?: boolean } = {}) {
    let best: { seg: Seg; t: number; d: number } | null = null;
    const flagged = new Set<number>();
    for (const c of this.cores.values()) for (const f of c.flags) flagged.add(f.roadId);
    for (const s of this.segs.query(x - radius, z - radius, x + radius, z + radius)) {
      if (!s.road.drivable || flagged.has(s.road.id)) continue;
      if (opts.routable !== false && !s.road.routable) continue;
      const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (L2 || 1)));
      const d = Math.hypot(x - s.ax - dx * t, z - s.az - dz * t) - (ROAD_RANK[s.road.highway] ?? 0) * 0.5;
      if (!best || d < best.d) best = { seg: s, t, d };
    }
    return best;
  }
}
