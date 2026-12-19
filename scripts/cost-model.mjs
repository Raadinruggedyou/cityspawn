// Infrastructure and revenue model. EVERY input below is an assumption to be
// replaced with measured values (bytes per tile and tiles per minute come from
// the in-game Settings readout and the server's /api/admin/metrics). Vendor
// prices were not re-checked when this was written: verify before relying on them.
// Map tiles: the game's default source is OpenFreeMap's public vector tiles (checked on
// openfreemap.org, 2026-12-18: no request limit, commercial use allowed, attribution
// required, no uptime guarantee; a paid "Custom" plan with an SLA is quoted by email, so it
// is NOT in these numbers). They are fetched straight from that CDN, so we pay nothing for
// tile servers, storage or bandwidth. Set selfHostedTiles = true to model hosting tiles
// (or the old Overpass path) ourselves instead.
const A = {
  selfHostedTiles: false,
  tileKB: 220,              // gzip KB per z16 tile in a dense city (ASSUMPTION; measure with real tiles)
  tilesPerMin: 6,           // new tiles per driving minute at city speeds (ASSUMPTION)
  cacheHitRate: 0.85,       // share of tiles already in the shared cache (grows with users)
  egressPerGB: 0.0,         // object storage with free egress behind a CDN (e.g. R2); set to your CDN rate otherwise
  storageGBMonth: 0.015,
  overpassServerMonth: 120, // self-hosted Overpass with planet extract (one dedicated server)
  geocoderMonth: 80,        // self-hosted Photon
  dbMonth: 25,              // managed Postgres/Auth base plan
  appMonth: 20,             // API server
  stripePct: 0.029, stripeFixed: 0.30,
  prices: { day: 1.99, unlimited: 24.99 },
};
const scenarios = [1_000, 10_000, 100_000, 1_000_000];
const mixes = [
  { name: 'low', conv: 0.01, dayShare: 0.6, minutes: 30 },
  { name: 'mid', conv: 0.03, dayShare: 0.5, minutes: 60 },
  { name: 'high', conv: 0.06, dayShare: 0.4, minutes: 120 },
];
function month(users, m) {
  const payers = users * m.conv;
  const day = payers * m.dayShare, unl = payers * (1 - m.dayShare);
  const gross = day * A.prices.day + unl * A.prices.unlimited;
  const fees = day * (A.prices.day * A.stripePct + A.stripeFixed) + unl * (A.prices.unlimited * A.stripePct + A.stripeFixed);
  const freeMin = users * 5 * 8;          // 5 free minutes on ~8 days a month
  const paidMin = unl * m.minutes * 4 + day * m.minutes;
  const minutes = freeMin + paidMin;
  const gb = (minutes * A.tilesPerMin * A.tileKB) / 1e6;
  const upstreamTiles = minutes * A.tilesPerMin * (1 - A.cacheHitRate);
  const servers = (A.selfHostedTiles ? Math.ceil(upstreamTiles / 2_000_000) * A.overpassServerMonth : 0) + A.geocoderMonth * Math.ceil(users / 200_000) + A.dbMonth * Math.ceil(users / 50_000) + A.appMonth * Math.ceil(users / 100_000);
  const bandwidth = A.selfHostedTiles ? gb * A.egressPerGB : 0, storage = A.selfHostedTiles ? (gb * (1 - A.cacheHitRate)) * A.storageGBMonth : 0;
  const infra = servers + bandwidth + storage;
  const net = gross - fees;
  return { users, mix: m.name, payers: Math.round(payers), gross, fees, infra, profit: net - infra, margin: gross ? (net - infra) / gross : 0, gb, costPerHour: minutes ? (infra / minutes) * 60 : 0 };
}
const fmt = (n) => (Math.abs(n) >= 1000 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`);
console.log('ESTIMATE ONLY — assumptions in scripts/cost-model.mjs, not measurements.');
console.log('"users" = monthly active users; "payers" = new purchases that month (Unlimited is one-time, so this assumes a steady flow of new buyers).\n');
console.log('users     mix   payers  revenue    fees     infra    profit    margin  cost/driving-hour');
for (const u of scenarios) for (const m of mixes) {
  const r = month(u, m);
  console.log(`${String(u).padEnd(9)} ${m.name.padEnd(5)} ${String(r.payers).padEnd(7)} ${fmt(r.gross).padEnd(10)} ${fmt(r.fees).padEnd(8)} ${fmt(r.infra).padEnd(8)} ${fmt(r.profit).padEnd(9)} ${(r.margin * 100).toFixed(0).padStart(4)}%   ${fmt(r.costPerHour)}`);
}
// Lifetime servicing cost of one Unlimited customer at `minutes` per week for N years.
const lifetime = (minPerWeek, years) => { const min = minPerWeek * 52 * years; return (A.selfHostedTiles ? (min * A.tilesPerMin * A.tileKB / 1e6) * (A.egressPerGB + A.storageGBMonth * 0.1) : 0) + min * 0.0004; };
console.log(`\nUnlimited customer, 2 h/week for 5 years: ≈ ${fmt(lifetime(120, 5))} variable cost vs ${fmt(A.prices.unlimited * (1 - A.stripePct) - A.stripeFixed)} net revenue.`);
console.log('Day Pass net after Stripe fees: ' + fmt(A.prices.day * (1 - A.stripePct) - A.stripeFixed) + ` (${(((A.prices.day * A.stripePct + A.stripeFixed) / A.prices.day) * 100).toFixed(0)}% goes to fees).`);
console.log('Risk flags: per-transaction fees dominate the $1.99 pass.');
console.log(A.selfHostedTiles
  ? 'Tiles: modelled as self-hosted (servers, storage and bandwidth included above).'
  : 'Tiles: public OpenFreeMap, $0 here, but it has no uptime guarantee. Search uses Photon: its public demo is meant for very occasional searches (komoot README), so this model assumes you self-host it ($80/month) once players arrive.');
