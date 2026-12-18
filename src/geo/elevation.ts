// Terrain from the open AWS Terrain Tiles (Terrarium encoding, z14 ~ 9.5 m).
// Free to use with attribution (Mapzen, and sources such as SRTM, USGS, GMTED).
import { mercX, mercY } from './proj';

export const ELEV_Z = 14;
const URL_T = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const R = 6378137, WORLD = 2 * Math.PI * R;

export interface HeightSource { sample(lat: number, lon: number): number | null; ready(lat: number, lon: number): boolean }

export class Terrain implements HeightSource {
  private tiles = new Map<string, Float32Array | 'failed'>();
  private loading = new Map<string, Promise<void>>();
  private failedAt = new Map<string, number>();
  enabled = true;
  constructor(private max = 96, private fetcher: typeof fetch = (...a) => fetch(...a), private decode: (b: Blob) => Promise<Float32Array> = decodeTerrarium) {}

  private key(x: number, y: number) { return `${x}/${y}`; }
  /** Position in the global z14 pixel grid (256 px per tile). */
  private pixel(lat: number, lon: number) {
    const n = 2 ** ELEV_Z * 256;
    return { px: ((mercX(lon) + WORLD / 2) / WORLD) * n, py: ((WORLD / 2 - mercY(lat)) / WORLD) * n };
  }
  ready(lat: number, lon: number) { const { px, py } = this.pixel(lat, lon); return !this.enabled || this.tiles.has(this.key(Math.floor(px / 256), Math.floor(py / 256))); }

  /** Load the terrain tile under a point. Concurrent callers share one download; resolves when it is usable. */
  ensure(lat: number, lon: number): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const { px, py } = this.pixel(lat, lon);
    return this.ensureTile(Math.floor(px / 256), Math.floor(py / 256));
  }
  /** Tiles under a lat/lon box plus a margin, so heights blend across tile borders. */
  ensureBox(s: number, w: number, n: number, e: number, marginM = 60): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const dLat = marginM / 111320, dLon = marginM / (111320 * Math.max(0.05, Math.cos((s * Math.PI) / 180)));
    const a = this.pixel(n + dLat, w - dLon), b = this.pixel(s - dLat, e + dLon);
    const jobs: Promise<void>[] = [];
    for (let x = Math.floor(a.px / 256); x <= Math.floor(b.px / 256); x++) for (let y = Math.floor(a.py / 256); y <= Math.floor(b.py / 256); y++) jobs.push(this.ensureTile(x, y));
    return Promise.all(jobs).then(() => {});
  }
  private ensureTile(x: number, y: number): Promise<void> {
    const k = this.key(x, y);
    const have = this.tiles.get(k);
    if (have instanceof Float32Array) return Promise.resolve();
    if (have === 'failed' && Date.now() - (this.failedAt.get(k) ?? 0) < 30000) return Promise.resolve();
    const running = this.loading.get(k);
    if (running) return running;
    const job = this.download(x, y).then(
      (h) => { this.tiles.set(k, h); this.failedAt.delete(k); if (this.tiles.size > this.max) this.tiles.delete(this.tiles.keys().next().value!); },
      () => { this.tiles.set(k, 'failed'); this.failedAt.set(k, Date.now()); },
    ).finally(() => this.loading.delete(k));
    this.loading.set(k, job);
    return job;
  }
  private async download(x: number, y: number): Promise<Float32Array> {
    const n = 2 ** ELEV_Z;
    const wx = ((x % n) + n) % n;
    if (y < 0 || y >= n) throw new Error('outside terrain coverage');
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 9000);
      try {
        const r = await this.fetcher(`${URL_T}/${ELEV_Z}/${wx}/${y}.png`, { signal: ctl.signal });
        if (!r.ok) throw new Error(String(r.status));
        return await this.decode(await r.blob());
      } catch (e) { last = e; } finally { clearTimeout(timer); }
    }
    throw last;
  }

  private at(gx: number, gy: number): number | null {
    const h = this.tiles.get(this.key(gx >> 8, gy >> 8));
    return h instanceof Float32Array ? h[(gy & 255) * 256 + (gx & 255)] : null;
  }
  /** Bilinear height in metres. Blends across tile borders when the neighbour is loaded. null = not loaded yet. */
  sample(lat: number, lon: number): number | null {
    if (!this.enabled) return 0;
    const { px, py } = this.pixel(lat, lon);
    const own = this.tiles.get(this.key(Math.floor(px / 256), Math.floor(py / 256)));
    if (own === undefined) return null;
    if (own === 'failed') return 0;
    const fx = px - 0.5, fy = py - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), dx = fx - x0, dy = fy - y0;
    // The nearest pixel is always inside the point's own tile; missing neighbours fall back to it.
    const near = this.at(Math.floor(px), Math.floor(py))!;
    const a = this.at(x0, y0) ?? near, b = this.at(x0 + 1, y0) ?? near, c = this.at(x0, y0 + 1) ?? near, d = this.at(x0 + 1, y0 + 1) ?? near;
    return (a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy;
  }
}

async function decodeTerrarium(blob: Blob): Promise<Float32Array> {
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, 256, 256).data;
  const h = new Float32Array(256 * 256);
  for (let i = 0; i < h.length; i++) h[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  return h;
}

export class FlatTerrain implements HeightSource { sample() { return 0; } ready() { return true; } }
