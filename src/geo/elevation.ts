// Terrain from the open AWS Terrain Tiles (Terrarium encoding, z14 ~ 9.5 m).
// Free to use with attribution (Mapzen, and sources such as SRTM, USGS, GMTED).
import { mercX, mercY } from './proj';

export const ELEV_Z = 14;
const URL_T = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const R = 6378137, WORLD = 2 * Math.PI * R;

export interface HeightSource { sample(lat: number, lon: number): number | null; ready(lat: number, lon: number): boolean }

export class Terrain implements HeightSource {
  private tiles = new Map<string, Float32Array | 'pending' | 'failed'>();
  enabled = true;
  constructor(private max = 64) {}

  private key(x: number, y: number) { return `${x}/${y}`; }
  private tileOf(lat: number, lon: number) {
    const n = 2 ** ELEV_Z;
    const px = ((mercX(lon) + WORLD / 2) / WORLD) * n;
    const py = ((WORLD / 2 - mercY(lat)) / WORLD) * n;
    return { x: Math.floor(px), y: Math.floor(py), fx: (px % 1) * 256, fy: (py % 1) * 256 };
  }
  ready(lat: number, lon: number) { const t = this.tileOf(lat, lon); const v = this.tiles.get(this.key(t.x, t.y)); return !this.enabled || v instanceof Float32Array || v === 'failed'; }

  async ensure(lat: number, lon: number) {
    if (!this.enabled) return;
    const t = this.tileOf(lat, lon);
    const k = this.key(t.x, t.y);
    if (this.tiles.has(k)) return;
    this.tiles.set(k, 'pending');
    try {
      const r = await fetch(`${URL_T}/${ELEV_Z}/${t.x}/${t.y}.png`);
      if (!r.ok) throw new Error(String(r.status));
      const bmp = await createImageBitmap(await r.blob());
      const c = new OffscreenCanvas(256, 256);
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, 256, 256).data;
      const h = new Float32Array(256 * 256);
      for (let i = 0; i < h.length; i++) h[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
      this.tiles.set(k, h);
      if (this.tiles.size > this.max) this.tiles.delete(this.tiles.keys().next().value!);
    } catch { this.tiles.set(k, 'failed'); }
  }

  sample(lat: number, lon: number): number | null {
    if (!this.enabled) return 0;
    const t = this.tileOf(lat, lon);
    const h = this.tiles.get(this.key(t.x, t.y));
    if (!(h instanceof Float32Array)) return h === 'failed' ? 0 : null;
    const x = Math.min(254.999, Math.max(0, t.fx - 0.5)), y = Math.min(254.999, Math.max(0, t.fy - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y), dx = x - x0, dy = y - y0;
    const a = h[y0 * 256 + x0], b = h[y0 * 256 + x0 + 1], c = h[(y0 + 1) * 256 + x0], d = h[(y0 + 1) * 256 + x0 + 1];
    return (a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy;
  }
}

export class FlatTerrain implements HeightSource { sample() { return 0; } ready() { return true; } }
