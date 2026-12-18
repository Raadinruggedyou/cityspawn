# STATUS (2026-12-18)

- Last passing: typecheck, 30 unit, 14 server, build, 20 browser checks (synthetic track). Repo: github.com/Raadinruggedyou/cityspawn (main = source, gh-pages = build). Pages needs enabling in repo settings.
- Blocker: the build container cannot reach Overpass, Photon or OpenFreeMap, so no real city has been driven yet. Stripe and Supabase keys are not set, so checkout is off.
- Next action: run `npm install && npm run dev` on a machine with internet, search for a few real places (dense old town, US grid, motorway, mountain road, left-hand-traffic country), and fix whatever the live data shows. Then add Stripe test keys and do one test purchase.
