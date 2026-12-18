// DEVELOPMENT TEST TRACK — synthetic data in Overpass format, not a real place.
// Used for automated tests and offline development only. It is never listed
// as a real location and the UI labels it clearly.
import { normalize, type TileData } from '../geo/osm';
import { tileBounds } from '../geo/proj';

export const TRACK_ORIGIN = { lat: 0.004, lon: 0.004 }; // open ocean off West Africa: obviously not a city
export const TRACK_NAME = 'Development test track (synthetic, not a real place)';

type El = { type: 'node' | 'way'; id: number; lat?: number; lon?: number; nodes?: number[]; tags?: Record<string, string> };

export function trackElements(): El[] {
  const els: El[] = [];
  let nid = 1000, wid = 1;
  const cosl = Math.cos((TRACK_ORIGIN.lat * Math.PI) / 180);
  const node = (x: number, z: number, tags?: Record<string, string>) => { const id = nid++; els.push({ type: 'node', id, lat: TRACK_ORIGIN.lat - z / 111320, lon: TRACK_ORIGIN.lon + x / (111320 * cosl), tags }); return id; };
  const way = (nodes: number[], tags: Record<string, string>) => { els.push({ type: 'way', id: wid++, nodes, tags }); return wid - 1; };
  const N = 6, B = 120; // 6x6 grid of 120 m blocks
  const grid: number[][] = [];
  for (let i = 0; i <= N; i++) { grid[i] = []; for (let j = 0; j <= N; j++) grid[i][j] = node(i * B, j * B, (i + j) % 3 === 0 ? { highway: 'traffic_signals' } : undefined); }
  const names = ['Alder', 'Birch', 'Cedar', 'Dune', 'Elm', 'Fern', 'Grove'];
  for (let j = 0; j <= N; j++) {
    const tags: Record<string, string> = j === 3 ? { highway: 'primary', name: 'Test Avenue', lanes: '4', maxspeed: '50' } : { highway: 'residential', name: `${names[j]} Street` };
    if (j === 1) tags.oneway = 'yes';
    if (j === 5) tags.oneway = '-1';
    way(grid.map((col) => col[j]), tags);
  }
  for (let i = 0; i <= N; i++) {
    if (i === 3) continue; // replaced by the roundabout spur pair below
    const tags: Record<string, string> = { highway: i === 0 || i === N ? 'tertiary' : 'residential', name: `${i + 1} Lane` };
    way(grid[i].slice(), tags);
  }
  // Column 3 runs into a roundabout at the centre (3,3).
  const cx = 3 * B, cz = 3 * B, R = 22;
  const ring: number[] = [];
  for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; ring.push(node(cx + Math.cos(a) * R, cz + Math.sin(a) * R)); }
  way([...ring, ring[0]], { highway: 'tertiary', junction: 'roundabout', name: 'Test Circle' });
  // Spurs join the ring at shared nodes (k=3 south, k=9 north).
  way([grid[3][0], grid[3][1], grid[3][2], ring[9]], { highway: 'residential', name: '4 Lane' });
  way([ring[3], grid[3][4], grid[3][5], grid[3][6]], { highway: 'residential', name: '4 Lane' });
  // A bridge crossing Cedar Street with no shared node, plus approach ramps.
  const bA = node(1.5 * B, 1.3 * B), b0 = node(1.5 * B, 1.45 * B), b1 = node(1.5 * B, 2.55 * B), bB = node(1.5 * B, 2.7 * B);
  way([grid[1][1], bA], { highway: 'tertiary', name: 'Overpass Road' });
  way([bA, b0], { highway: 'tertiary', name: 'Overpass Road' });
  way([b0, b1], { highway: 'tertiary', name: 'Overpass Road', bridge: 'yes', layer: '1' });
  way([b1, bB, grid[1][3]], { highway: 'tertiary', name: 'Overpass Road' });
  // Cedar Street at j=2 has its own nodes along x; make a crossing node only on Cedar (not shared).
  // A private drive and a footpath that must not be routable.
  way([grid[5][5], node(5 * B + 40, 5 * B + 40)], { highway: 'service', access: 'private', name: 'Private Drive' });
  // Buildings: a ring of footprints in each block, varied heights; one landmark tower.
  let bid = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    if (i === 2 && j === 2) continue; // park
    for (let k = 0; k < 4; k++) {
      const x0 = i * B + 18 + (k % 2) * 46, z0 = j * B + 18 + Math.floor(k / 2) * 46;
      if (i === 1 && (j === 1 || j === 2)) continue; // leave the bridge corridor clear
      if (i === 2 && j === 3 && k < 2) continue;
      const w = 34, d = 34;
      const ids = [node(x0, z0), node(x0 + w, z0), node(x0 + w, z0 + d), node(x0, z0 + d)];
      bid++;
      const tags: Record<string, string> = { building: bid % 5 === 0 ? 'house' : 'apartments' };
      if (bid % 3 === 0) tags['building:levels'] = String(2 + (bid % 7));
      if (i === 4 && j === 2 && k === 0) Object.assign(tags, { height: '120', name: 'Test Tower', tourism: 'attraction' });
      way([...ids, ids[0]], tags);
    }
  }
  const p = [node(2 * B + 10, 2 * B + 10), node(3 * B - 10, 2 * B + 10), node(3 * B - 10, 3 * B - 30), node(2 * B + 10, 3 * B - 30)];
  way([...p, p[0]], { leisure: 'park', name: 'Test Park' });
  const w = [node(2 * B + 30, 2 * B + 30), node(2 * B + 70, 2 * B + 28), node(2 * B + 75, 2 * B + 60), node(2 * B + 32, 2 * B + 62)];
  way([...w, w[0]], { natural: 'water' });
  for (let k = 0; k < 20; k++) node(2 * B + 15 + (k % 5) * 20, 3 * B - 35 + Math.floor(k / 5) * -6, { natural: 'tree' });
  node(3 * B + 2, 2 * B + 40, { highway: 'crossing' });
  return els;
}

let cached: El[] | null = null;
/** Clip the synthetic data to one tile exactly like an Overpass bbox query would. */
export function trackTile(x: number, y: number, z: number): TileData {
  cached ??= trackElements();
  const b = tileBounds(x, y, z);
  const nodes = new Map<number, El>();
  for (const e of cached) if (e.type === 'node') nodes.set(e.id, e);
  const inB = (n: El) => n.lat! >= b.s && n.lat! <= b.n && n.lon! >= b.w && n.lon! <= b.e;
  const out: El[] = [];
  const need = new Set<number>();
  for (const e of cached) {
    if (e.type === 'way') {
      const ns = e.nodes!.map((id) => nodes.get(id)!);
      let hit = ns.some(inB);
      for (let i = 1; !hit && i < ns.length; i++) {
        const a = ns[i - 1], c = ns[i];
        if (Math.max(a.lat!, c.lat!) >= b.s && Math.min(a.lat!, c.lat!) <= b.n && Math.max(a.lon!, c.lon!) >= b.w && Math.min(a.lon!, c.lon!) <= b.e) hit = true;
      }
      if (hit) { out.push(e); e.nodes!.forEach((id) => need.add(id)); }
    } else if (e.tags && inB(e)) out.push(e);
  }
  for (const id of need) out.push(nodes.get(id)!);
  return normalize({ elements: out as any }, `${z}/${x}/${y}`, 'dev-test-track');
}

/** Gentle hill so gradient, pitch and ground contact are exercised. */
export function trackHeight(x: number, z: number) {
  const dx = x - 600, dz = z - 150;
  return 6 * Math.exp(-(dx * dx + dz * dz) / (2 * 90 * 90));
}
