// Client for the CitySpawn server. Every entitlement decision is made on the
// server; this module only displays what the server reports.
import type { Entitlements } from '../state/store';
import { NO_ENTITLEMENTS } from '../state/store';

const API = '/api';
const SUPA_URL: string = (import.meta as any).env?.VITE_SUPABASE_URL ?? '';
const SUPA_KEY: string = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY ?? '';
export const authConfigured = !!(SUPA_URL && SUPA_KEY);

let client: any = null;
async function supa() {
  if (!authConfigured) return null;
  if (!client) { const { createClient } = await import('@supabase/supabase-js'); client = createClient(SUPA_URL, SUPA_KEY); }
  return client;
}
export async function session(): Promise<{ token: string; email: string } | null> {
  const c = await supa(); if (!c) return null;
  const { data } = await c.auth.getSession();
  return data.session ? { token: data.session.access_token, email: data.session.user.email } : null;
}
export async function signInEmail(email: string) { const c = await supa(); if (!c) throw new Error('Accounts are not configured in this build.'); const { error } = await c.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin } }); if (error) throw error; }
export async function signInOAuth(provider: 'google' | 'apple') { const c = await supa(); if (!c) throw new Error('Accounts are not configured in this build.'); await c.auth.signInWithOAuth({ provider, options: { redirectTo: location.origin } }); }
export async function signOut() { const c = await supa(); await c?.auth.signOut(); }

async function call(path: string, init: RequestInit = {}) {
  const s = await session();
  const r = await fetch(API + path, { ...init, headers: { 'content-type': 'application/json', ...(s ? { authorization: `Bearer ${s.token}` } : {}), ...(init.headers ?? {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error ?? `Request failed (${r.status})`), { status: r.status, body });
  return body;
}

export interface CatalogItem { sku: string; kind: 'pass' | 'unlimited' | 'car'; name: string; amountCents: number; currency: 'usd'; durationHours?: number; carId?: string }
export interface Catalog { items: CatalogItem[]; checkoutEnabled: boolean; checkoutReason?: string; freeDailySeconds: number }
export const FALLBACK_CATALOG: Catalog = {
  items: [
    { sku: 'day_pass', kind: 'pass', name: 'Day Pass', amountCents: 199, currency: 'usd', durationHours: 24 },
    { sku: 'unlimited', kind: 'unlimited', name: 'Unlimited', amountCents: 2499, currency: 'usd' },
    { sku: 'car_roadster', kind: 'car', name: 'Vintage Roadster', amountCents: 199, currency: 'usd', carId: 'roadster' },
    { sku: 'car_hatch', kind: 'car', name: 'Rally Hatch', amountCents: 299, currency: 'usd', carId: 'hatch' },
    { sku: 'car_gt', kind: 'car', name: 'Mid-Engine GT', amountCents: 399, currency: 'usd', carId: 'gt' },
  ],
  checkoutEnabled: false, checkoutReason: 'The CitySpawn server is not reachable, so prices are shown for reference only.', freeDailySeconds: 300,
};
export async function catalog(): Promise<Catalog> { try { return await call('/catalog'); } catch { return FALLBACK_CATALOG; } }
export async function entitlements(): Promise<Entitlements> { try { const s = await session(); if (!s) return NO_ENTITLEMENTS; return { ...(await call('/entitlements')), checkedAt: Date.now() }; } catch { return NO_ENTITLEMENTS; } }
export async function startCheckout(sku: string): Promise<string> { const r = await call('/checkout', { method: 'POST', body: JSON.stringify({ sku }) }); return r.url; }
export async function checkoutStatus(sessionId: string): Promise<{ state: 'verifying' | 'paid' | 'failed' | 'canceled'; sku?: string }> { return call(`/checkout/status?session_id=${encodeURIComponent(sessionId)}`); }
export async function allowanceSync(usedDeltaMs: number): Promise<{ usedMs: number; day: string } | null> { try { return await call('/allowance', { method: 'POST', body: JSON.stringify({ usedDeltaMs }) }); } catch { return null; } }
export async function deleteAccount() { return call('/account', { method: 'DELETE' }); }
