// Default map source: OpenMapTiles-schema vector tiles from a static CDN
// (OpenFreeMap). One z14 download feeds sixteen game tiles, answers in tens of
// milliseconds, and is cached by the browser, so there is no per-player query
// load on anyone's database. See vector.ts for how the tiles are read.
import { TileProvider, stats } from './provider';
import { parseVectorTile, stitchBoundary, childTile, SRC_Z, type SourceTile, type BoundaryRegistry } from './vector';
import type { TileData } from './osm';
import { reverse } from './geocode';

const TILEJSON: string = (import.meta as any).env?.VITE_VECTOR_TILES ?? 'https://tiles.openfreemap.org/planet';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export const vectorStats = { tiles: 0, bytes: 0, empty: 0, failures: 0, fetchMs: 0, parseMs: 0, maxParseMs: 0, stitched: 0, version: '' };

interface Entry { promise: Promise<SourceTile>; tile?: SourceTile; used: number }
interface Template { url: string; version: string; at: number }

export class VectorProvider extends TileProvider {
  private template: Promise<Template> | null = null;
  private tiles = new Map<string, Entry>();
  private registry: BoundaryRegistry = new Map();
  private loading = 0;
  private clock = 0;

  constructor(private http: typeof fetch = (...a) => fetch(...a), private maxTiles = 12, private tilejson = TILEJSON) { super(4, 0, null); }

  override get(x: number, y: number, _priority = 0): Promise<TileData> {
    const sx = x >> 2, sy = y >> 2, key = `${sx}/${sy}`;
    let e = this.tiles.get(key);
    if (!e) {
      const entry: Entry = { promise: this.download(sx, sy), used: 0 };
      // A failed download is forgotten, so asking again tries again.
      entry.promise.then((t) => { entry.tile = t; }, () => { if (this.tiles.get(key) === entry) this.tiles.delete(key); });
      this.tiles.set(key, (e = entry));
      this.trim();
    }
    e.used = ++this.clock;
    return e.promise.then((t) => childTile(t, x, y));
  }

  override setPriority() {}
  override cancelExcept() {}
  override get pending() { return this.loading; }

  /** Country code for the driving side and regional look; '' if the geocoder does not answer. */
  override async country(lat: number, lon: number): Promise<string> {
    const p = await reverse(lat, lon);
    return p?.countryCode ?? '';
  }

  /** Bytes of one URL, with a deadline that also covers the body. */
  private async bytes(url: string, timeoutMs: number): Promise<{ status: number; body: Uint8Array }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await this.http(url, { signal: ctl.signal });
      // Tile servers answer 204 or 404 where nothing is mapped.
      if (r.status === 204 || r.status === 404) return { status: r.status, body: new Uint8Array(0) };
      if (!r.ok) throw new Error(r.status === 429 || r.status >= 500 ? `map server busy, ${r.status}` : `map server error ${r.status}`);
      return { status: r.status, body: new Uint8Array(await r.arrayBuffer()) };
    } catch (e: any) {
      if (ctl.signal.aborted) throw new Error('map server timed out');
      throw e?.name === 'TypeError' ? new Error('map server unreachable') : e;
    } finally { clearTimeout(timer); }
  }

  /** The tile address carries a data version; it is looked up once and refreshed hourly. */
  private currentTemplate(): Promise<Template> {
    if (this.template) return this.template;
    const p = (async (): Promise<Template> => {
      if (this.tilejson.includes('{z}')) return { url: this.tilejson, version: '', at: Date.now() };
      const { body } = await this.bytes(this.tilejson, 8000);
      const j = JSON.parse(new TextDecoder().decode(body));
      const url = j?.tiles?.[0];
      if (typeof url !== 'string' || !url.includes('{z}')) throw new Error('map tile index unreadable');
      const version = url.match(/\/(\d{8}_\d{6}[^/]*)\//)?.[1] ?? '';
      vectorStats.version = version;
      return { url, version, at: Date.now() };
    })();
    this.template = p;
    p.then((t) => setTimeout(() => { if (this.template === p) this.template = null; }, Math.max(0, 3600e3 - (Date.now() - t.at))), () => { if (this.template === p) this.template = null; });
    return p;
  }

  private async download(x: number, y: number): Promise<SourceTile> {
    this.loading++;
    try {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const t = await this.currentTemplate();
          const n = 2 ** SRC_Z, wx = ((x % n) + n) % n;
          const url = t.url.replace('{z}', String(SRC_Z)).replace('{x}', String(wx)).replace('{y}', String(y));
          const t0 = now();
          stats.requests++;
          const { body } = await this.bytes(url, 12000);
          const t1 = now();
          const tile = parseVectorTile(body, x, y, t.version);
          vectorStats.stitched += stitchBoundary(tile, this.registry);
          const t2 = now();
          stats.bytes += body.length;
          vectorStats.tiles++; vectorStats.bytes += body.length; vectorStats.fetchMs += t1 - t0; vectorStats.parseMs += t2 - t1; vectorStats.maxParseMs = Math.max(vectorStats.maxParseMs, t2 - t1);
          if (!body.length) vectorStats.empty++;
          return tile;
        } catch (e) {
          lastErr = e; stats.failures++; vectorStats.failures++;
          if (attempt < 2) await sleep(400 * 3 ** attempt);
        }
      }
      throw lastErr;
    } finally { this.loading--; }
  }

  /** Keep the most recently used source tiles; game tiles already handed out keep their own data. */
  private trim() {
    if (this.tiles.size <= this.maxTiles) return;
    const done = [...this.tiles.entries()].filter(([, e]) => e.tile).sort((a, b) => a[1].used - b[1].used);
    for (const [k] of done.slice(0, this.tiles.size - this.maxTiles)) this.tiles.delete(k);
  }
}
