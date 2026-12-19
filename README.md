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
- **Roads and buildings:** OpenFreeMap vector tiles (OpenMapTiles schema, built from OpenStreetMap). One zoom-14 download is cut into sixteen game tiles of about 600 m, parsed in the browser and stitched across tile edges, so a city loads in a few seconds from a CDN with no server of ours. These tiles carry no lane counts, speed limits, traffic signals or trees, so the game infers lanes from the road class and does not draw signals. The older Overpass path is still there behind `?source=overpass` or `VITE_TILE_API` (with `npm run server` as the shared cache), but the public Overpass mirrors proved unreliable in testing and are no longer the default.
- **Elevation:** AWS Terrain Tiles (Terrarium), read at zoom 11 with cubic smoothing, because the zoom-14 pixels are too noisy in cities (they measure rooftops and trees). Sea floor is clamped to sea level except in listed below-sea-level regions. The ground mesh is levelled to the roads and the physics drives on the same surface; water is drawn flat, with the bed dipping below it.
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

- **Real cities were tested without a graphics card.** The build container cannot reach the map servers, so real places were checked two ways: the `live-check` GitHub workflow runs the real UI against the live servers on GitHub's machines (results are in the Actions tab), and `FIXTURES=<dir> node tests/live.mjs` replays real tiles saved by `scripts/fetch-fixtures.mjs`. Both use software rendering, so frame rates and phone behaviour are untested.
- Searching a town by name can drop the pin at the middle of its administrative area, which may be off the roads (Hallstatt landed in the mountains). The game then says that no road was found nearby and does not guess.
- Stripe and Supabase have not been connected, because no keys were available. Checkout stays disabled, and the app says so.
- The admin page is at `/admin` on the server. It asks for `ADMIN_TOKEN` and shows revenue, purchases and tile-cache stats. Usage analytics (users, sessions, distance) are not implemented, because no analytics store is configured.
- Frame rates were measured under software rendering only (about 10 fps). This is not a benchmark for a real device.
- Satellite imagery is turned off, because free imagery sources don't allow this use.
- The main bundle is large. MapLibre could be lazy-loaded to make the first load smaller.

## Cost estimate

`npm run cost` prints an **estimate based on assumptions, not on measurements**, for 1k, 10k, 100k and 1M monthly users. Key points:

- Map tiles come from OpenFreeMap's public CDN: no request limit and commercial use allowed, but no uptime guarantee (a paid plan with an SLA is quoted by their team and is not in the numbers). The model assumes a self-hosted Photon for search ($80 a month), because Photon's public demo is meant for very occasional use.
- Stripe fees take about 18% of a $1.99 Day Pass.
- At about 1k users with few buyers, fixed costs (about $125 a month as assumed: search server, database, API server) can exceed revenue. At 1M users the model gives about $1,100 a month. The tile line is $0 only while the free CDN keeps working.
- Keep `PAID_SALES_ENABLED=false` until real cache hit rates have been measured.

## Layout

`src/geo` maps and data · `src/world` world building, streaming, spawn, traffic · `src/sim` car physics · `src/render` Three.js stage, car models, cameras · `src/ui` app interface · `server/` API, Stripe, tile cache · `supabase/` schema · `tests/` all tests.
