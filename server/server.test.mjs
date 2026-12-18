// node --test server/  — payment, entitlement and allowance logic with isolated fixtures (no network, no keys).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, config } from './app.mjs';
import { MemoryStore, entitlementsFrom } from './grants.mjs';
import { signForTest, verifySignature } from './stripe.mjs';
import { TileCache } from './tiles.mjs';

const SECRET = 'whsec_test_fixture';
const baseEnv = { STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_DAY_PASS: 'price_day', STRIPE_PRICE_UNLIMITED: 'price_unl', STRIPE_PRICE_CAR_GT: 'price_gt', STRIPE_PRICE_CAR_HATCH: 'price_hatch', STRIPE_PRICE_CAR_ROADSTER: 'price_rd', SUPABASE_URL: 'https://fixture.supabase.invalid', TEST_AUTH: 'true', PAID_SALES_ENABLED: 'true', ADMIN_TOKEN: 'admin-fixture' };

function harness(envOver = {}, clock = { t: Date.parse('2027-03-01T12:00:00Z') }) {
  const store = new MemoryStore();
  const calls = [];
  const fakeStripe = async (url, init) => { calls.push({ url, body: String(init.body) }); return new Response(JSON.stringify({ id: `cs_test_${calls.length}`, url: `https://checkout.stripe.com/c/pay/cs_test_${calls.length}` }), { status: 200 }); };
  const handle = makeApp({ env: { ...baseEnv, ...envOver }, store, fetcher: fakeStripe, now: () => clock.t });
  const req = async (method, path, { body = '', headers = {} } = {}) => {
    let status = 0, out = '';
    const res = { writeHead: (s) => (status = s), end: (b) => (out = b) };
    await handle({ method, url: path, headers }, res, body);
    let parsed = null; try { parsed = out ? JSON.parse(out) : null; } catch { parsed = out; }
    return { status, body: parsed };
  };
  const hook = (evt) => { const raw = JSON.stringify(evt); return req('POST', '/api/stripe/webhook', { body: raw, headers: { 'stripe-signature': signForTest(raw, SECRET, Math.floor(clock.t / 1000)) } }); };
  return { store, req, hook, calls, clock };
}
const auth = (u) => ({ authorization: `Bearer test:${u}` });
const completed = (id, sessionId, sku, amount, user, created, extra = {}) => ({ id, type: 'checkout.session.completed', created, livemode: false, data: { object: { id: sessionId, currency: 'usd', amount_total: amount, payment_status: 'paid', payment_intent: `pi_${sessionId}`, metadata: { sku, user_id: user }, ...extra } } });

test('checkout stays disabled with a clear reason when keys are missing', async () => {
  const c = config({});
  assert.equal(c.checkoutEnabled, false);
  assert.match(c.checkoutReason, /STRIPE_SECRET_KEY/);
  assert.match(config({ ...baseEnv, STRIPE_SECRET_KEY: 'sk_live_x' }).checkoutReason, /live/);
  assert.match(config({ ...baseEnv, PAID_SALES_ENABLED: 'false' }).checkoutReason, /switched off/);
  const { req } = harness({ STRIPE_SECRET_KEY: '' });
  const r = await req('POST', '/api/checkout', { body: '{"sku":"unlimited"}', headers: auth('u1') });
  assert.equal(r.status, 503);
});

test('catalogue is server-owned, in cents, with the final prices', async () => {
  const { req } = harness();
  const r = await req('GET', '/api/catalog');
  const by = Object.fromEntries(r.body.items.map((i) => [i.sku, i.amountCents]));
  assert.deepEqual(by, { day_pass: 199, unlimited: 2499, car_roadster: 199, car_hatch: 299, car_gt: 399 });
  assert.equal(r.body.freeDailySeconds, 300);
  assert.ok(!JSON.stringify(r.body).includes('price_'), 'no Stripe price IDs leak to clients');
});

test('test payment → status → entitlements restore on login', async () => {
  const { req, hook, calls, clock } = harness();
  const co = await req('POST', '/api/checkout', { body: '{"sku":"unlimited","amountCents":1}', headers: auth('alice') });
  assert.equal(co.status, 200);
  assert.match(calls[0].body, /line_items%5B0%5D%5Bprice%5D=price_unl/);
  assert.ok(!calls[0].body.includes('amountCents'), 'client price ignored');
  const before = await req('GET', '/api/checkout/status?session_id=cs_test_1', { headers: auth('alice') });
  assert.equal(before.body.state, 'verifying', 'a redirect alone never shows success');
  await hook(completed('evt_1', 'cs_test_1', 'unlimited', 2499, 'alice', clock.t / 1000));
  assert.equal((await req('GET', '/api/checkout/status?session_id=cs_test_1', { headers: auth('alice') })).body.state, 'paid');
  const e = await req('GET', '/api/entitlements', { headers: auth('alice') });
  assert.equal(e.body.unlimited, true);
  assert.equal((await req('GET', '/api/entitlements', { headers: auth('bob') })).body.unlimited, false, 'owner-only');
  assert.equal((await req('GET', '/api/checkout/status?session_id=cs_test_1', { headers: auth('bob') })).body.state, 'verifying', 'others cannot read it');
  const again = await req('POST', '/api/checkout', { body: '{"sku":"unlimited"}', headers: auth('alice') });
  assert.equal(again.status, 409, 'prevents duplicate permanent purchases');
});

test('tampered amount or currency grants nothing', async () => {
  const { req, hook, clock, store } = harness();
  await hook(completed('evt_t1', 'cs_x', 'unlimited', 1, 'mallory', clock.t / 1000));
  await hook(completed('evt_t2', 'cs_y', 'unlimited', 2499, 'mallory', clock.t / 1000, { currency: 'eur' }));
  assert.equal((await req('GET', '/api/entitlements', { headers: auth('mallory') })).body.unlimited, false);
  assert.equal(store.audit.filter((a) => a.kind === 'tamper').length, 2);
});

test('bad or stale signatures are rejected', async () => {
  const { req, clock } = harness();
  const raw = JSON.stringify(completed('evt_s', 'cs_s', 'unlimited', 2499, 'eve', clock.t / 1000));
  assert.equal((await req('POST', '/api/stripe/webhook', { body: raw, headers: { 'stripe-signature': signForTest(raw, 'wrong') } })).status, 400);
  assert.equal(verifySignature(raw, signForTest(raw, SECRET, Math.floor(clock.t / 1000) - 3600), SECRET, 300, clock.t), false);
  assert.equal((await req('POST', '/api/stripe/webhook', { body: raw + ' ', headers: { 'stripe-signature': signForTest(raw, SECRET, Math.floor(clock.t / 1000)) } })).status, 400, 'raw body must match exactly');
});

test('duplicate and out-of-order webhooks are idempotent', async () => {
  const { req, hook, clock } = harness();
  const evt = completed('evt_d', 'cs_d', 'car_gt', 399, 'carol', clock.t / 1000);
  const a = await hook(evt), b = await hook(evt);
  assert.equal(a.body.result, 'granted'); assert.equal(b.body.result, 'duplicate');
  // Async payment: processing first, success later.
  await hook({ ...completed('evt_p1', 'cs_p', 'car_hatch', 299, 'carol', clock.t / 1000), data: { object: { ...completed('', 'cs_p', 'car_hatch', 299, 'carol', 0).data.object, payment_status: 'unpaid' } } });
  assert.deepEqual((await req('GET', '/api/entitlements', { headers: auth('carol') })).body.cars, ['gt']);
  await hook({ ...completed('evt_p2', 'cs_p', 'car_hatch', 299, 'carol', clock.t / 1000), type: 'checkout.session.async_payment_succeeded' });
  assert.deepEqual((await req('GET', '/api/entitlements', { headers: auth('carol') })).body.cars.sort(), ['gt', 'hatch']);
  // Refund arriving before completion blocks the late grant.
  await hook({ id: 'evt_r0', type: 'charge.refunded', created: clock.t / 1000, data: { object: { payment_intent: 'pi_cs_late', amount_refunded: 199, metadata: { sku: 'car_roadster', user_id: 'carol' } } } });
  assert.equal((await hook(completed('evt_late', 'pi:pi_cs_late', 'car_roadster', 199, 'carol', clock.t / 1000))).body.result, 'already-refunded');
});

test('refund revokes only the refunded grant; owned car survives pass expiry', async () => {
  const { req, hook, clock } = harness();
  await hook(completed('evt_a', 'cs_pass', 'day_pass', 199, 'dan', clock.t / 1000));
  await hook(completed('evt_b', 'cs_car', 'car_gt', 399, 'dan', clock.t / 1000));
  let e = (await req('GET', '/api/entitlements', { headers: auth('dan') })).body;
  assert.equal(e.dayPassUntil, clock.t + 24 * 3600e3, 'exactly 24 h from confirmed payment');
  clock.t += 24 * 3600e3 + 1;
  e = (await req('GET', '/api/entitlements', { headers: auth('dan') })).body;
  assert.equal(e.dayPassUntil, null, 'pass expired'); assert.deepEqual(e.cars, ['gt'], 'car is permanent');
  await hook({ id: 'evt_rf', type: 'charge.refunded', created: clock.t / 1000, data: { object: { payment_intent: 'pi_cs_car', amount_refunded: 399 } } });
  e = (await req('GET', '/api/entitlements', { headers: auth('dan') })).body;
  assert.deepEqual(e.cars, []);
});

test('canceled checkout grants nothing and reports canceled', async () => {
  const { req, hook, clock } = harness();
  await req('POST', '/api/checkout', { body: '{"sku":"day_pass"}', headers: auth('fay') });
  await hook({ id: 'evt_exp', type: 'checkout.session.expired', created: clock.t / 1000, data: { object: { id: 'cs_test_1' } } });
  assert.equal((await req('GET', '/api/checkout/status?session_id=cs_test_1', { headers: auth('fay') })).body.state, 'canceled');
  assert.equal((await req('GET', '/api/entitlements', { headers: auth('fay') })).body.dayPassUntil, null);
});

test('live-mode events are refused in this build', async () => {
  const { hook, clock } = harness();
  const r = await hook({ ...completed('evt_live', 'cs_l', 'unlimited', 2499, 'gus', clock.t / 1000), livemode: true });
  assert.equal(r.body.result, 'live-event-rejected');
});

test('server allowance: 300 s per UTC day, capped per report, resets at midnight', async () => {
  const { req, clock } = harness();
  let last;
  for (let i = 0; i < 25; i++) last = await req('POST', '/api/allowance', { body: JSON.stringify({ usedDeltaMs: 60000 }), headers: auth('hal') });
  assert.equal(last.body.usedMs, 300000); assert.equal(last.body.remainingMs, 0);
  const one = await req('POST', '/api/allowance', { body: JSON.stringify({ usedDeltaMs: 999999 }), headers: auth('ivy') });
  assert.equal(one.body.usedMs, 15000, 'a single report is capped');
  clock.t = Date.parse('2027-03-02T00:00:01Z');
  assert.equal((await req('POST', '/api/allowance', { body: '{"usedDeltaMs":0}', headers: auth('hal') })).body.remainingMs, 300000);
});

test('admin metrics require the admin token', async () => {
  const { req, hook, clock } = harness();
  await hook(completed('evt_m', 'cs_m', 'unlimited', 2499, 'kim', clock.t / 1000));
  assert.equal((await req('GET', '/api/admin/metrics')).status, 401);
  const m = await req('GET', '/api/admin/metrics', { headers: { authorization: 'Bearer admin-fixture' } });
  assert.equal(m.body.revenueCents, 2499);
});

test('entitlement maths', () => {
  const t = Date.parse('2027-01-01T00:00:00Z');
  const e = entitlementsFrom([{ sku: 'day_pass', state: 'paid', paidAt: new Date(t).toISOString() }, { sku: 'unlimited', state: 'refunded' }], t + 1000);
  assert.equal(e.unlimited, false); assert.equal(e.dayPassUntil, t + 86400000);
});

test('shared tile cache deduplicates concurrent requests and serves later hits from disk', async () => {
  let upstream = 0;
  const dir = `/tmp/cs-tiles-${process.pid}`;
  const cache = new TileCache({ dir, minGapMs: 0, normalize: (j, k) => ({ key: k, roads: j.elements }), query: () => 'q', bounds: () => ({ s: 0, w: 0, n: 1, e: 1 }), fetcher: async () => { upstream++; await new Promise((r) => setTimeout(r, 30)); return new Response('{"elements":[1,2,3]}'); } });
  const [a, b] = await Promise.all([cache.get(16, 10, 10), cache.get(16, 10, 10)]);
  await cache.get(16, 10, 10);
  assert.equal(upstream, 1);
  assert.equal(JSON.parse(TileCache.unzip(a)).roads.length, 3);
  assert.equal(cache.metrics.hits, 1);
  await assert.rejects(cache.get(16, -1, 3));
});

test('admin page is served without data and the data stays token-gated', async () => {
  const { req } = harness();
  const r = await req('GET', '/admin');
  assert.equal(r.status, 200);
  assert.equal((await req('GET', '/api/admin/metrics')).status, 401);
});
