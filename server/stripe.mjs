// Stripe Checkout (test mode) over plain HTTPS, plus webhook verification on
// the raw body. No card data ever touches this server.
import crypto from 'node:crypto';
import { item } from './catalog.mjs';
import { entitlementsFrom } from './grants.mjs';

export function verifySignature(rawBody, header, secret, toleranceSec = 300, now = Date.now()) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map((kv) => kv.split('=').map((s) => s.trim())).filter((x) => x.length === 2).map(([k, v]) => [k, v]));
  const sigs = header.split(',').filter((p) => p.trim().startsWith('v1=')).map((p) => p.trim().slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}
export function signForTest(rawBody, secret, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}

export async function createCheckout({ sku, userId, email, origin, env, fetcher = fetch, store }) {
  const it = item(sku);
  if (!it) throw Object.assign(new Error('Unknown product'), { status: 400 });
  const priceId = env[it.priceEnv];
  if (!priceId) throw Object.assign(new Error(`Price for ${sku} is not configured`), { status: 503 });
  // Prevent duplicate permanent purchases.
  const ent = entitlementsFrom(await store.purchasesFor(userId));
  if ((it.kind === 'unlimited' && ent.unlimited) || (it.kind === 'car' && ent.cars.includes(it.carId))) throw Object.assign(new Error('You already own this.'), { status: 409 });
  const body = new URLSearchParams({
    mode: 'payment', 'line_items[0][price]': priceId, 'line_items[0][quantity]': '1',
    success_url: `${origin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}/?checkout=cancel`,
    client_reference_id: userId, 'metadata[sku]': sku, 'metadata[user_id]': userId, 'payment_intent_data[metadata][sku]': sku, 'payment_intent_data[metadata][user_id]': userId,
  });
  if (email) body.set('customer_email', email);
  const r = await fetcher('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded', 'idempotency-key': `${userId}:${sku}:${Math.floor(Date.now() / 60000)}` }, body });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error?.message ?? 'Stripe error'), { status: 502 });
  await store.upsertPurchase({ sessionId: j.id, userId, sku, amountCents: it.amountCents, currency: it.currency, state: 'pending' });
  return j.url;
}

/**
 * Apply one verified Stripe event. Returns a short description for logs.
 * Verifies account, product, currency, total and paid state against the
 * server catalogue; never trusts client claims.
 */
export async function applyEvent(evt, { store, env }) {
  if (await store.seenEvent(evt.id)) return 'duplicate';
  if (env.STRIPE_ACCOUNT_ID && evt.account && evt.account !== env.STRIPE_ACCOUNT_ID) return 'wrong-account';
  if (env.STRIPE_LIVEMODE_ALLOWED !== 'true' && evt.livemode) return 'live-event-rejected';
  const o = evt.data?.object ?? {};
  switch (evt.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const sku = o.metadata?.sku, userId = o.metadata?.user_id ?? o.client_reference_id;
      const it = item(sku);
      if (!it || !userId) return 'unknown-product';
      if (o.currency !== it.currency || o.amount_total !== it.amountCents) { await store.log({ kind: 'tamper', sessionId: o.id, sku, amount: o.amount_total, currency: o.currency }); return 'amount-mismatch'; }
      const prev = await store.getPurchase(o.id);
      if (prev?.state === 'refunded') return 'already-refunded'; // refund arrived first (out of order)
      if (o.payment_status !== 'paid') { await store.upsertPurchase({ sessionId: o.id, userId, sku, amountCents: it.amountCents, currency: it.currency, state: 'processing', paymentIntent: o.payment_intent }); return 'awaiting-payment'; }
      await store.upsertPurchase({ sessionId: o.id, userId, sku, amountCents: it.amountCents, currency: it.currency, state: 'paid', paidAt: prev?.paidAt ?? new Date(evt.created * 1000).toISOString(), paymentIntent: o.payment_intent });
      return 'granted';
    }
    case 'checkout.session.async_payment_failed': {
      const prev = await store.getPurchase(o.id);
      if (prev && prev.state !== 'paid') await store.upsertPurchase({ ...prev, state: 'failed' });
      return 'failed';
    }
    case 'checkout.session.expired': {
      const prev = await store.getPurchase(o.id);
      if (prev && prev.state === 'pending') await store.upsertPurchase({ ...prev, state: 'canceled' });
      return 'expired';
    }
    case 'charge.refunded': {
      const pi = o.payment_intent;
      const p = await store.purchaseByPaymentIntent(pi);
      if (!p) {
        // Refund before completion (out of order): record so a later completion can't grant.
        const sku = o.metadata?.sku, userId = o.metadata?.user_id;
        if (sku && userId) await store.upsertPurchase({ sessionId: `pi:${pi}`, userId, sku, state: 'refunded', paymentIntent: pi, refundedAt: new Date().toISOString() });
        return 'refund-recorded';
      }
      if (o.amount_refunded >= (p.amountCents ?? 0)) await store.upsertPurchase({ ...p, state: 'refunded', refundedAt: new Date(evt.created * 1000).toISOString() });
      return 'revoked';
    }
    default: return 'ignored';
  }
}
