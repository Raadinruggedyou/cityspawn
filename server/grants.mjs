// Purchase and grant ledger. Idempotent by Stripe event ID and checkout
// session ID; tolerant of delayed, duplicate and out-of-order events.
// MemoryStore backs tests and local dev; SupabaseStore uses Postgres via the
// service role (server only) with owner-only RLS for reads (see supabase/schema.sql).
import { item } from './catalog.mjs';

export class MemoryStore {
  constructor() { this.events = new Set(); this.purchases = new Map(); this.allowance = new Map(); this.audit = []; }
  async seenEvent(id) { if (this.events.has(id)) return true; this.events.add(id); return false; }
  async getPurchase(sessionId) { return this.purchases.get(sessionId) ?? null; }
  async upsertPurchase(p) { const prev = this.purchases.get(p.sessionId); this.purchases.set(p.sessionId, { ...prev, ...p }); return this.purchases.get(p.sessionId); }
  async purchasesFor(userId) { return [...this.purchases.values()].filter((p) => p.userId === userId); }
  async purchaseByPaymentIntent(pi) { return [...this.purchases.values()].find((p) => p.paymentIntent === pi) ?? null; }
  async allPurchases() { return [...this.purchases.values()]; }
  async getAllowance(userId, day) { return this.allowance.get(`${userId}:${day}`) ?? 0; }
  async addAllowance(userId, day, ms) { const k = `${userId}:${day}`; const v = Math.min(300000, (this.allowance.get(k) ?? 0) + ms); this.allowance.set(k, v); return v; }
  async log(entry) { this.audit.push({ at: new Date().toISOString(), ...entry }); }
}

export class SupabaseStore {
  constructor(url, serviceKey, fetcher = fetch) { this.url = url.replace(/\/$/, ''); this.key = serviceKey; this.fetch = fetcher; }
  async q(path, init = {}) {
    const r = await this.fetch(`${this.url}/rest/v1/${path}`, { ...init, headers: { apikey: this.key, authorization: `Bearer ${this.key}`, 'content-type': 'application/json', prefer: 'return=representation', ...(init.headers ?? {}) } });
    if (!r.ok && r.status !== 409) throw new Error(`supabase ${r.status} ${await r.text()}`);
    return r.status === 204 ? null : r.json().catch(() => null);
  }
  async seenEvent(id) { const r = await this.fetch(`${this.url}/rest/v1/stripe_events`, { method: 'POST', headers: { apikey: this.key, authorization: `Bearer ${this.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ id }) }); return r.status === 409; }
  async getPurchase(sessionId) { const r = await this.q(`purchases?session_id=eq.${encodeURIComponent(sessionId)}&select=*`); return r?.[0] ? fromRow(r[0]) : null; }
  async upsertPurchase(p) { const r = await this.q('rpc/upsert_purchase', { method: 'POST', body: JSON.stringify({ p: toRow(p) }) }); return fromRow(r); }
  async purchasesFor(userId) { return ((await this.q(`purchases?user_id=eq.${encodeURIComponent(userId)}&select=*`)) ?? []).map(fromRow); }
  async purchaseByPaymentIntent(pi) { const r = await this.q(`purchases?payment_intent=eq.${encodeURIComponent(pi)}&select=*`); return r?.[0] ? fromRow(r[0]) : null; }
  async allPurchases() { return ((await this.q('purchases?select=*')) ?? []).map(fromRow); }
  async getAllowance(userId, day) { const r = await this.q(`allowance?user_id=eq.${userId}&day=eq.${day}&select=used_ms`); return r?.[0]?.used_ms ?? 0; }
  async addAllowance(userId, day, ms) { const r = await this.q('rpc/add_allowance', { method: 'POST', body: JSON.stringify({ uid: userId, d: day, delta: ms }) }); return r; }
  async log(entry) { await this.q('audit_log', { method: 'POST', body: JSON.stringify(entry) }); }
}
const toRow = (p) => ({ session_id: p.sessionId, user_id: p.userId, sku: p.sku, amount_cents: p.amountCents, currency: p.currency, state: p.state, paid_at: p.paidAt, payment_intent: p.paymentIntent, refunded_at: p.refundedAt ?? null, expires_at: p.expiresAt ?? null });
const fromRow = (r) => r && ({ sessionId: r.session_id, userId: r.user_id, sku: r.sku, amountCents: r.amount_cents, currency: r.currency, state: r.state, paidAt: r.paid_at, paymentIntent: r.payment_intent, refundedAt: r.refunded_at, expiresAt: r.expires_at });

/** Compute active entitlements from the ledger. Refunded purchases grant nothing. */
export function entitlementsFrom(purchases, now = Date.now()) {
  const out = { unlimited: false, dayPassUntil: null, cars: [] };
  for (const p of purchases) {
    if (p.state !== 'paid') continue;
    const it = item(p.sku);
    if (!it) continue;
    if (it.kind === 'unlimited') out.unlimited = true;
    if (it.kind === 'pass') { const until = new Date(p.paidAt).getTime() + it.durationHours * 3600e3; if (until > now && (!out.dayPassUntil || until > out.dayPassUntil)) out.dayPassUntil = until; }
    if (it.kind === 'car' && !out.cars.includes(it.carId)) out.cars.push(it.carId);
  }
  return out;
}
