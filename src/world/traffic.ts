// Simple AI traffic that follows the directed street graph in the correct lane
// for the local driving side. Optional; the app works fully with it off.
import * as THREE from 'three';
import type { WorldIndex, GEdge } from './core';

interface Bot { e: GEdge; s: number; v: number; vmax: number; y: number; x: number; z: number; yaw: number; color: THREE.Color }

export class Traffic {
  bots: Bot[] = [];
  mesh: THREE.InstancedMesh;
  density = 0.4;
  private rnd = 1;
  constructor(private index: WorldIndex, private drivesLeft: boolean, geo: THREE.BufferGeometry, mat: THREE.Material, max = 40) {
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.count = 0; this.mesh.castShadow = true; this.mesh.frustumCulled = false;
  }
  private rand() { this.rnd = (this.rnd * 16807) % 2147483647; return this.rnd / 2147483647; }
  update(dt: number, px: number, pz: number) {
    const want = Math.round(this.density * 30);
    this.bots = this.bots.filter((b) => Math.hypot(b.x - px, b.z - pz) < 420);
    let tries = 0;
    while (this.bots.length < want && tries++ < 4) {
      const n = [...this.index.graph.nodes.values()];
      if (!n.length) break;
      const node = n[Math.floor(this.rand() * n.length)];
      const d = Math.hypot(node.x - px, node.z - pz);
      if (d < 80 || d > 380 || !node.out.length) continue;
      const e = node.out[Math.floor(this.rand() * node.out.length)];
      if (!e.road.routable) continue;
      this.bots.push({ e, s: 0, v: 6, vmax: Math.min(16, (e.road.maxspeed || 40) / 3.6), y: node.y, x: node.x, z: node.z, yaw: 0, color: new THREE.Color().setHSL(this.rand(), 0.2 + this.rand() * 0.3, 0.25 + this.rand() * 0.5) });
    }
    for (const b of this.bots) {
      const a = this.index.graph.nodes.get(b.e.from), c = this.index.graph.nodes.get(b.e.to);
      if (!a || !c) { b.s = -1; continue; }
      // Keep distance from the player and from bots ahead on the same edge.
      let gap = Infinity;
      for (const o of this.bots) if (o !== b && o.e === b.e && o.s > b.s) gap = Math.min(gap, o.s - b.s);
      const toPlayer = Math.hypot(px - b.x, pz - b.z);
      const ahead = (px - b.x) * Math.cos(b.yaw) + (pz - b.z) * -Math.sin(b.yaw);
      if (ahead > 0 && toPlayer < 14) gap = Math.min(gap, toPlayer - 4);
      const target = gap < 10 ? 0 : gap < 25 ? b.vmax * 0.5 : b.vmax;
      b.v += Math.max(-6 * dt, Math.min(2.5 * dt, target - b.v));
      b.s += b.v * dt;
      if (b.s >= b.e.len) {
        const next = c.out.filter((e) => e.to !== b.e.from && e.road.routable);
        if (!next.length) { b.s = -1; continue; }
        b.s -= b.e.len; b.e = next[Math.floor(this.rand() * next.length)];
        b.vmax = Math.min(16, (b.e.road.maxspeed || 40) / 3.6);
        continue;
      }
      const t = b.s / b.e.len, dx = (c.x - a.x) / b.e.len, dz = (c.z - a.z) / b.e.len;
      const lane = b.e.road.oneway ? 0 : Math.min(b.e.road.width / 4, 1.7) * (this.drivesLeft ? -1 : 1);
      b.x = a.x + (c.x - a.x) * t + -dz * lane; b.z = a.z + (c.z - a.z) * t + dx * lane;
      b.y = this.index.surface(b.x, b.z, b.y + 0.5).y;
      b.yaw = Math.atan2(-dz, dx);
    }
    this.bots = this.bots.filter((b) => b.s >= 0);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    this.mesh.count = Math.min(this.bots.length, this.mesh.instanceMatrix.count);
    this.bots.slice(0, this.mesh.count).forEach((b, i) => { m.compose(new THREE.Vector3(b.x, b.y, b.z), q.setFromAxisAngle(up, b.yaw), one); this.mesh.setMatrixAt(i, m); this.mesh.setColorAt(i, b.color); });
    this.mesh.instanceMatrix.needsUpdate = true; if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
  /** Bot bodies as wall segments so the player can't drive through traffic. */
  *walls(minx: number, minz: number, maxx: number, maxz: number) {
    for (const b of this.bots) {
      if (b.x < minx - 3 || b.x > maxx + 3 || b.z < minz - 3 || b.z > maxz + 3) continue;
      const c = Math.cos(b.yaw), s = -Math.sin(b.yaw), hl = 2.1, hw = 0.85;
      const pts = [[hl, hw], [hl, -hw], [-hl, -hw], [-hl, hw]].map(([u, v]) => [b.x + c * u - s * v, b.z + s * u + c * v]);
      for (let k = 0; k < 4; k++) yield { ax: pts[k][0], az: pts[k][1], bx: pts[(k + 1) % 4][0], bz: pts[(k + 1) % 4][1], ymin: b.y - 0.5, ymax: b.y + 1.5 };
    }
  }
  clear() { this.bots = []; this.mesh.count = 0; }
}
