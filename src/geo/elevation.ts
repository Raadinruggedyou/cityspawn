// Terrain from the open AWS Terrain Tiles (Terrarium encoding).
// Free to use with attribution (Mapzen, and sources such as SRTM, USGS, GMTED).
//
// The data mixes bare-earth surveys with radar surfaces that include roofs and
// tree tops, which at street scale turn a flat city into a field of bumps
// (measured on real roads: half of central Tokyo steeper than 5 %). Heights
// are therefore read at zoom 11 (about 76 m per pixel at the equator) through
// a cubic B-spline: block-sized noise goes, real hills stay.
import { mercX, mercY } from './proj';

export const ELEV_Z = 11;
const URL_T = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const R = 6378137, WORLD = 2 * Math.PI * R;
const DONE = Promise.resolve();

export interface HeightSource { sample(lat: number, lon: number): number | null; ready(lat: number, lon: number): boolean }

/**
 * Places where dry land lies well below sea level (s, w, n, e). Everywhere else a
 * negative height is sea floor or a data fault; kept, it would drag the smoothed
 * shore metres under the water line.
 */
const BELOW_SEA: [number, number, number, number][] = [
  [30.6, 35.2, 33.2, 35.8], // Dead Sea, Jordan valley, Sea of Galilee
  [36.0, 45.5, 48.5, 56.0], // Caspian shore
  [32.5, -116.3, 33.9, -114.9], // Salton Sea, Imperial Valley
  [35.5, -117.4, 37.0, -116.3], // Death Valley
  [41.8, 88.0, 43.5, 91.0], // Turpan
  [28.3, 25.5, 30.7, 30.0], // Qattara
  [10.8, 39.8, 15.0, 43.0], // Danakil, Lake Assal
];
export function landBelowSea(lat: number, lon: number) { return BELOW_SEA.some(([s, w, n, e]) => lat >= s && lat <= n && lon >= w && lon <= e); }

export class Terrain implements HeightSource {
  private tiles = new Map<number, Float32Array | 'failed'>();
  private loading = new Map<number, Promise<void>>();
  private failedAt = new Map<number, number>();
  enabled = true;
  constructor(private max = 24, private fetcher: typeof fetch = (...a) => fetch(...a), private decode: (b: Blob) => Promise<Float32Array> = decodeTerrarium, readonly zoom = ELEV_Z) {}

  private key(x: number, y: number) { return x * 65536 + y; }
  /** Position in the global pixel grid of this zoom (256 px per tile). */
  private pixel(lat: number, lon: number) {
    const n = 2 ** this.zoom * 256;
    return { px: ((mercX(lon) + WORLD / 2) / WORLD) * n, py: ((WORLD / 2 - mercY(lat)) / WORLD) * n };
  }
  ready(lat: number, lon: number) { const { px, py } = this.pixel(lat, lon); return !this.enabled || this.tiles.has(this.key(Math.floor(px / 256), Math.floor(py / 256))); }

  /** Load the terrain around a point (the smoothing reaches two pixels each way). Concurrent callers share downloads. */
  ensure(lat: number, lon: number): Promise<void> {
    if (!this.enabled) return DONE;
    const { px, py } = this.pixel(lat, lon);
    return this.ensurePixels(px - 2.5, py - 2.5, px + 2.5, py + 2.5);
  }
  /** Tiles under a lat/lon box plus a margin in metres. */
  ensureBox(s: number, w: number, n: number, e: number, marginM = 60): Promise<void> {
    if (!this.enabled) return DONE;
    const a = this.pixel(n, w), b = this.pixel(s, e);
    const m = marginM / ((WORLD * Math.max(0.05, Math.cos((s * Math.PI) / 180))) / (2 ** this.zoom * 256)) + 2.5;
    return this.ensurePixels(a.px - m, a.py - m, b.px + m, b.py + m);
  }
  private ensurePixels(x0: number, y0: number, x1: number, y1: number): Promise<void> {
    let jobs: Promise<void>[] | null = null;
    for (let x = Math.floor(x0 / 256); x <= Math.floor(x1 / 256); x++) for (let y = Math.floor(y0 / 256); y <= Math.floor(y1 / 256); y++) {
      const j = this.ensureTile(x, y);
      if (j !== DONE) (jobs ??= []).push(j);
    }
    return jobs ? Promise.all(jobs).then(() => {}) : DONE;
  }
  private ensureTile(x: number, y: number): Promise<void> {
    const k = this.key(x, y);
    const have = this.tiles.get(k);
    if (have instanceof Float32Array) return DONE;
    if (have === 'failed' && Date.now() - (this.failedAt.get(k) ?? 0) < 30000) return DONE;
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
    const n = 2 ** this.zoom;
    const wx = ((x % n) + n) % n;
    if (y < 0 || y >= n) throw new Error('outside terrain coverage');
    let last: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 9000);
      try {
        const r = await this.fetcher(`${URL_T}/${this.zoom}/${wx}/${y}.png`, { signal: ctl.signal });
        if (!r.ok) throw new Error(String(r.status));
        const h = await this.decode(await r.blob());
        // Sea floor and data faults become sea level, except where land really is below it.
        const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI, lon = ((wx + 0.5) / n) * 360 - 180;
        const floor = landBelowSea(lat, lon) ? -450 : 0;
        for (let i = 0; i < h.length; i++) if (h[i] < floor) h[i] = floor;
        return h;
      } catch (e) { last = e; } finally { clearTimeout(timer); }
    }
    throw last;
  }

  private at(gx: number, gy: number): number | null {
    const h = this.tiles.get(this.key(gx >> 8, gy >> 8));
    return h instanceof Float32Array ? h[(gy & 255) * 256 + (gx & 255)] : null;
  }
  /**
   * Smoothed height in metres (cubic B-spline over 4 x 4 pixels). Blends across tile
   * borders when the neighbour is loaded. null = the tile under the point is not loaded yet.
   */
  sample(lat: number, lon: number): number | null {
    if (!this.enabled) return 0;
    const { px, py } = this.pixel(lat, lon);
    const cx = Math.floor(px), cy = Math.floor(py);
    const own = this.tiles.get(this.key(cx >> 8, cy >> 8));
    if (own === undefined) return null;
    if (own === 'failed') return 0;
    const fx = px - 0.5, fy = py - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const wx0 = (1 - tx) ** 3 / 6, wx1 = (3 * tx ** 3 - 6 * tx * tx + 4) / 6, wx2 = (-3 * tx ** 3 + 3 * tx * tx + 3 * tx + 1) / 6, wx3 = tx ** 3 / 6;
    const wy0 = (1 - ty) ** 3 / 6, wy1 = (3 * ty ** 3 - 6 * ty * ty + 4) / 6, wy2 = (-3 * ty ** 3 + 3 * ty * ty + 3 * ty + 1) / 6, wy3 = ty ** 3 / 6;
    const lx = (x0 - 1) & 255, ly = (y0 - 1) & 255;
    if (lx <= 252 && ly <= 252 && ((x0 - 1) >> 8) === (cx >> 8) && ((y0 - 1) >> 8) === (cy >> 8)) {
      // All sixteen pixels lie in the point's own tile: read them directly.
      let i = ly * 256 + lx;
      const r0 = own[i] * wx0 + own[i + 1] * wx1 + own[i + 2] * wx2 + own[i + 3] * wx3; i += 256;
      const r1 = own[i] * wx0 + own[i + 1] * wx1 + own[i + 2] * wx2 + own[i + 3] * wx3; i += 256;
      const r2 = own[i] * wx0 + own[i + 1] * wx1 + own[i + 2] * wx2 + own[i + 3] * wx3; i += 256;
      const r3 = own[i] * wx0 + own[i + 1] * wx1 + own[i + 2] * wx2 + own[i + 3] * wx3;
      return r0 * wy0 + r1 * wy1 + r2 * wy2 + r3 * wy3;
    }
    // Near a tile border: the nearest pixel is always in the point's own tile; missing neighbours fall back to it.
    const near = own[(cy & 255) * 256 + (cx & 255)];
    const wxs = [wx0, wx1, wx2, wx3], wys = [wy0, wy1, wy2, wy3];
    let s = 0;
    for (let j = 0; j < 4; j++) { let row = 0; for (let i = 0; i < 4; i++) row += (this.at(x0 - 1 + i, y0 - 1 + j) ?? near) * wxs[i]; s += row * wys[j]; }
    return s;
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
