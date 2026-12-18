// Rotating minimap drawn from the same world index used for physics and routing.
import type { WorldIndex } from '../world/core';

export class Minimap {
  ctx: CanvasRenderingContext2D;
  scale = 0.55; // px per metre
  constructor(public canvas: HTMLCanvasElement) { this.ctx = canvas.getContext('2d')!; }
  draw(index: WorldIndex, x: number, z: number, yaw: number, route: [number, number][] | null, dest: [number, number] | null, saved: [number, number][], loadingAhead: boolean) {
    const c = this.canvas, g = this.ctx, dpr = devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    if (c.width !== W * dpr) { c.width = W * dpr; c.height = H * dpr; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.save();
    g.beginPath(); g.arc(W / 2, H / 2, W / 2 - 1, 0, Math.PI * 2); g.clip();
    g.fillStyle = 'rgba(7,17,31,0.82)'; g.fillRect(0, 0, W, H);
    g.translate(W / 2, H / 2 + H * 0.12);
    // Heading up: rotate so the car's yaw points to the top of the map.
    g.rotate(yaw - Math.PI / 2);
    const R = (W / this.scale) * 0.8;
    g.lineCap = 'round';
    const segs = [...index.segs.query(x - R, z - R, x + R, z + R)];
    for (const pass of [0, 1]) {
      for (const s of segs) {
        if (s.road.highway === 'pedestrian') continue;
        const w = Math.max(1.2, s.hw * 2 * this.scale);
        g.strokeStyle = pass === 0 ? 'rgba(0,0,0,0.35)' : s.road.drivable ? (s.road.bridge ? '#c7d3ff' : /^(motorway|trunk|primary)/.test(s.road.highway) ? '#b9a3ff' : '#a9b9d0') : '#5d6b80';
        g.lineWidth = pass === 0 ? w + 2 : w;
        g.beginPath(); g.moveTo((s.ax - x) * this.scale, (s.az - z) * this.scale); g.lineTo((s.bx - x) * this.scale, (s.bz - z) * this.scale); g.stroke();
      }
    }
    if (route && route.length > 1) {
      g.strokeStyle = '#8ad8ff'; g.lineWidth = 4; g.beginPath();
      route.forEach(([rx, rz], i) => (i ? g.lineTo((rx - x) * this.scale, (rz - z) * this.scale) : g.moveTo((rx - x) * this.scale, (rz - z) * this.scale)));
      g.stroke();
    }
    for (const [sx, sz] of saved) { g.fillStyle = '#b9a3ff'; g.beginPath(); g.arc((sx - x) * this.scale, (sz - z) * this.scale, 4, 0, 7); g.fill(); }
    if (dest) {
      const dx = Math.max(-W, Math.min(W, (dest[0] - x) * this.scale)), dz = Math.max(-H, Math.min(H, (dest[1] - z) * this.scale));
      g.fillStyle = '#8496ff'; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(dx, dz, 6, 0, 7); g.fill(); g.stroke();
    }
    g.restore();
    // Car marker
    g.save(); g.translate(W / 2, H / 2 + H * 0.12);
    g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(0, -9); g.lineTo(6, 7); g.lineTo(0, 3); g.lineTo(-6, 7); g.closePath(); g.fill();
    g.restore();
    // North marker on the rim
    const a = yaw - Math.PI / 2 - Math.PI / 2;
    const nx = W / 2 + Math.cos(a) * (W / 2 - 12), ny = H / 2 + Math.sin(a) * (H / 2 - 12);
    g.fillStyle = '#ff667d'; g.font = 'bold 11px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('N', nx, ny);
    if (loadingAhead) { g.fillStyle = 'rgba(138,216,255,0.9)'; g.font = '600 10px Inter, system-ui'; g.fillText('loading streets', W / 2, H - 14); }
    g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 1; g.beginPath(); g.arc(W / 2, H / 2, W / 2 - 1, 0, 7); g.stroke();
  }
}
