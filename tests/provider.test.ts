// Mirror failover for the public map servers: the behaviour that decides
// whether a city loads when one or two mirrors are overloaded.
import { describe, it, expect, beforeEach } from 'vitest';
import { TileProvider, mirrorHealth, mirrorOrder, resetMirrors } from '../src/geo/provider';

type Behaviour = 'ok' | 'busy' | 'hang' | 'remark' | 'html' | 'slow';
const HOSTS = ['overpass-api.de', 'overpass.private.coffee', 'maps.mail.ru'];
function fakeFetch(behaviour: Behaviour[], log: number[] = []) {
  return ((url: string, init: any) => new Promise((resolve, reject) => {
    const m = HOSTS.findIndex((h) => String(url).includes(h));
    log.push(m);
    const signal: AbortSignal | undefined = init?.signal;
    const fail = () => reject(new DOMException('aborted', 'AbortError'));
    if (signal?.aborted) return fail();
    signal?.addEventListener('abort', fail, { once: true });
    const reply = (status: number, body: string, delay = 5) => setTimeout(() => resolve({ ok: status >= 200 && status < 300, status, text: async () => body } as any), delay);
    const good = JSON.stringify({ elements: [{ type: 'node', id: 1, lat: 1, lon: 1 }] });
    const b = behaviour[m];
    if (b === 'ok') reply(200, good);
    else if (b === 'slow') reply(200, good, 400);
    else if (b === 'busy') reply(504, 'busy');
    else if (b === 'remark') reply(200, JSON.stringify({ elements: [], remark: 'runtime error: Query timed out in "query" at line 3 after 41 seconds.' }));
    else if (b === 'html') reply(200, '<html>rate limited</html>');
    // 'hang': never answers
  })) as unknown as typeof fetch;
}
const provider = (b: Behaviour[], log?: number[]) => new TileProvider(2, 0, null, fakeFetch(b, log));

describe('public map server failover', () => {
  beforeEach(() => resetMirrors());

  it('two downloads failing at once both reach the working mirror (no skipping past it)', async () => {
    const log: number[] = [];
    const p = provider(['busy', 'ok', 'busy'], log);
    const [a, b] = await Promise.all([p.overpass('q', undefined), p.overpass('q', undefined)]);
    expect(a.mirror).toBe(1); expect(b.mirror).toBe(1);
    expect(log.filter((m) => m === 2).length).toBe(0); // never needed the third
  });

  it('remembers the mirror that answered and tries it first next time', async () => {
    const log: number[] = [];
    const p = provider(['busy', 'busy', 'ok'], log);
    expect((await p.overpass('q', undefined)).mirror).toBe(2);
    log.length = 0;
    expect((await p.overpass('q', undefined)).mirror).toBe(2);
    expect(log).toEqual([2]);
    expect(mirrorOrder()[0]).toBe(2);
  });

  it('a silent mirror times out instead of stalling the load', async () => {
    const p = provider(['hang', 'ok', 'ok']);
    const t0 = Date.now();
    const r = await p.overpass('q', undefined, { timeoutMs: 120 });
    expect(r.mirror).toBe(1);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(mirrorHealth[0].lastError).toMatch(/timed out/);
  });

  it('rejects partial data (timeout remark) and unreadable replies', async () => {
    expect((await provider(['remark', 'html', 'ok']).overpass('q', undefined)).mirror).toBe(2);
    await expect(provider(['remark', 'html', 'busy']).overpass('q', undefined, { rounds: 1 })).rejects.toThrow(/busy|time|unreadable/);
  });

  it('an urgent request starts a second mirror when the first is slow, and the loser is not blamed', async () => {
    const p = provider(['slow', 'ok', 'ok']);
    const t0 = Date.now();
    const r = await p.overpass('q', undefined, { urgent: true, hedgeMs: 60 });
    expect(r.mirror).toBe(1);
    expect(Date.now() - t0).toBeLessThan(300);
    expect(mirrorHealth[0].fails).toBe(0);
  });

  it('urgent: moves on at once when the first mirror fails, and reports failure when all do', async () => {
    const t0 = Date.now();
    expect((await provider(['busy', 'busy', 'ok']).overpass('q', undefined, { urgent: true, hedgeMs: 5000 })).mirror).toBe(2);
    expect(Date.now() - t0).toBeLessThan(500);
    resetMirrors();
    await expect(provider(['busy', 'busy', 'busy']).overpass('q', undefined, { urgent: true, rounds: 1 })).rejects.toThrow(/busy/);
  });

  it('a cancelled request stops quietly and does not mark the mirror bad', async () => {
    const p = provider(['hang', 'hang', 'hang']);
    const ctl = new AbortController();
    const pr = p.overpass('q', ctl.signal, { urgent: true, hedgeMs: 20 });
    setTimeout(() => ctl.abort(), 60);
    await expect(pr).rejects.toMatchObject({ name: 'AbortError' });
    expect(mirrorHealth.every((h) => h.fails === 0)).toBe(true);
  });

  it('cooling mirrors go to the back of the queue but are still tried when nothing else is left', async () => {
    const p = provider(['busy', 'busy', 'busy']);
    await expect(p.overpass('q', undefined, { rounds: 1 })).rejects.toThrow();
    expect(mirrorHealth.every((h) => h.badUntil > Date.now())).toBe(true);
    const log: number[] = [];
    const p2 = new TileProvider(2, 0, null, fakeFetch(['ok', 'ok', 'ok'], log));
    expect((await p2.overpass('q', undefined)).mirror).toBe(0); // soonest to recover is tried first
  });
});
