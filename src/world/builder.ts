// Turns a ChunkCore + TileData into Three.js meshes. Geometry is built relative
// to the chunk centre so float32 vertices stay precise anywhere on Earth.
import * as THREE from 'three';
import { sampleGround, rasterPolygon, type ChunkCore, type Heights, type Seg } from './core';
import type { TileData, LL } from '../geo/osm';
import type { Frame } from '../geo/proj';
import type { RegionRules, ArchStyle } from '../geo/region';
import { roadTexture, plainTexture, facadeTexture, labelTexture, rng } from './textures';

export interface Quality { level: 0 | 1 | 2 | 3; aniso: number; trees: boolean; props: boolean; shadows: boolean }
export interface BuiltChunk { group: THREE.Group; detail: THREE.Group; dispose(): void; stats: { triangles: number; buildings: number } }

const PALETTES: Record<ArchStyle, string[]> = {
  us: ['#d9d2c5', '#c8b8a2', '#b7c3c9', '#e6e1d6', '#a5765f', '#8e9aa3', '#d4c4a8'],
  uk: ['#9c5b45', '#a86a4f', '#8a4e3c', '#c9b79c', '#e6e0d4', '#7d4a3a'],
  continental: ['#e8e2d4', '#d9cfbd', '#c9c2b5', '#e0d4bd', '#b9b2a7', '#efe9dd'],
  french: ['#e7dcc6', '#ddd0b5', '#efe6d3', '#d4c6aa', '#cfc3ad'],
  mediterranean: ['#e8c99a', '#e3b58a', '#f0dcc0', '#d99f78', '#efe3c9', '#e9d27f', '#c97d5d'],
  japan: ['#e4e4e0', '#cfd1d0', '#b9bcbd', '#ded7c9', '#a9aeb3', '#f1efe9'],
  gulf: ['#e9dcc3', '#dccaa8', '#d0bb94', '#efe5d2', '#bfcad3'],
  persian: ['#d8c4a2', '#cdb491', '#bfa27c', '#e3d5bc', '#b59a7b'],
  latam: ['#f1e3c6', '#e9b79a', '#b8d3c3', '#f2d47a', '#d9a7b0', '#ece7df'],
  oceania: ['#c9b39a', '#b77b5f', '#e5e0d6', '#d4c7b0', '#a9a196'],
  generic: ['#d8d2c6', '#c7c0b4', '#b5b1aa', '#e2ddd2', '#a9a49b'],
};
const ROOF: Record<ArchStyle, string[]> = {
  us: ['#4a4d52', '#5c4a42', '#3f4247'], uk: ['#4a4b50', '#5a3c33'], continental: ['#8c4a35', '#5a5c61', '#a0533a'], french: ['#5b6068', '#6b7078'],
  mediterranean: ['#b5603e', '#c06d47', '#a9573a'], japan: ['#3d4148', '#585d66', '#2f3338'], gulf: ['#d7cdb8'], persian: ['#c4b293'], latam: ['#a65a3c', '#8f8f8f'], oceania: ['#6f7377', '#8a3f2e', '#4f5357'], generic: ['#6a6c70', '#7d5546'],
};
const GROUND: Record<ArchStyle, string> = { gulf: '#cdb994', persian: '#b8a586', mediterranean: '#9c9a74', latam: '#7a8a5a', oceania: '#7f8a5d', us: '#6d7f55', uk: '#5f7650', continental: '#677a55', french: '#6c7c58', japan: '#6e7864', generic: '#6f7b5a' };

/** Land cover painted onto the ground: [order (later wins), colour]. */
const COVER: Record<string, [number, string]> = { farmland: [1, '#b4ad7c'], grass: [2, '#84a068'], wood: [3, '#5d7c4b'], park: [4, '#7fa462'], sand: [5, '#d9cca8'], paved: [6, '#9a9892'], parking: [7, '#7c7c80'], pedestrian: [8, '#aba396'] };

function mat(o: THREE.MeshStandardMaterialParameters, offset = 0) {
  const m = new THREE.MeshStandardMaterial(o);
  if (offset) { m.polygonOffset = true; m.polygonOffsetFactor = -offset; m.polygonOffsetUnits = -offset * 2; }
  return m;
}

class GeoBuf {
  pos: number[] = []; nor: number[] = []; uv: number[] = []; col: number[] = []; idx: number[] = [];
  quad(a: number[], b: number[], c: number[], d: number[], uvs: number[][], color?: THREE.Color) {
    const base = this.pos.length / 3;
    for (const p of [a, b, c, d]) this.pos.push(p[0], p[1], p[2]);
    const n = new THREE.Vector3().subVectors(new THREE.Vector3(...b), new THREE.Vector3(...a)).cross(new THREE.Vector3().subVectors(new THREE.Vector3(...d), new THREE.Vector3(...a))).normalize();
    for (let i = 0; i < 4; i++) { this.nor.push(n.x, n.y, n.z); this.uv.push(uvs[i][0], uvs[i][1]); if (color) this.col.push(color.r, color.g, color.b); }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  tri(pts: number[][], uvs: number[][], up: boolean, color?: THREE.Color) {
    const base = this.pos.length / 3;
    for (let i = 0; i < 3; i++) { this.pos.push(...pts[i]); this.nor.push(0, up ? 1 : -1, 0); this.uv.push(...uvs[i]); if (color) this.col.push(color.r, color.g, color.b); }
    this.idx.push(base, base + 1, base + 2);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
  get empty() { return this.idx.length === 0; }
}

function clipRect(poly: [number, number][], minx: number, minz: number, maxx: number, maxz: number): [number, number][] {
  const edges: [(p: [number, number]) => boolean, (a: [number, number], b: [number, number]) => [number, number]][] = [
    [(p) => p[0] >= minx, (a, b) => [minx, a[1] + ((b[1] - a[1]) * (minx - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= maxx, (a, b) => [maxx, a[1] + ((b[1] - a[1]) * (maxx - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= minz, (a, b) => [a[0] + ((b[0] - a[0]) * (minz - a[1])) / (b[1] - a[1]), minz]],
    [(p) => p[1] <= maxz, (a, b) => [a[0] + ((b[0] - a[0]) * (maxz - a[1])) / (b[1] - a[1]), maxz]],
  ];
  let out = poly;
  for (const [ins, cut] of edges) {
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[(i + inp.length - 1) % inp.length], b = inp[i];
      if (ins(b)) { if (!ins(a)) out.push(cut(a, b)); out.push(b); } else if (ins(a)) out.push(cut(a, b));
    }
    if (!out.length) break;
  }
  return out;
}

export function buildChunk(core: ChunkCore, tile: TileData, frame: Frame, heights: Heights, region: RegionRules, q: Quality, sharedMats: SharedMaterials): BuiltChunk {
  const group = new THREE.Group();
  const detail = new THREE.Group();
  group.add(detail);
  const { cx, cz } = core;
  group.position.set(cx, 0, cz);
  const L = (x: number, z: number): [number, number] => [x - cx, z - cz];
  const disposables: { dispose(): void }[] = [];
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = group, shadow = false) => {
    const mesh = new THREE.Mesh(geo, m); mesh.receiveShadow = true; mesh.castShadow = shadow && q.shadows; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh); disposables.push(geo); return mesh;
  };
  const r = rng(core.tile.x * 73856093 ^ core.tile.y * 19349663);
  const style = region.style;
  let triangles = 0;

  // Ground: the same grid the physics drives on (core.ground), coloured by land cover.
  const G = core.ground, GW = G.n + 1;
  const gy = (x: number, z: number) => sampleGround(G, x, z);
  {
    const nv = GW * GW;
    const pos = new Float32Array((nv + 4 * GW) * 3), col = new Float32Array((nv + 4 * GW) * 3), uv = new Float32Array((nv + 4 * GW) * 2);
    // Dense city blocks sit on paving, open country on the region's own ground colour.
    const base = new THREE.Color((tile.cover ?? 0) > 0.16 ? '#8f8d87' : GROUND[style]);
    for (let i = 0; i < nv; i++) { col[i * 3] = base.r; col[i * 3 + 1] = base.g; col[i * 3 + 2] = base.b; }
    const b = core.bounds, tint = new THREE.Color();
    const covers = tile.areas.filter((a) => COVER[a.kind]).sort((p, q) => COVER[p.kind][0] - COVER[q.kind][0]);
    for (const a of covers) {
      const ring = a.ring.map(([la, lo]) => frame.toLocal(la, lo));
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const [x, z] of ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
      if (x1 < b.minx || x0 > b.maxx || z1 < b.minz || z0 > b.maxz) continue;
      tint.set(COVER[a.kind][1]);
      rasterPolygon(G, [ring, ...a.holes.map((h) => h.map(([la, lo]) => frame.toLocal(la, lo)))], (i) => { col[i * 3] = tint.r; col[i * 3 + 1] = tint.g; col[i * 3 + 2] = tint.b; });
    }
    tint.set('#5f6f6a'); // bed under water
    for (let i = 0; i < nv; i++) if (G.water[i] === G.water[i]) { col[i * 3] = tint.r; col[i * 3 + 1] = tint.g; col[i * 3 + 2] = tint.b; }
    for (let iz = 0; iz < GW; iz++) for (let ix = 0; ix < GW; ix++) {
      const i = iz * GW + ix, x = G.x0 + ix * G.sx, z = G.z0 + iz * G.sz;
      pos[i * 3] = x - cx; pos[i * 3 + 1] = G.h[i]; pos[i * 3 + 2] = z - cz;
      uv[i * 2] = x / 8; uv[i * 2 + 1] = z / 8;
    }
    const top: number[] = [];
    for (let iz = 0; iz < G.n; iz++) for (let ix = 0; ix < G.n; ix++) { const i = iz * GW + ix; top.push(i, i + GW, i + 1, i + 1, i + GW, i + GW + 1); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(top);
    g.computeVertexNormals();
    // A skirt around the tile hides hairline gaps where a neighbour levelled its edge to a road this tile cannot see.
    const nor = g.attributes.normal as THREE.BufferAttribute, idx = top;
    const edge = (k: number, e: number) => (e === 0 ? k : e === 1 ? G.n * GW + k : e === 2 ? k * GW : k * GW + G.n);
    for (let e = 0; e < 4; e++) for (let k = 0; k < GW; k++) {
      const t = edge(k, e), s = nv + e * GW + k;
      pos[s * 3] = pos[t * 3]; pos[s * 3 + 1] = pos[t * 3 + 1] - 4; pos[s * 3 + 2] = pos[t * 3 + 2];
      col[s * 3] = col[t * 3]; col[s * 3 + 1] = col[t * 3 + 1]; col[s * 3 + 2] = col[t * 3 + 2];
      uv[s * 2] = uv[t * 2]; uv[s * 2 + 1] = uv[t * 2 + 1];
      nor.setXYZ(s, nor.getX(t), nor.getY(t), nor.getZ(t));
      if (k === G.n) continue;
      const t1 = edge(k + 1, e), s1 = s + 1;
      if (e === 0 || e === 3) idx.push(t, t1, s, t1, s1, s); else idx.push(t1, t, s, t1, s, s1);
    }
    g.setIndex(idx);
    g.computeBoundingSphere();
    add(g, sharedMats.terrain);
    triangles += idx.length / 3;

    // Water: flat sheets over every grid cell that touches water. The bed and banks give the shoreline its shape.
    const wb = new GeoBuf();
    for (let iz = 0; iz < G.n; iz++) for (let ix = 0; ix < G.n; ix++) {
      const i = iz * GW + ix;
      let lv = Infinity;
      for (const j of [i, i + 1, i + GW, i + GW + 1]) { const w = G.water[j]; if (w === w && w < lv) lv = w; }
      if (lv === Infinity) continue;
      const xa = G.x0 + ix * G.sx - cx, za = G.z0 + iz * G.sz - cz, xb = xa + G.sx, zb = za + G.sz;
      wb.quad([xa, lv, za], [xa, lv, zb], [xb, lv, zb], [xb, lv, za], [[0, 0], [0, 1], [1, 1], [1, 0]]);
    }
    if (!wb.empty) add(wb.geometry(), sharedMats.water);
  }

  // Streams and small rivers as ribbons on the ground.
  {
    const b = new GeoBuf();
    for (const ln of tile.lines) {
      const pts = ln.nodes.map(([la, lo]) => frame.toLocal(la, lo));
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
        const mx = (ax + bx) / 2, mz = (az + bz) / 2;
        if (mx < core.bounds.minx || mx >= core.bounds.maxx || mz < core.bounds.minz || mz >= core.bounds.maxz) continue;
        const len = Math.hypot(bx - ax, bz - az) || 1, nx = -(bz - az) / len * ln.width / 2, nz = (bx - ax) / len * ln.width / 2;
        const ya = gy(ax, az) + 0.06, yb = gy(bx, bz) + 0.06;
        const [a1, a2] = [L(ax + nx, az + nz), L(ax - nx, az - nz)], [b1, b2] = [L(bx + nx, bz + nz), L(bx - nx, bz - nz)];
        b.quad([a1[0], ya, a1[1]], [a2[0], ya, a2[1]], [b2[0], yb, b2[1]], [b1[0], yb, b1[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      }
    }
    if (!b.empty) add(b.geometry(), sharedMats.water);
  }

  // Roads: ribbons per lane-marking key, junction patches, sidewalks, kerbs, bridges.
  const degree = new Map<number, number>();
  for (const s of core.segs) { if (s.road.highway === 'pedestrian') continue; }
  for (const road of tile.roads) for (let i = 0; i < road.nodes.length; i++) { const n = road.nodes[i]; degree.set(n, (degree.get(n) ?? 0) + (i === 0 || i === road.nodes.length - 1 ? 1 : 2)); }
  const junction = new Map<number, { x: number; z: number; y: number; r: number }>();
  const roadBufs = new Map<string, { buf: GeoBuf; mat: THREE.Material }>();
  const side = new GeoBuf(), kerb = new GeoBuf(), deckSide = new GeoBuf(), rails = new GeoBuf(), tunnel = new GeoBuf();
  const pillars: THREE.Matrix4[] = [];
  const byRoad = new Map<number, Seg[]>();
  for (const s of core.segs) { let a = byRoad.get(s.road.id); if (!a) byRoad.set(s.road.id, (a = [])); a.push(s); }
  for (const [, segs] of byRoad) {
    const road = segs[0].road;
    const major = /^(motorway|trunk|primary|secondary)/.test(road.highway);
    const plain = road.highway === 'service' || road.highway === 'track' || road.highway === 'living_street' || road.highway === 'pedestrian' || (road.lanes < 2 && !road.oneway);
    const key = plain ? (road.highway === 'pedestrian' ? 'paving' : road.highway === 'track' ? 'track' : 'plain') : `${road.lanes}:${!!road.oneway}:${major}`;
    let rb = roadBufs.get(key);
    if (!rb) {
      const m = key === 'paving' ? sharedMats.paving : key === 'track' ? sharedMats.track : key === 'plain' ? sharedMats.asphaltPlain : sharedMats.roadFor(road.lanes, !!road.oneway, region.centerLine, major);
      roadBufs.set(key, (rb = { buf: new GeoBuf(), mat: m }));
    }
    let vAcc = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
      if (len < 0.01) continue;
      const dx = (s.bx - s.ax) / len, dz = (s.bz - s.az) / len;
      // Mitre with neighbours so consecutive pieces join without gaps.
      const prev = i > 0 && segs[i - 1].bx === s.ax && segs[i - 1].bz === s.az ? segs[i - 1] : null;
      const next = i < segs.length - 1 && segs[i + 1].ax === s.bx && segs[i + 1].az === s.bz ? segs[i + 1] : null;
      const nrm = (x: number, z: number): [number, number] => [-z, x];
      const n0 = nrm(dx, dz);
      const mit = (o: Seg | null, atStart: boolean): [number, number] => {
        if (!o) return n0;
        const ol = Math.hypot(o.bx - o.ax, o.bz - o.az) || 1;
        const on = nrm((o.bx - o.ax) / ol, (o.bz - o.az) / ol);
        let mx = n0[0] + on[0], mz = n0[1] + on[1];
        const ml = Math.hypot(mx, mz);
        if (ml < 0.3) return n0;
        mx /= ml; mz /= ml;
        const scale = 1 / Math.max(0.5, mx * n0[0] + mz * n0[1]);
        void atStart;
        return [mx * scale, mz * scale];
      };
      const na = mit(prev, true), nb = mit(next, false);
      const hw = s.hw;
      const lift = 0.02 + (s.deck ? 0 : 0);
      const pa1 = L(s.ax + na[0] * hw, s.az + na[1] * hw), pa2 = L(s.ax - na[0] * hw, s.az - na[1] * hw);
      const pb1 = L(s.bx + nb[0] * hw, s.bz + nb[1] * hw), pb2 = L(s.bx - nb[0] * hw, s.bz - nb[1] * hw);
      const v0 = vAcc / 12, v1 = (vAcc + len) / 12;
      vAcc += len;
      // u: 0 = left edge (n side), 1 = right edge
      rb.buf.quad([pa2[0], s.ay + lift, pa2[1]], [pa1[0], s.ay + lift, pa1[1]], [pb1[0], s.by + lift, pb1[1]], [pb2[0], s.by + lift, pb2[1]], [[1, v0], [0, v0], [0, v1], [1, v1]]);
      triangles += 2;
      // Junction bookkeeping at OSM nodes shared by 3+ road ends.
      for (const [nid, x, z, y] of [[s.nodeA, s.ax, s.az, s.ay], [s.nodeB, s.bx, s.bz, s.by]] as const) {
        const n = tile.nodes[nid];
        if (!n || (degree.get(nid) ?? 0) < 3 || s.deck) continue;
        const [nx, nz] = frame.toLocal(n[0], n[1]);
        if (Math.abs(nx - x) > 0.05 || Math.abs(nz - z) > 0.05) continue;
        const j = junction.get(nid);
        if (!j) junction.set(nid, { x, z, y, r: hw }); else j.r = Math.max(j.r, hw);
      }
      if (s.deck && s.road.bridge) {
        const ya = s.ay, yb = s.by;
        for (const [p, q2] of [[pa1, pb1], [pb2, pa2]] as const) {
          deckSide.quad([p[0], ya + 0.02, p[1]], [q2[0], (p === pa1 ? yb : ya) + 0.02, q2[1]], [q2[0], (p === pa1 ? yb : ya) - 1.1, q2[1]], [p[0], ya - 1.1, p[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
        }
        deckSide.quad([pa1[0], ya - 1.1, pa1[1]], [pb1[0], yb - 1.1, pb1[1]], [pb2[0], yb - 1.1, pb2[1]], [pa2[0], ya - 1.1, pa2[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
        for (const sideSign of [1, -1]) {
          const o = hw + 0.35;
          const a = L(s.ax + na[0] * o * sideSign, s.az + na[1] * o * sideSign), b = L(s.bx + nb[0] * o * sideSign, s.bz + nb[1] * o * sideSign);
          rails.quad([a[0], ya, a[1]], [b[0], yb, b[1]], [b[0], yb + 1.0, b[1]], [a[0], ya + 1.0, a[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
          rails.quad([a[0], ya + 1.0, a[1]], [b[0], yb + 1.0, b[1]], [b[0], yb, b[1]], [a[0], ya, a[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
        }
        const gnd = gy((s.ax + s.bx) / 2, (s.az + s.bz) / 2);
        if ((s.ay + s.by) / 2 - gnd > 3 && r() < len / 22) {
          const [mx, mz] = L((s.ax + s.bx) / 2, (s.az + s.bz) / 2);
          const h = (s.ay + s.by) / 2 - 1.1 - gnd + 1;
          pillars.push(new THREE.Matrix4().compose(new THREE.Vector3(mx, gnd - 1 + h / 2, mz), new THREE.Quaternion(), new THREE.Vector3(1.4, h, 1.4)));
        }
      } else if (s.deck && s.road.tunnel) {
        const ya = s.ay, yb = s.by, H = 5.2;
        for (const sideSign of [1, -1]) {
          const o = hw + 0.5;
          const a = L(s.ax + na[0] * o * sideSign, s.az + na[1] * o * sideSign), b = L(s.bx + nb[0] * o * sideSign, s.bz + nb[1] * o * sideSign);
          tunnel.quad([a[0], ya, a[1]], [b[0], yb, b[1]], [b[0], yb + H, b[1]], [a[0], ya + H, a[1]], [[0, 0], [len / 4, 0], [len / 4, 1], [0, 1]]);
          tunnel.quad([a[0], ya + H, a[1]], [b[0], yb + H, b[1]], [b[0], yb, b[1]], [a[0], ya, a[1]], [[0, 0], [len / 4, 0], [len / 4, 1], [0, 1]]);
        }
        const o = hw + 0.5;
        const a1 = L(s.ax + na[0] * o, s.az + na[1] * o), a2 = L(s.ax - na[0] * o, s.az - na[1] * o), b1 = L(s.bx + nb[0] * o, s.bz + nb[1] * o), b2 = L(s.bx - nb[0] * o, s.bz - nb[1] * o);
        tunnel.quad([a1[0], ya + H, a1[1]], [a2[0], ya + H, a2[1]], [b2[0], yb + H, b2[1]], [b1[0], yb + H, b1[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      } else if (s.road.sidewalk && s.road.highway !== 'pedestrian') {
        // Sidewalks and kerbs, trimmed near junctions so they never cross a carriageway.
        const nearJ = [s.nodeA, s.nodeB].some((nid) => {
          if ((degree.get(nid) ?? 0) < 3) return false;
          const n = tile.nodes[nid]; if (!n) return false;
          const [jx, jz] = frame.toLocal(n[0], n[1]);
          return Math.min(Math.hypot(jx - s.ax, jz - s.az), Math.hypot(jx - s.bx, jz - s.bz)) < hw + 6;
        });
        if (!nearJ) for (const sg of [1, -1]) {
          const i0 = hw, i1 = hw + 2.2;
          const ai = L(s.ax + na[0] * i0 * sg, s.az + na[1] * i0 * sg), ao = L(s.ax + na[0] * i1 * sg, s.az + na[1] * i1 * sg);
          const bi = L(s.bx + nb[0] * i0 * sg, s.bz + nb[1] * i0 * sg), bo = L(s.bx + nb[0] * i1 * sg, s.bz + nb[1] * i1 * sg);
          const ya = s.ay + 0.14, yb = s.by + 0.14;
          if (sg > 0) side.quad([ai[0], ya, ai[1]], [ao[0], ya, ao[1]], [bo[0], yb, bo[1]], [bi[0], yb, bi[1]], [[0, 0], [0.6, 0], [0.6, len / 3], [0, len / 3]]);
          else side.quad([ao[0], ya, ao[1]], [ai[0], ya, ai[1]], [bi[0], yb, bi[1]], [bo[0], yb, bo[1]], [[0, 0], [0.6, 0], [0.6, len / 3], [0, len / 3]]);
          kerb.quad(sg > 0 ? [ai[0], ya, ai[1]] : [bi[0], yb, bi[1]], sg > 0 ? [bi[0], yb, bi[1]] : [ai[0], ya, ai[1]], sg > 0 ? [bi[0], s.by, bi[1]] : [ai[0], s.ay, ai[1]], sg > 0 ? [ai[0], s.ay, ai[1]] : [bi[0], s.by, bi[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
        }
      }
    }
  }
  for (const { buf, mat: m } of roadBufs.values()) if (!buf.empty) add(buf.geometry(), m);
  // Junction patches: plain asphalt discs drawn over the ribbons.
  {
    const b = new GeoBuf();
    for (const j of junction.values()) {
      const [jx, jz] = L(j.x, j.z), R = j.r * 1.08, n = 14;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
        b.tri([[jx, j.y + 0.035, jz], [jx + Math.cos(a1) * R, j.y + 0.035, jz + Math.sin(a1) * R], [jx + Math.cos(a0) * R, j.y + 0.035, jz + Math.sin(a0) * R]], [[0, 0], [1, 0], [0, 1]], true);
      }
    }
    if (!b.empty) add(b.geometry(), sharedMats.junction);
  }
  if (!side.empty) add(side.geometry(), sharedMats.sidewalk);
  if (!kerb.empty) add(kerb.geometry(), sharedMats.kerb);
  if (!deckSide.empty) add(deckSide.geometry(), sharedMats.concrete, group, true);
  if (!rails.empty) add(rails.geometry(), sharedMats.rail);
  if (!tunnel.empty) add(tunnel.geometry(), sharedMats.tunnel);
  if (pillars.length) { const im = new THREE.InstancedMesh(sharedMats.boxGeo, sharedMats.concrete, pillars.length); pillars.forEach((m, i) => im.setMatrixAt(i, m)); im.castShadow = q.shadows; group.add(im); }

  // Buildings: walls and roofs merged per chunk; regional palette and roof forms.
  const walls = new GeoBuf(), roofs = new GeoBuf(), glass = new GeoBuf(), landmarks = new GeoBuf();
  const pal = PALETTES[style], roofPal = ROOF[style];
  for (const { b, pts, base } of core.buildings) {
    const rr = rng(b.id);
    const ring = pts.slice(0, -1);
    if (ring.length < 3) continue;
    // Ensure counter-clockwise (in x/z with z down) for outward normals.
    let area = 0;
    for (let i = 0; i < ring.length; i++) { const [x1, z1] = ring[i], [x2, z2] = ring[(i + 1) % ring.length]; area += x1 * z2 - x2 * z1; }
    if (area > 0) ring.reverse();
    const footprint = Math.abs(area) / 2;
    const top = base + b.height, bottom = base + Math.max(0, b.minHeight);
    const tall = b.height > 55;
    const target = b.landmark ? landmarks : tall && (style === 'gulf' || style === 'us' || style === 'japan' || style === 'generic' || style === 'latam' || style === 'oceania') && rr() > 0.25 ? glass : walls;
    const mapped = b.colour && /^#[0-9a-f]{6}$/i.test(b.colour) ? b.colour : null;
    const col = new THREE.Color(mapped ?? (b.landmark ? '#e8e1d3' : pal[Math.floor(rr() * pal.length)])).multiplyScalar(0.92 + rr() * 0.12);
    const variant = Math.floor(rr() * 4);
    let per = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x1, z1] = ring[i], [x2, z2] = ring[(i + 1) % ring.length];
      const len = Math.hypot(x2 - x1, z2 - z1);
      const [a0, a1] = L(x1, z1), [b0, b1] = L(x2, z2);
      const u0 = per / 4, u1 = (per + len) / 4;
      per += len;
      const floors = Math.max(1, (top - bottom) / 3.2);
      const vb = variant * 2, vt = vb + floors;
      target.quad([a0, bottom, a1], [b0, bottom, b1], [b0, top, b1], [a0, top, a1], [[u0, vb / 8], [u1, vb / 8], [u1, vt / 8], [u0, vt / 8]], col);
      triangles += 2;
    }
    // Roof: pitched forms for small houses where regional style uses them, flat otherwise.
    const pitched = footprint < 260 && b.height < 14 && /^(us|uk|continental|mediterranean|oceania|japan|french|generic)$/.test(style) && b.roof !== 'flat' && !tall;
    const rc = new THREE.Color(roofPal[Math.floor(rr() * roofPal.length)]);
    if (pitched) {
      // Oriented box ridge over the footprint's longest edge direction.
      let best = 0, ang = 0;
      for (let i = 0; i < ring.length; i++) { const [x1, z1] = ring[i], [x2, z2] = ring[(i + 1) % ring.length]; const l = Math.hypot(x2 - x1, z2 - z1); if (l > best) { best = l; ang = Math.atan2(z2 - z1, x2 - x1); } }
      const ca = Math.cos(ang), sa = Math.sin(ang);
      let minu = Infinity, maxu = -Infinity, minv = Infinity, maxv = -Infinity;
      for (const [x, z] of ring) { const u = x * ca + z * sa, v = -x * sa + z * ca; minu = Math.min(minu, u); maxu = Math.max(maxu, u); minv = Math.min(minv, v); maxv = Math.max(maxv, v); }
      const P = (u: number, v: number, y: number) => { const x = u * ca - v * sa, z = u * sa + v * ca; const [lx, lz] = L(x, z); return [lx, y, lz]; };
      const midv = (minv + maxv) / 2, rise = Math.min(4.5, (maxv - minv) * (style === 'japan' ? 0.25 : 0.42));
      const hip = style === 'mediterranean' || style === 'oceania' || style === 'french';
      const inset = hip ? Math.min((maxu - minu) * 0.3, (maxv - minv) / 2) : 0;
      const e0 = P(minu, minv, top), e1 = P(maxu, minv, top), e2 = P(maxu, maxv, top), e3 = P(minu, maxv, top);
      const r0 = P(minu + inset, midv, top + rise), r1 = P(maxu - inset, midv, top + rise);
      roofs.quad(e0, r0, r1, e1, [[0, 0], [0, 1], [1, 1], [1, 0]], rc);
      roofs.quad(e2, r1, r0, e3, [[0, 0], [0, 1], [1, 1], [1, 0]], rc);
      if (hip) { roofs.tri([e1, r1, e2], [[0, 0], [0.5, 1], [1, 0]], true, rc); roofs.tri([e3, r0, e0], [[0, 0], [0.5, 1], [1, 0]], true, rc); }
      else { walls.tri([e1, r1, e2], [[0, 0], [0.5, 0.1], [1, 0]], true, col); walls.tri([e3, r0, e0], [[0, 0], [0.5, 0.1], [1, 0]], true, col); }
      // Flat cap underneath so irregular footprints stay closed.
    }
    try {
      const tris = THREE.ShapeUtils.triangulateShape(ring.map(([x, z]) => new THREE.Vector2(x, z)), []);
      const capCol = pitched ? col : rc.clone().lerp(col, style === 'gulf' || style === 'persian' ? 0.7 : 0.2);
      for (const t of tris) {
        const v = t.map((i) => { const [lx, lz] = L(ring[i][0], ring[i][1]); return [lx, top, lz]; });
        roofs.tri([v[0], v[2], v[1]], [[0, 0], [1, 0], [0, 1]], true, capCol);
      }
    } catch {}
  }
  const f = facadeTexture(style);
  if (!walls.empty) add(walls.geometry(), sharedMats.facade(style, f), group, true);
  if (!glass.empty) add(glass.geometry(), sharedMats.glass(f), group, true);
  if (!landmarks.empty) add(landmarks.geometry(), sharedMats.landmark(f), group, true);
  if (!roofs.empty) add(roofs.geometry(), sharedMats.roof, group, true);

  // Detail: trees, lamps, signals, signs, crossings, parked cars (LOD group).
  const treeM: THREE.Matrix4[] = [], lampM: THREE.Matrix4[] = [], poleM: THREE.Matrix4[] = [], signalM: THREE.Matrix4[] = [], stopM: THREE.Matrix4[] = [], parkM: { m: THREE.Matrix4; c: THREE.Color }[] = [];
  const zebra = new GeoBuf();
  const inside = (x: number, z: number) => x >= core.bounds.minx && x < core.bounds.maxx && z >= core.bounds.minz && z < core.bounds.maxz;
  const nearestSeg = (x: number, z: number) => {
    let best: Seg | null = null, bd = 12;
    for (const s of core.segs) { if (!s.road.drivable) continue; const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1; const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2)); const d = Math.hypot(x - s.ax - dx * t, z - s.az - dz * t); if (d < bd) { bd = d; best = s; } }
    return best;
  };
  for (const p of tile.points) {
    const [x, z] = frame.toLocal(p.lat, p.lon);
    if (!inside(x, z)) continue;
    const y = gy(x, z), [lx, lz] = L(x, z);
    if (p.kind === 'tree') treeM.push(new THREE.Matrix4().compose(new THREE.Vector3(lx, y, lz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6), new THREE.Vector3(1, 0.8 + r() * 0.5, 1)));
    else if (p.kind === 'lamp') lampM.push(new THREE.Matrix4().makeTranslation(lx, y, lz));
    else if (p.kind === 'signal' || p.kind === 'stop' || p.kind === 'give_way' || p.kind === 'crossing') {
      const s = nearestSeg(x, z);
      if (!s) continue;
      const len = Math.hypot(s.bx - s.ax, s.bz - s.az) || 1, dx = (s.bx - s.ax) / len, dz = (s.bz - s.az) / len;
      const sideSign = region.drivesLeft ? -1 : 1;
      const off = s.hw + 1.2;
      const px = x + -dz * off * sideSign * -1, pz = z + dx * off * sideSign * -1;
      const [qx, qz] = L(px, pz);
      const yaw = Math.atan2(-dz, dx);
      if (p.kind === 'signal') { signalM.push(new THREE.Matrix4().compose(new THREE.Vector3(qx, y, qz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1))); }
      else if (p.kind === 'stop' || p.kind === 'give_way') stopM.push(new THREE.Matrix4().compose(new THREE.Vector3(qx, y, qz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + Math.PI / 2), new THREE.Vector3(1, 1, 1)));
      else {
        // Zebra stripes across the carriageway.
        const sy = s.ay + (s.by - s.ay) * 0.5 + 0.045, stripes = Math.floor((s.hw * 2) / 1.0);
        for (let k = 0; k < stripes; k++) {
          const o = -s.hw + 0.25 + k * 1.0;
          const c0x = x - dz * o, c0z = z + dx * o;
          const a = L(c0x - dx * 1.5, c0z - dz * 1.5), b = L(c0x + dx * 1.5, c0z + dz * 1.5), c = L(c0x + dx * 1.5 - dz * 0.5, c0z + dz * 1.5 + dx * 0.5), d = L(c0x - dx * 1.5 - dz * 0.5, c0z - dz * 1.5 + dx * 0.5);
          zebra.quad([a[0], sy, a[1]], [d[0], sy, d[1]], [c[0], sy, c[1]], [b[0], sy, b[1]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
        }
      }
    }
  }
  // Procedural trees in parks and woods, and street lamps along main roads, seeded by IDs so they are stable between visits.
  for (const a of tile.areas) {
    if (a.kind !== 'park' && a.kind !== 'wood') continue;
    const pts = a.ring.map(([la, lo]) => frame.toLocal(la, lo));
    let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
    for (const [x, z] of pts) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); minz = Math.min(minz, z); maxz = Math.max(maxz, z); }
    const ar = rng(a.id);
    const n = Math.min(a.kind === 'wood' ? 220 : 90, ((maxx - minx) * (maxz - minz)) / (a.kind === 'wood' ? 90 : 260));
    for (let i = 0; i < n; i++) {
      const x = minx + ar() * (maxx - minx), z = minz + ar() * (maxz - minz);
      if (!inside(x, z) || !pip(x, z, pts)) continue;
      const [lx, lz] = L(x, z);
      const wv = G.water[Math.min(G.n, Math.max(0, Math.round((z - G.z0) / G.sz))) * GW + Math.min(G.n, Math.max(0, Math.round((x - G.x0) / G.sx)))];
      if (wv === wv) continue; // no trees in the water
      treeM.push(new THREE.Matrix4().compose(new THREE.Vector3(lx, gy(x, z), lz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ar() * 6), new THREE.Vector3(1, 0.7 + ar() * 0.7, 1)));
    }
  }
  const hasLamps = tile.points.some((p) => p.kind === 'lamp');
  for (const [, segs] of byRoad) {
    const road = segs[0].road;
    if (!road.drivable || segs[0].deck) continue;
    const lamps = !hasLamps && /^(primary|secondary|tertiary|trunk)$/.test(road.highway);
    let acc = 0;
    for (const s of segs) {
      const len = Math.hypot(s.bx - s.ax, s.bz - s.az); if (len < 0.1) continue;
      const dx = (s.bx - s.ax) / len, dz = (s.bz - s.az) / len;
      for (let t = (35 - (acc % 35)) % 35; t < len; t += 35) {
        if (lamps) { const sg = Math.floor((acc + t) / 35) % 2 ? 1 : -1; const x = s.ax + dx * t + -dz * (s.hw + 1.6) * sg, z = s.az + dz * t + dx * (s.hw + 1.6) * sg; const [lx, lz] = L(x, z); lampM.push(new THREE.Matrix4().makeTranslation(lx, gy(x, z), lz)); }
        if (style === 'japan' && r() < 0.6) { const x = s.ax + dx * t + dz * (s.hw + 0.8), z = s.az + dz * t - dx * (s.hw + 0.8); const [lx, lz] = L(x, z); poleM.push(new THREE.Matrix4().makeTranslation(lx, gy(x, z), lz)); }
      }
      acc += len;
    }
  }
  for (const p of core.parked) {
    const [lx, lz] = L(p.x, p.z);
    const pr = rng(p.seed);
    parkM.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(lx, p.y, lz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw), new THREE.Vector3(1, 1, 1)), c: new THREE.Color().setHSL(pr(), pr() * 0.35, 0.2 + pr() * 0.55) });
  }
  const inst = (geo: THREE.BufferGeometry, m: THREE.Material, list: THREE.Matrix4[], shadow = false) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(geo, m, list.length);
    list.forEach((x, i) => im.setMatrixAt(i, x));
    im.castShadow = shadow && q.shadows; im.receiveShadow = false;
    detail.add(im);
  };
  if (q.trees) { inst(sharedMats.trunkGeo, sharedMats.trunk, treeM); inst(sharedMats.crownGeo, sharedMats.crown(style), treeM, true); }
  if (q.props) {
    inst(sharedMats.lampGeo, sharedMats.metal, lampM); inst(sharedMats.lampHeadGeo, sharedMats.lampHead, lampM);
    inst(sharedMats.poleGeo, sharedMats.wood2, poleM);
    inst(sharedMats.signalGeo, sharedMats.metal, signalM); inst(sharedMats.signalHeadGeo, sharedMats.signalHead, signalM);
    inst(sharedMats.signPostGeo, sharedMats.metal, stopM); inst(sharedMats.stopGeo, sharedMats.stopSign(region.country), stopM);
    if (parkM.length) {
      const im = new THREE.InstancedMesh(sharedMats.parkedGeo, sharedMats.parked, parkM.length);
      parkM.forEach((p, i) => { im.setMatrixAt(i, p.m); im.setColorAt(i, p.c); });
      im.castShadow = q.shadows; detail.add(im);
    }
  }
  if (!zebra.empty) add(zebra.geometry(), sharedMats.paint);

  return {
    group, detail, stats: { triangles, buildings: core.buildings.length },
    dispose() { for (const d of disposables) d.dispose(); group.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose(); }); group.removeFromParent(); },
  };
}

function pip(x: number, z: number, poly: [number, number][]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/** Materials and instanced geometries shared by every chunk (never disposed per chunk). */
export class SharedMaterials {
  private roadMats = new Map<string, THREE.Material>();
  private facades = new Map<string, THREE.MeshStandardMaterial>();
  wet = 0;
  ground: THREE.MeshStandardMaterial; terrain: THREE.MeshStandardMaterial; grass: THREE.MeshStandardMaterial; wood: THREE.MeshStandardMaterial; water: THREE.MeshStandardMaterial; sand: THREE.MeshStandardMaterial; farm: THREE.MeshStandardMaterial;
  asphaltPlain: THREE.MeshStandardMaterial; junction: THREE.MeshStandardMaterial; paving: THREE.MeshStandardMaterial; track: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial; kerb: THREE.MeshStandardMaterial; concrete: THREE.MeshStandardMaterial; rail: THREE.MeshStandardMaterial; tunnel: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial; paint: THREE.MeshStandardMaterial; trunk: THREE.MeshStandardMaterial; metal: THREE.MeshStandardMaterial; lampHead: THREE.MeshStandardMaterial; signalHead: THREE.MeshStandardMaterial; wood2: THREE.MeshStandardMaterial; parked: THREE.MeshStandardMaterial;
  boxGeo = new THREE.BoxGeometry(1, 1, 1);
  trunkGeo = new THREE.CylinderGeometry(0.14, 0.2, 3, 5).translate(0, 1.5, 0);
  crownGeo = new THREE.IcosahedronGeometry(2.1, 0).translate(0, 4.2, 0);
  lampGeo = new THREE.CylinderGeometry(0.07, 0.1, 7, 5).translate(0, 3.5, 0);
  lampHeadGeo = new THREE.BoxGeometry(0.5, 0.18, 0.9).translate(0, 7, 0.3);
  poleGeo = new THREE.CylinderGeometry(0.13, 0.16, 9, 5).translate(0, 4.5, 0);
  signalGeo = new THREE.CylinderGeometry(0.08, 0.08, 3.6, 5).translate(0, 1.8, 0);
  signalHeadGeo = new THREE.BoxGeometry(0.35, 1.0, 0.3).translate(0, 3.6, 0);
  signPostGeo = new THREE.CylinderGeometry(0.04, 0.04, 2.2, 4).translate(0, 1.1, 0);
  stopGeo = new THREE.CircleGeometry(0.38, 8).rotateZ(Math.PI / 8).translate(0, 2.2, 0.05);
  parkedGeo: THREE.BufferGeometry;
  private crowns = new Map<string, THREE.MeshStandardMaterial>();
  private stops = new Map<string, THREE.MeshStandardMaterial>();
  constructor(private aniso: number) {
    const t = (k: Parameters<typeof plainTexture>[0], rep = 1) => { const x = plainTexture(k, aniso); x.repeat.set(rep, rep); return x; };
    this.ground = mat({ color: '#ffffff', map: t('grass'), roughness: 1 });
    this.terrain = mat({ vertexColors: true, map: t('ground'), roughness: 1 });
    this.grass = mat({ color: '#9fb58c', map: t('grass'), roughness: 1 }, 1);
    this.wood = mat({ color: '#6f8f5c', map: t('grass'), roughness: 1 }, 1);
    this.farm = mat({ color: '#b9b07a', map: t('grass'), roughness: 1 }, 1);
    this.water = mat({ color: '#3d6f93', roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.92 }, 2);
    this.sand = mat({ color: '#ffffff', map: t('sand'), roughness: 1 }, 1);
    this.asphaltPlain = mat({ color: '#ffffff', map: t('asphalt'), roughness: 0.85 }, 2);
    this.junction = mat({ color: '#ffffff', map: t('asphalt'), roughness: 0.85 }, 4);
    this.paving = mat({ color: '#ffffff', map: t('cobble'), roughness: 0.9 }, 2);
    this.track = mat({ color: '#a08f74', map: t('sand'), roughness: 1 }, 2);
    this.sidewalk = mat({ color: '#ffffff', map: t('concrete'), roughness: 0.9 }, 3);
    this.kerb = mat({ color: '#b9b8b2', roughness: 0.8 }, 3);
    this.concrete = mat({ color: '#a3a39e', roughness: 0.85 });
    this.rail = mat({ color: '#9aa1a8', roughness: 0.5, metalness: 0.4, side: THREE.DoubleSide });
    this.tunnel = mat({ color: '#6c6a66', roughness: 0.9, emissive: '#2a2416', emissiveIntensity: 0.6, side: THREE.DoubleSide });
    this.roof = mat({ vertexColors: true, roughness: 0.85 });
    this.paint = mat({ color: '#eeeeee', roughness: 0.7 }, 5);
    this.trunk = mat({ color: '#5b4636', roughness: 1 });
    this.metal = mat({ color: '#4b5056', roughness: 0.5, metalness: 0.6 });
    this.lampHead = mat({ color: '#e8e2cf', emissive: '#ffcf87', emissiveIntensity: 0 });
    this.signalHead = mat({ color: '#1b1e22', emissive: '#ff5a3c', emissiveIntensity: 0.6 });
    this.wood2 = mat({ color: '#5d5146', roughness: 1 });
    this.parked = mat({ color: '#ffffff', roughness: 0.35, metalness: 0.5 });
    const body = new THREE.BoxGeometry(4.3, 0.75, 1.75).translate(0, 0.62, 0);
    const cab = new THREE.BoxGeometry(2.2, 0.55, 1.6).translate(-0.2, 1.25, 0);
    this.parkedGeo = mergeGeos([body, cab]);
  }
  roadFor(lanes: number, oneway: boolean, center: 'yellow' | 'white', major: boolean) {
    const k = `${lanes}:${oneway}:${center}:${major}`;
    let m = this.roadMats.get(k);
    if (!m) { m = mat({ map: roadTexture(lanes, oneway, center, major, this.aniso), roughness: 0.85 - this.wet * 0.6, metalness: 0.0 }, 2); this.roadMats.set(k, m); }
    return m;
  }
  facade(style: string, f: { map: THREE.Texture; emissive: THREE.Texture }) {
    let m = this.facades.get(style);
    if (!m) { m = mat({ vertexColors: true, map: f.map, emissiveMap: f.emissive, emissive: '#ffffff', emissiveIntensity: 0, roughness: 0.82 }); this.facades.set(style, m); }
    return m;
  }
  glass(f: { map: THREE.Texture; emissive: THREE.Texture }) {
    let m = this.facades.get('glass');
    if (!m) { m = mat({ vertexColors: true, color: '#9fb4c8', map: f.map, emissiveMap: f.emissive, emissive: '#ffffff', emissiveIntensity: 0, roughness: 0.15, metalness: 0.75 }); this.facades.set('glass', m); }
    return m;
  }
  landmark(f: { map: THREE.Texture; emissive: THREE.Texture }) {
    let m = this.facades.get('landmark');
    if (!m) { m = mat({ vertexColors: true, color: '#fff6e6', map: f.map, emissiveMap: f.emissive, emissive: '#ffe2b0', emissiveIntensity: 0, roughness: 0.6 }); this.facades.set('landmark', m); }
    return m;
  }
  crown(style: string) {
    const c = style === 'gulf' || style === 'persian' ? '#7d8f4e' : style === 'mediterranean' ? '#5f7a45' : style === 'japan' ? '#4f7a4a' : '#4d7340';
    let m = this.crowns.get(c);
    if (!m) { m = mat({ color: c, roughness: 0.95, flatShading: true }); this.crowns.set(c, m); }
    return m;
  }
  stopSign(country: string) {
    const text = country === 'JP' ? '止まれ' : country === 'IR' ? 'ایست' : country === 'AE' || country === 'SA' || country === 'QA' ? 'قف' : 'STOP';
    let m = this.stops.get(text);
    if (!m) { m = mat({ map: labelTexture(text, '#c8202b', '#ffffff', 'octagon'), side: THREE.DoubleSide }); this.stops.set(text, m); }
    return m;
  }
  /** Night windows, lamp glow and wet roads. */
  setAtmosphere(night: number, wet: number) {
    this.wet = wet;
    for (const m of this.facades.values()) m.emissiveIntensity = night * 0.9;
    this.lampHead.emissiveIntensity = night * 2.2;
    for (const m of this.roadMats.values()) { (m as THREE.MeshStandardMaterial).roughness = 0.85 - wet * 0.55; (m as THREE.MeshStandardMaterial).metalness = wet * 0.15; }
    for (const m of [this.asphaltPlain, this.junction]) { m.roughness = 0.85 - wet * 0.55; m.metalness = wet * 0.15; }
  }
}

export function mergeGeos(geos: THREE.BufferGeometry[]) {
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  let off = 0;
  for (const g of geos) {
    const gi = g.index ? g : g;
    const p = gi.attributes.position.array, n = gi.attributes.normal.array;
    for (let i = 0; i < p.length; i++) { pos.push(p[i]); nor.push(n[i]); }
    if (gi.index) for (const i of gi.index.array as any) idx.push(i + off); else for (let i = 0; i < p.length / 3; i++) idx.push(i + off);
    off += p.length / 3;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}
