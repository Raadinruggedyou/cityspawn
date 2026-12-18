// Geographic tile provider: deduplicated, rate-limited, cancellable, cached.
// Prefers a shared tile cache (VITE_TILE_API, see server/tiles.mjs) so many
// players reuse one fetch; otherwise talks to public Overpass mirrors, which
// is fine for development but not for production traffic.
import { normalize, overpassQuery, countryQuery, type TileData } from './osm';
import { tileBounds } from './proj';

export const TILE_Z = 16;
const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const TILE_API: string = (import.meta as any).env?.VITE_TILE_API ?? '';

// Public mirrors are often overloaded. Each request picks its own order:
// the mirror that last answered goes first, mirrors that just failed cool down.
interface Health { badUntil: number; fails: number; ok: number; lastMs: number; lastError: string }
export const mirrorHealth: Health[] = MIRRORS.map(() => ({ badUntil: 0, fails: 0, ok: 0, lastMs: 0, lastError: '' }));
let preferred = 0;
function markGood(m: number, ms: number) { const h = mirrorHealth[m]; h.fails = 0; h.badUntil = 0; h.ok++; h.lastMs = ms; if (m === preferred || mirrorHealth[preferred].badUntil > Date.now()) preferred = m; }
function markBad(m: number, why: string) { const h = mirrorHealth[m]; h.fails++; h.lastError = why; h.badUntil = Date.now() + Math.min(300000, 15000 * 2 ** (h.fails - 1)); }
export function mirrorOrder(now = Date.now()): number[] {
  const rank = (i: number) => (mirrorHealth[i].badUntil > now ? 1e15 + mirrorHealth[i].badUntil : i === preferred ? -1 : i);
  return MIRRORS.map((_, i) => i).sort((a, b) => rank(a) - rank(b));
}
export function resetMirrors() { mirrorHealth.forEach((h) => { h.badUntil = 0; h.fails = 0; }); preferred = 0; }
const abortError = () => new DOMException('stale', 'AbortError');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FetchStats { requests: number; bytes: number; cacheHits: number; failures: number }
export const stats: FetchStats = { requests: 0, bytes: 0, cacheHits: 0, failures: 0 };

type Job = { key: string; run: (signal: AbortSignal) => Promise<TileData>; resolve: (t: TileData) => void; reject: (e: unknown) => void; ctrl: AbortController; priority: number };

export class TileProvider {
  private inflight = new Map<string, Job & { promise: Promise<TileData> }>();
  private queue: Job[] = [];
  private active = 0;
  private lastStart = 0;
  constructor(private concurrency = 2, private minGapMs = 350, private cache: TileCache | null = typeof indexedDB !== 'undefined' ? new TileCache() : null, private fetcher: typeof fetch = (...a) => fetch(...a)) {}

  key(x: number, y: number) { return `${TILE_Z}/${x}/${y}`; }

  /** Request a tile. Same key while in flight returns the same promise. */
  get(x: number, y: number, priority = 0): Promise<TileData> {
    const key = this.key(x, y);
    const existing = this.inflight.get(key);
    if (existing) { existing.priority = Math.min(existing.priority, priority); return existing.promise; }
    const ctrl = new AbortController();
    let resolve!: (t: TileData) => void, reject!: (e: unknown) => void;
    const promise = new Promise<TileData>((a, b) => { resolve = a; reject = b; });
    const job: Job & { promise: Promise<TileData> } = { key, ctrl, priority, resolve, reject, promise, run: (signal: AbortSignal) => this.load(x, y, signal, job.priority <= 1) };
    this.inflight.set(key, job);
    this.queue.push(job);
    this.pump();
    promise.catch(() => {}).finally(() => this.inflight.delete(key));
    return promise;
  }

  setPriority(x: number, y: number, priority: number) { const j = this.inflight.get(this.key(x, y)); if (j) j.priority = priority; }

  /** Cancel queued or running requests whose keys are no longer wanted. */
  cancelExcept(wanted: Set<string>) {
    for (const [k, j] of this.inflight) if (!wanted.has(k)) { j.ctrl.abort(); j.reject(new DOMException('stale', 'AbortError')); this.queue = this.queue.filter((q) => q !== j); }
  }

  get pending() { return this.inflight.size; }

  private pump() {
    while (this.active < this.concurrency && this.queue.length) {
      this.queue.sort((a, b) => a.priority - b.priority);
      const job = this.queue.shift()!;
      if (job.ctrl.signal.aborted) continue;
      this.active++;
      const wait = Math.max(0, this.lastStart + this.minGapMs - Date.now());
      this.lastStart = Date.now() + wait;
      setTimeout(() => {
        job.run(job.ctrl.signal).then(job.resolve, job.reject).finally(() => { this.active--; this.pump(); });
      }, wait);
    }
  }

  private async load(x: number, y: number, signal: AbortSignal, urgent: boolean): Promise<TileData> {
    const key = this.key(x, y);
    const cached = await this.cache?.get(key).catch(() => null);
    if (cached) { stats.cacheHits++; return cached; }
    if (signal.aborted) throw abortError();
    let data: TileData;
    if (TILE_API) {
      let lastErr: unknown;
      for (let attempt = 0; ; attempt++) {
        try { data = await this.fromTileApi(x, y, signal); break; } catch (e: any) {
          if (e?.name === 'AbortError' || signal.aborted) throw abortError();
          lastErr = e; stats.failures++;
          if (attempt >= 2) throw lastErr;
          await sleep(600 * 2 ** attempt);
        }
      }
    } else {
      const b = tileBounds(x, y, TILE_Z);
      const { json, mirror } = await this.overpass(overpassQuery(b.s, b.w, b.n, b.e), signal, { urgent, timeoutMs: 25000 });
      data = normalize(json, key, new URL(MIRRORS[mirror]).host);
    }
    this.cache?.put(key, data).catch(() => {});
    return data;
  }

  private async fromTileApi(x: number, y: number, signal: AbortSignal) {
    stats.requests++;
    const r = await this.fetcher(`${TILE_API}/${TILE_Z}/${x}/${y}.json`, { signal });
    if (!r.ok) throw new Error(`tile api ${r.status}`);
    const text = await r.text(); stats.bytes += text.length;
    return JSON.parse(text) as TileData;
  }

  /** One request to one mirror, with a hard timeout. Marks the mirror healthy or cooling. */
  private async ask(mirror: number, query: string, signal: AbortSignal | undefined, timeoutMs: number): Promise<any> {
    const ctl = new AbortController();
    let timedOut = false;
    const onAbort = () => ctl.abort();
    if (signal?.aborted) throw abortError();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
    const t0 = Date.now();
    try {
      stats.requests++;
      const r = await this.fetcher(MIRRORS[mirror], { method: 'POST', body: new URLSearchParams({ data: query }), signal: ctl.signal });
      if (!r.ok) throw new Error(r.status === 429 || r.status >= 500 ? `map server busy, ${r.status}` : `map server error ${r.status}`);
      const text = await r.text(); stats.bytes += text.length;
      let json: any;
      try { json = JSON.parse(text); } catch { throw new Error('map server sent an unreadable reply'); }
      if (!Array.isArray(json?.elements)) throw new Error('map server sent an incomplete reply');
      // Overpass reports timeouts and memory limits inside a 200 reply; that data is partial.
      if (typeof json.remark === 'string' && /error|timed out|out of memory/i.test(json.remark)) throw new Error('map server ran out of time');
      markGood(mirror, Date.now() - t0);
      return json;
    } catch (e: any) {
      if (signal?.aborted) throw abortError();
      const err = timedOut ? new Error('map server timed out') : e?.name === 'TypeError' ? new Error('map server unreachable') : e;
      markBad(mirror, String(err?.message ?? err));
      throw err;
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
  }

  /**
   * Ask the mirrors in health order. An urgent request (the spawn tile) also
   * starts the next mirror if the first is silent for a few seconds, and the
   * first good answer wins. Every mirror gets two chances before giving up.
   */
  async overpass(query: string, signal: AbortSignal | undefined, o: { urgent?: boolean; timeoutMs?: number; rounds?: number; hedgeMs?: number } = {}): Promise<{ json: any; mirror: number }> {
    const timeoutMs = o.timeoutMs ?? 25000, rounds = o.rounds ?? 2, hedgeMs = o.hedgeMs ?? 4000;
    let lastErr: unknown = new Error('map servers unavailable');
    for (let round = 0; round < rounds; round++) {
      const order = mirrorOrder();
      if (o.urgent && order.length > 1) {
        try { return await this.hedged(order, query, signal, timeoutMs, round === 0 ? hedgeMs : hedgeMs * 0.6); } catch (e: any) { if (e?.name === 'AbortError') throw e; lastErr = e; stats.failures++; }
      } else {
        for (const m of order) {
          try { return { json: await this.ask(m, query, signal, timeoutMs), mirror: m }; } catch (e: any) { if (e?.name === 'AbortError') throw e; lastErr = e; stats.failures++; }
        }
      }
      if (round < rounds - 1) { await sleep(900 * (round + 1)); if (signal?.aborted) throw abortError(); }
    }
    throw lastErr;
  }

  private hedged(order: number[], query: string, signal: AbortSignal | undefined, timeoutMs: number, hedgeMs: number): Promise<{ json: any; mirror: number }> {
    return new Promise((resolve, reject) => {
      const ctls: AbortController[] = [];
      let next = 0, running = 0, done = false, lastErr: unknown, timer: ReturnType<typeof setTimeout> | undefined;
      const stopAll = () => { clearTimeout(timer); signal?.removeEventListener('abort', onOuter); for (const c of ctls) c.abort(); };
      const onOuter = () => { if (done) return; done = true; stopAll(); reject(abortError()); };
      if (signal?.aborted) return reject(abortError());
      signal?.addEventListener('abort', onOuter, { once: true });
      const arm = () => { clearTimeout(timer); if (next < order.length) timer = setTimeout(launch, hedgeMs); };
      const launch = () => {
        if (done || next >= order.length) return;
        const m = order[next++], ctl = new AbortController(); ctls.push(ctl); running++;
        this.ask(m, query, ctl.signal, timeoutMs).then(
          (json) => { if (done) return; done = true; ctls.splice(ctls.indexOf(ctl), 1); stopAll(); resolve({ json, mirror: m }); },
          (e) => { running--; if (done) return; lastErr = e; if (next < order.length) launch(); else if (!running) { done = true; stopAll(); reject(lastErr); } },
        );
        arm();
      };
      launch();
    });
  }

  /** ISO country code for a point, or '' when it cannot be determined in time. */
  async country(lat: number, lon: number, signal?: AbortSignal): Promise<string> {
    const ck = `cc:${lat.toFixed(1)},${lon.toFixed(1)}`;
    try { const c = localStorage.getItem(ck); if (c) return c; } catch {}
    try {
      const { json } = await this.overpass(countryQuery(lat, lon), signal, { urgent: true, timeoutMs: 8000, rounds: 1 });
      const c = (json.elements?.[0]?.tags?.['ISO3166-1'] ?? '') as string;
      if (c) try { localStorage.setItem(ck, c); } catch {}
      return c;
    } catch { return ''; }
  }
}

/** Bounded IndexedDB cache with gzip compression and LRU eviction. ODbL permits caching. */
export class TileCache {
  private db: Promise<IDBDatabase>;
  constructor(private max = 300) {
    this.db = new Promise((res, rej) => {
      const r = indexedDB.open('cityspawn-tiles', 2);
      r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('t')) d.createObjectStore('t'); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  private async tx(mode: IDBTransactionMode) { return (await this.db).transaction('t', mode).objectStore('t'); }
  async get(key: string): Promise<TileData | null> {
    const s = await this.tx('readonly');
    const v: any = await new Promise((res, rej) => { const q = s.get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    if (!v) return null;
    if (Date.now() - v.at > 30 * 864e5) return null; // refresh monthly
    const text = typeof DecompressionStream !== 'undefined' && v.gz ? await new Response(new Blob([v.data]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : v.data;
    const s2 = await this.tx('readwrite'); s2.put({ ...v, used: Date.now() }, key);
    return JSON.parse(text);
  }
  async put(key: string, t: TileData) {
    const text = JSON.stringify(t);
    let data: any = text, gz = false;
    if (typeof CompressionStream !== 'undefined') { data = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(); gz = true; }
    const s = await this.tx('readwrite');
    s.put({ data, gz, at: Date.now(), used: Date.now() }, key);
    const keys: any = await new Promise((res) => { const q = s.getAllKeys(); q.onsuccess = () => res(q.result); });
    if (keys.length > this.max) {
      const all: any = await new Promise((res) => { const q = s.getAll(); q.onsuccess = () => res(q.result); });
      const order = keys.map((k: string, i: number) => [k, all[i].used]).sort((a: any, b: any) => a[1] - b[1]);
      for (const [k] of order.slice(0, keys.length - this.max)) s.delete(k);
    }
  }
}
