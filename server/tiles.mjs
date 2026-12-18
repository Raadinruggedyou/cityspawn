// Shared geographic tile cache. Many players reuse one upstream fetch per
// tile; results are normalised, gzip-compressed and kept on disk (swap the
// directory for object storage + CDN in production). Requests are
// deduplicated and rate-limited toward Overpass. ODbL permits caching; keep
// attribution and offer the derived database on request.
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import path from 'node:path';

export class TileCache {
  constructor({ dir = '.tile-cache', upstream = 'https://overpass-api.de/api/interpreter', normalize, query, bounds, fetcher = fetch, minGapMs = 1000, maxAgeDays = 30 }) {
    Object.assign(this, { dir, upstream, normalize, query, bounds, fetcher, minGapMs, maxAgeMs: maxAgeDays * 864e5 });
    this.inflight = new Map(); this.last = 0; this.metrics = { hits: 0, misses: 0, bytesOut: 0, upstreamBytes: 0, upstreamRequests: 0, failures: 0 };
  }
  file(z, x, y) { return path.join(this.dir, String(z), String(x), `${y}.json.gz`); }
  async get(z, x, y) {
    if (z !== 16 || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw Object.assign(new Error('bad tile'), { status: 400 });
    const f = this.file(z, x, y);
    try { const s = await stat(f); if (Date.now() - s.mtimeMs < this.maxAgeMs) { const gz = await readFile(f); this.metrics.hits++; this.metrics.bytesOut += gz.length; return gz; } } catch {}
    const key = `${z}/${x}/${y}`;
    if (!this.inflight.has(key)) this.inflight.set(key, this.fetchUpstream(z, x, y, f).finally(() => this.inflight.delete(key)));
    const gz = await this.inflight.get(key);
    this.metrics.bytesOut += gz.length;
    return gz;
  }
  async fetchUpstream(z, x, y, f) {
    this.metrics.misses++;
    const wait = Math.max(0, this.last + this.minGapMs - Date.now()); this.last = Date.now() + wait;
    await new Promise((r) => setTimeout(r, wait));
    const b = this.bounds(x, y, z);
    this.metrics.upstreamRequests++;
    const r = await this.fetcher(this.upstream, { method: 'POST', body: new URLSearchParams({ data: this.query(b.s, b.w, b.n, b.e) }), headers: { 'user-agent': 'CitySpawn-tile-cache/0.1' } });
    if (!r.ok) { this.metrics.failures++; throw Object.assign(new Error(`upstream ${r.status}`), { status: 502 }); }
    const text = await r.text(); this.metrics.upstreamBytes += text.length;
    const gz = gzipSync(JSON.stringify(this.normalize(JSON.parse(text), `${z}/${x}/${y}`, 'shared-cache')));
    await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, gz);
    return gz;
  }
  static unzip(gz) { return gunzipSync(gz).toString(); }
}
