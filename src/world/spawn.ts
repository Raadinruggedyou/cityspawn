// Spawn on a valid public road: nearest drivable street, correct lane for the
// local driving side, a full footprint check and clear space ahead.
import type { WorldIndex, Seg } from './core';
import type { VehicleSpec } from '../sim/vehicles';

export interface SpawnPose { x: number; z: number; y: number; yaw: number; seg: Seg; distance: number; canFlip: boolean; street: string; roadId: number }

function footprintClear(index: WorldIndex, x: number, z: number, y: number, yaw: number, spec: VehicleSpec, ahead = 10) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const r = spec.width / 2 + 0.15;
  for (let o = -0.5; o <= spec.length + ahead; o += 0.8) {
    const px = x + c * o, pz = z - s * o;
    for (const w of index.walls.query(px - r, pz - r, px + r, pz + r)) {
      if (w.ymax < y + 0.2 || w.ymin > y + 1.5) continue;
      const ex = w.bx - w.ax, ez = w.bz - w.az, l2 = ex * ex + ez * ez || 1;
      const t = Math.max(0, Math.min(1, ((px - w.ax) * ex + (pz - w.az) * ez) / l2));
      if (Math.hypot(px - w.ax - ex * t, pz - w.az - ez * t) < r) return false;
    }
  }
  return true;
}

export function findSpawn(index: WorldIndex, x: number, z: number, spec: VehicleSpec, drivesLeft: boolean, opts: { flip?: boolean; radius?: number; yawHint?: number } = {}): SpawnPose | null {
  const radius = opts.radius ?? 600;
  const cands: { seg: Seg; t: number; d: number }[] = [];
  const flagged = new Set<number>();
  for (const c of index.cores.values()) for (const f of c.flags) flagged.add(f.roadId);
  for (const s of index.segs.query(x - radius, z - radius, x + radius, z + radius)) {
    if (!s.road.drivable || !s.road.routable || flagged.has(s.road.id)) continue;
    const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
    if (L2 < 9) continue;
    const t = Math.max(0.15, Math.min(0.85, ((x - s.ax) * dx + (z - s.az) * dz) / (L2 || 1)));
    const d = Math.hypot(x - s.ax - dx * t, z - s.az - dz * t);
    if (d <= radius) cands.push({ seg: s, t, d: d - (s.road.highway === 'service' ? -25 : 0) + (s.deck ? 15 : 0) });
  }
  cands.sort((a, b) => a.d - b.d);
  for (const c of cands.slice(0, 40)) {
    const s = c.seg, road = s.road;
    const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
    const hx = (s.bx - s.ax) / len, hz = (s.bz - s.az) / len;
    // Forward along the way unless it's one-way reversed; flip if asked and two-way.
    let dir = road.oneway === -1 ? -1 : 1;
    if (!road.oneway) {
      if (opts.yawHint !== undefined) { const fy = Math.atan2(-hz, hx); dir = Math.cos(fy - opts.yawHint) >= 0 ? 1 : -1; }
      if (opts.flip) dir = -dir;
    }
    const yaw = Math.atan2(-hz * dir, hx * dir);
    // Lane offset: right lane for right-hand traffic, left lane for left-hand traffic.
    const laneW = road.width / Math.max(1, road.lanes);
    const off = road.oneway ? 0 : Math.min(road.width / 4, laneW / 2) * (drivesLeft ? -1 : 1);
    const cx = s.ax + (s.bx - s.ax) * c.t, cz = s.az + (s.bz - s.az) * c.t;
    // right of heading (hx,hz)*dir in x/z with -Z north: right = (-hz, hx)*dir... compute explicitly
    const fx = hx * dir, fz = hz * dir;
    const rx = -fz, rz = fx; // right-hand normal in this frame
    const mx = cx + rx * off, mz = cz + rz * off;
    // Car origin is the rear axle; centre the body on the point.
    const ox = mx - fx * (spec.wheelbase / 2), oz = mz - fz * (spec.wheelbase / 2);
    // Road height under the body centre, and under the rear axle, which is the car's origin: on a steep street they differ by decimetres.
    const yc = s.ay + (s.by - s.ay) * c.t;
    const grade = (dir * (s.by - s.ay)) / len;
    const y = yc - grade * (spec.wheelbase / 2);
    if (!footprintClear(index, ox, oz, y, yaw, spec)) continue;
    // All four wheels must be on this road's surface.
    let ok = true;
    for (const [u, v] of [[0, 0.8], [0, -0.8], [spec.wheelbase, 0.8], [spec.wheelbase, -0.8]]) {
      const px = ox + fx * u + rx * v, pz = oz + fz * u + rz * v;
      const want = yc + grade * (u - spec.wheelbase / 2);
      const sf = index.surface(px, pz, want);
      if (!sf.seg || Math.abs(sf.y - want) > 0.4) { ok = false; break; }
    }
    if (!ok) continue;
    return { x: ox, z: oz, y, yaw, seg: s, distance: c.d, canFlip: !road.oneway, street: road.name || road.ref || '', roadId: road.id };
  }
  return null;
}
