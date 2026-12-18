// The default map source: one CDN download per z14 tile, shared by sixteen game tiles.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { VectorProvider } from '../src/geo/vectorProvider';

const bytes = new Uint8Array(readFileSync(new URL('./fixtures/omt/14/8813/5725.pbf', import.meta.url)));
const TEMPLATE = 'https://tiles.example/planet/20260101_000000_pt/{z}/{x}/{y}.pbf';

function server(tile: (url: string, n: number) => Response | Promise<Response>) {
  const calls: string[] = [];
  const http = (async (url: any) => {
    calls.push(String(url));
    if (String(url) === 'https://tiles.example/planet') return new Response(JSON.stringify({ tiles: [TEMPLATE] }), { status: 200 });
    return tile(String(url), calls.filter((c) => c === String(url)).length);
  }) as typeof fetch;
  return { http, calls, tiles: () => calls.filter((c) => c.endsWith('.pbf')) };
}

describe('vector tile provider', () => {
  it('downloads one source tile for all sixteen game tiles inside it', async () => {
    const s = server(() => new Response(bytes, { status: 200 }));
    const p = new VectorProvider(s.http, 12, 'https://tiles.example/planet');
    const jobs = [];
    for (let dx = 0; dx < 4; dx++) for (let dy = 0; dy < 4; dy++) jobs.push(p.get(8813 * 4 + dx, 5725 * 4 + dy));
    const tiles = await Promise.all(jobs);
    expect(s.tiles()).toEqual(['https://tiles.example/planet/20260101_000000_pt/14/8813/5725.pbf']);
    expect(tiles.every((t) => t.source === 'openfreemap')).toBe(true);
    expect(tiles.reduce((n, t) => n + t.roads.length, 0)).toBeGreaterThan(80);
    expect(tiles[0].key).toBe(`16/${8813 * 4}/${5725 * 4}`);
    // Asking again is answered from memory.
    await p.get(8813 * 4, 5725 * 4);
    expect(s.tiles().length).toBe(1);
    expect(p.pending).toBe(0);
  });

  it('tries again when the server is briefly busy', async () => {
    const s = server((_u, n) => (n < 3 ? new Response('busy', { status: 503 }) : new Response(bytes, { status: 200 })));
    const p = new VectorProvider(s.http, 12, 'https://tiles.example/planet');
    const t = await p.get(8813 * 4 + 1, 5725 * 4 + 1);
    expect(s.tiles().length).toBe(3);
    expect(t.roads.length).toBeGreaterThan(0);
  }, 10000);

  it('reports a failure after three attempts, and a later request starts over', async () => {
    let up = false;
    const s = server(() => (up ? new Response(bytes, { status: 200 }) : new Response('down', { status: 500 })));
    const p = new VectorProvider(s.http, 12, 'https://tiles.example/planet');
    await expect(p.get(8813 * 4, 5725 * 4)).rejects.toThrow(/map server busy/);
    expect(s.tiles().length).toBe(3);
    up = true;
    const t = await p.get(8813 * 4, 5725 * 4);
    expect(t.roads.length).toBeGreaterThan(0);
  }, 10000);

  it('treats an empty answer as unmapped land, not as an error', async () => {
    const s = server(() => new Response(new Uint8Array(0), { status: 200 }));
    const p = new VectorProvider(s.http, 12, 'https://tiles.example/planet');
    const t = await p.get(400, 400);
    expect(t.empty).toBe(true);
    expect(t.roads.length).toBe(0);
  });

  it('gives up on a server that never answers', async () => {
    const hang = ((_u: any, o: any) => new Promise((_res, rej) => o.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    const p = new VectorProvider(hang, 12, 'https://tiles.example/{z}/{x}/{y}.pbf');
    (p as any).bytes = function (url: string) { return (VectorProvider.prototype as any).bytes.call(this, url, 30); };
    await expect(p.get(0, 0)).rejects.toThrow(/timed out/);
  }, 10000);
});
