# CitySpawn

Drive a car through any real place on Earth in the browser. Search or drop a pin anywhere, pick a car, then press **Spawn Here**. The streets, buildings, parks, water, bridges and tunnels around you are generated on the fly from OpenStreetMap data, and more loads as you drive. No city is hand-made or on a whitelist.

> Scenery is reconstructed from map data. It is not a photo of the place. Coverage and detail depend on what OpenStreetMap has for each area.

## Run it

```bash
npm install
npm run dev          # http://localhost:5173  (game; uses public data mirrors directly)
npm run server       # http://localhost:8787  (optional: tile cache, payments, allowance sync)
```

You can open `http://localhost:5173/?track=dev` to use a synthetic offline test track. It has a grid, a oneway street, a roundabout and a bridge, and it needs no network.

| Command | What it does |
|---|---|
| `npm run typecheck` | `tsc -p .` |
| `npm test` | Unit tests (physics, geo, road graph, spawn, streaming) |
| `npm run test:server` | Server tests (catalog, Stripe webhook handling, entitlements, allowance, tile cache) |
| `npm run build` | Production build in `dist/` |
| `npm run test:e2e` | Headless Chrome checks on desktop and phone viewports. Needs `npm run build` first and Chrome at `/usr/bin/google-chrome` (or set `CHROME`). |
| `npm run cost` | Prints the cost and revenue estimate |
| `npm run check` | Runs all of the above |

## Setup for accounts and payments (optional)

Guests can play without an account. The free 5 minutes per day are tracked locally and reset at **00:00 UTC**.

1. Copy `.env.example` to `.env`.
2. Supabase: create a project, run `supabase/schema.sql`, then fill in the `SUPABASE_*` and `VITE_SUPABASE_*` values.
3. Stripe in **test mode**: create the five prices (Day Pass $1.99, Unlimited $24.99, cars $1.99, $2.99 and $3.99). Put the `price_…` IDs into `.env`. Then forward webhooks with `stripe listen --forward-to localhost:8787/api/stripe/webhook`.
4. Checkout only turns on when all keys are set, the key is a test key, and `PAID_SALES_ENABLED=true`. Live keys (`sk_live_`) are refused. The client never grants anything because of a redirect. It waits until the server has processed a signed webhook.

## How the world is built

- **Search:** Photon geocoder (komoot) in development. For production, set `VITE_GEOCODER` to a self-hosted Photon. Search also accepts coordinates in decimal or DMS form. Your location is only requested when you press "Near me".
- **Roads and buildings:** Overpass API, fetched in z16 tiles (about 600 m). Results are kept in an IndexedDB cache for up to 30 days and at most 300 tiles. Requests run at most 2 at a time, with backoff and rotation across mirrors. In production, use `npm run server`. It provides a shared, deduplicated disk cache at `/api/tiles/z/x/y.json`, so each tile is fetched from Overpass once for all players.
- **Elevation:** AWS Terrain Tiles (Terrarium).
- **Explore map:** MapLibre globe with OpenFreeMap styles.
- **Road graph:** roads connect only where they share an OSM node. It handles oneway roads, roundabouts, private access, bridges and tunnels (each stays on its own level), and left- or right-hand traffic by country.
- **Streaming:** tiles within 650 m plus a look-ahead are kept loaded, and tiles beyond 1150 m are unloaded. At most one chunk is built per frame. The car slows down safely before reaching a tile that hasn't loaded yet. A floating origin keeps precision stable over long drives.
- Attribution: "© OpenStreetMap contributors" is always shown and links to https://www.openstreetmap.org/copyright.

## What was verified (2026-12-18, in a Linux build container)

- `tsc`: no errors.
- Unit tests: **30/30** pass.
  - Covered: 0–100 km/h in 6.8–7.4 s; 100–0 km/h in 41–44 m; steering ramps; same result at 30, 60 and 120 Hz; swept collisions and glancing slides; a 2.5 km drive with no lost contact; a bridge kept separate from the road under it; roads joining only at shared nodes; oneway routing through 3 or more junctions with reroute; spawning in the correct lane; unloading removes colliders.
- Server tests: **14/14** pass.
  - Covered: rejects bad, stale or tampered signatures; ignores duplicate and out-of-order webhooks; a refund removes only the refunded item; the Day Pass expires after 24 h; live-mode events are rejected; each allowance report is capped.
- Browser checks: **20/20** pass in headless Chrome (SwiftShader), on desktop, phone portrait and phone landscape, **using the synthetic test track only**.
- `vite build` succeeds. It warns that the main chunk is over 1.5 MB.

## Known limitations and blockers

- **No real city has been tested yet.** The build container could not reach Overpass, Photon or OpenFreeMap (the proxy blocked them). The live data path has unit tests on OSM-format data, but it has not been run against a real place. Run it on your own machine to try real cities.
- Stripe and Supabase have not been connected, because no keys were available. Checkout stays disabled, and the app says so.
- The admin page is at `/admin` on the server. It asks for `ADMIN_TOKEN` and shows revenue, purchases and tile-cache stats. Usage analytics (users, sessions, distance) are not implemented, because no analytics store is configured.
- Frame rates were measured under software rendering only (about 10 fps). This is not a benchmark for a real device.
- Satellite imagery is turned off, because free imagery sources don't allow this use.
- The main bundle is large. MapLibre could be lazy-loaded to make the first load smaller.

## Cost estimate

`npm run cost` prints an **estimate based on assumptions, not on measurements**, for 1k, 10k, 100k and 1M monthly users. Key points:

- The shared tile cache plus a self-hosted Overpass and Photon keep the data cost per driving hour in cents.
- Stripe fees take about 18% of a $1.99 Day Pass.
- At about 1k users, fixed hosting costs (roughly $245 a month as assumed) can exceed revenue.
- Keep `PAID_SALES_ENABLED=false` until real cache hit rates have been measured.

## Layout

`src/geo` maps and data · `src/world` world building, streaming, spawn, traffic · `src/sim` car physics · `src/render` Three.js stage, car models, cameras · `src/ui` app interface · `server/` API, Stripe, tile cache · `supabase/` schema · `tests/` all tests.
