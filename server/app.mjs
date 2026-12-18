// HTTP handlers, framework-free. Exported as a factory for tests.
import { publicCatalog, item, FREE_DAILY_SECONDS } from './catalog.mjs';
import { entitlementsFrom } from './grants.mjs';
import { verifySignature, createCheckout, applyEvent } from './stripe.mjs';

const ADMIN_HTML = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>CitySpawn admin</title>
<style>body{font:15px system-ui;background:#07111F;color:#fff;max-width:720px;margin:32px auto;padding:0 16px}input,button{font:inherit;padding:10px;border-radius:10px;border:1px solid #8496FF;background:#101E35;color:#fff}button{background:#8496FF;color:#07111F;cursor:pointer}table{width:100%;border-collapse:collapse;margin-top:16px}td{padding:8px;border-bottom:1px solid #101E35}pre{background:#101E35;padding:12px;border-radius:10px;overflow:auto}.m{color:#A9B9D0}</style>
<h1>CitySpawn admin</h1><p class=m>Enter the admin token. It stays in this tab only and is never stored.</p>
<form id=f><input id=t type=password autocomplete=off placeholder="Admin token"> <button>Load</button></form><div id=o></div>
<script>f.onsubmit=async(e)=>{e.preventDefault();const r=await fetch('/api/admin/metrics',{headers:{authorization:'Bearer '+t.value}});if(!r.ok){o.textContent='Not authorized.';return}const d=await r.json(),$=(c)=>'$'+(c/100).toFixed(2);
o.innerHTML='<table>'+[['Revenue (test mode)',$(d.revenueCents)],['Refunds',$(d.refundsCents)],['Day Passes',d.dayPass],['Unlimited',d.unlimited],['Car purchases',d.cars],['Paid purchases',d.purchases]].map(([a,b])=>'<tr><td>'+a+'</td><td>'+b+'</td></tr>').join('')+'</table><p class=m></p><h3>Tile cache</h3><pre></pre><h3>Recent audit entries</h3><pre></pre>';
o.querySelector('p').textContent=d.note;const p=o.querySelectorAll('pre');p[0].textContent=JSON.stringify(d.tiles,null,2);p[1].textContent=JSON.stringify(d.audit,null,2)}</script>`;
export function config(env) {
  const missing = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_DAY_PASS', 'STRIPE_PRICE_UNLIMITED'].filter((k) => !env[k]);
  const live = (env.STRIPE_SECRET_KEY ?? '').startsWith('sk_live');
  const salesOn = env.PAID_SALES_ENABLED === 'true';
  return {
    checkoutEnabled: !missing.length && !live && salesOn && !!env.SUPABASE_URL,
    checkoutReason: missing.length ? `missing ${missing.join(', ')}` : live ? 'live Stripe keys are refused in this build (test mode only)' : !salesOn ? 'paid sales are switched off (PAID_SALES_ENABLED is not true) until cost assumptions are validated' : !env.SUPABASE_URL ? 'accounts are not configured (SUPABASE_URL missing)' : undefined,
  };
}

/** Resolve the caller from a Supabase access token by asking Supabase Auth. */
export async function userFrom(req, env, fetcher = fetch) {
  const h = req.headers.authorization ?? '';
  if (!h.startsWith('Bearer ') || !env.SUPABASE_URL) return null;
  if (env.TEST_AUTH === 'true' && h.startsWith('Bearer test:')) return { id: h.slice(12), email: `${h.slice(12)}@test.invalid` };
  const r = await fetcher(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { authorization: h, apikey: env.SUPABASE_ANON_KEY ?? '' } });
  if (!r.ok) return null;
  const u = await r.json();
  return { id: u.id, email: u.email };
}

export function makeApp({ env, store, tiles, fetcher = fetch, now = () => Date.now() }) {
  const cfg = () => config(env);
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  return async function handle(req, res, rawBody = '') {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/api/catalog' && req.method === 'GET') return json(res, 200, publicCatalog(cfg()));
      if (url.pathname === '/api/stripe/webhook' && req.method === 'POST') {
        if (!verifySignature(rawBody, req.headers['stripe-signature'], env.STRIPE_WEBHOOK_SECRET, 300, now())) return json(res, 400, { error: 'bad signature' });
        const result = await applyEvent(JSON.parse(rawBody), { store, env });
        return json(res, 200, { received: true, result });
      }
      const tm = url.pathname.match(/^\/api\/tiles\/(\d+)\/(\d+)\/(\d+)\.json$/);
      if (tm && tiles && req.method === 'GET') {
        const gz = await tiles.get(+tm[1], +tm[2], +tm[3]);
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'cache-control': 'public, max-age=604800', 'access-control-allow-origin': '*' });
        return res.end(gz);
      }
      if (url.pathname === '/admin' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'", 'x-frame-options': 'DENY' }); return res.end(ADMIN_HTML); }
      if (url.pathname === '/api/admin/metrics') {
        if (!env.ADMIN_TOKEN || req.headers.authorization !== `Bearer ${env.ADMIN_TOKEN}`) return json(res, 401, { error: 'unauthorized' });
        const all = await store.allPurchases();
        const paid = all.filter((p) => p.state === 'paid'), refunded = all.filter((p) => p.state === 'refunded');
        const sum = (ps) => ps.reduce((a, p) => a + (p.amountCents ?? 0), 0);
        const by = (k) => paid.filter((p) => item(p.sku)?.kind === k).length;
        return json(res, 200, { revenueCents: sum(paid), refundsCents: sum(refunded), dayPass: by('pass'), unlimited: by('unlimited'), cars: by('car'), purchases: paid.length, tiles: tiles?.metrics ?? null, audit: (store.audit ?? []).slice(-50), note: 'Usage metrics (users, sessions, distance) need an analytics store; none is configured, so they are not shown.' });
      }
      // Authenticated routes below.
      const user = await userFrom(req, env, fetcher);
      if (url.pathname === '/api/entitlements' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'sign in required' });
        return json(res, 200, entitlementsFrom(await store.purchasesFor(user.id), now()));
      }
      if (url.pathname === '/api/checkout' && req.method === 'POST') {
        const c = cfg();
        if (!c.checkoutEnabled) return json(res, 503, { error: `Checkout is off: ${c.checkoutReason}` });
        if (!user) return json(res, 401, { error: 'sign in required' });
        const { sku } = JSON.parse(rawBody || '{}'); // only the SKU is accepted; prices come from the server catalogue
        const urlOut = await createCheckout({ sku, userId: user.id, email: user.email, origin: env.PUBLIC_ORIGIN ?? 'http://localhost:5173', env, fetcher, store });
        return json(res, 200, { url: urlOut });
      }
      if (url.pathname === '/api/checkout/status' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'sign in required' });
        const p = await store.getPurchase(url.searchParams.get('session_id') ?? '');
        if (!p || p.userId !== user.id) return json(res, 200, { state: 'verifying' });
        return json(res, 200, { state: p.state === 'paid' ? 'paid' : p.state === 'failed' ? 'failed' : p.state === 'canceled' ? 'canceled' : 'verifying', sku: p.sku });
      }
      if (url.pathname === '/api/allowance' && req.method === 'POST') {
        if (!user) return json(res, 401, { error: 'sign in required' });
        const { usedDeltaMs } = JSON.parse(rawBody || '{}');
        const day = new Date(now()).toISOString().slice(0, 10);
        const delta = Math.max(0, Math.min(15000, Number(usedDeltaMs) || 0)); // clients may report at most 15 s per call
        const usedMs = await store.addAllowance(user.id, day, delta);
        return json(res, 200, { usedMs, day, remainingMs: Math.max(0, FREE_DAILY_SECONDS * 1000 - usedMs) });
      }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      return json(res, e.status ?? 500, { error: e.status ? e.message : 'server error' });
    }
  };
}
