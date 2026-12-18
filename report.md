# Live checks (real map servers)

Run started 2026-12-18T15:38:24.528Z. Headless Chrome with software rendering, so frame rates are not device performance.

**27 of 32 checks passed** across 4 places.

## Services (measured from the page, so CORS is included)

- https://overpass-api.de/api/interpreter: FAILED AbortError: signal is aborted without reason in 30001 ms
- https://overpass.private.coffee/api/interpreter: HTTP 200 in 861 ms, 1 kB
- https://maps.mail.ru/osm/tools/overpass/api/interpreter: HTTP 504 in 1001 ms, 1 kB
- https://overpass.openstreetmap.fr/api/interpreter: FAILED TypeError: Failed to fetch in 535 ms
- https://overpass.osm.jp/api/interpreter: FAILED TypeError: Failed to fetch in 1123 ms
- photon search: HTTP 200 in 473 ms
- photon reverse: HTTP 200 in 133 ms
- terrain tile: HTTP 200 in 877 ms, 55 kB
- openfreemap style: HTTP 200 in 92 ms, 43 kB

## Places

### washington: "Dupont Circle, Washington"

- PASS search returns a result: Dupont Circle Dupont Circle, Washington, District of Columbia, United States US
- FAIL pin resolves to a drivable road: Map data couldn’t load (map servers are not answering). The free public map servers get busy; Retry usually works. in 87.2 s, after 3 retry
- timings: {"searchMs":844,"readyMs":87187}
- panel: Street | — | Country | US | Local time | ≈ 10:32 (solar) | Driving side | Right | Vehicle | Starter Coupe | Starting direction | — | Environment | Generated from OpenStreetMap · reconstructed scenery

### london: "Piccadilly Circus, London"

- PASS search returns a result: Piccadilly Circus Covent Garden, London, England, United Kingdom GB
- PASS pin resolves to a drivable road: Ready to drive. in 16.7 s
- PASS country detected: GB (expected GB)
- PASS driving side: Left
- PASS car spawns on a road at rest: Coventry Street, height 19.8 m
- PASS accelerates and moves under keyboard control: 26.1 km/h, moved 9 m
- FAIL neighbourhood streams in: 6/13 tiles ready, 4 failed, 49 requests, 3.1 MB, avg build 109 ms
- PASS has real geometry: 9673 road pieces, 22925 walls, 1668 junction nodes
- PASS R recovers onto a road: Coventry Street
- PASS no script errors
- timings: {"searchMs":1339,"readyMs":16705,"spawnMs":699,"neighbourhoodMs":75408}
- panel: Street | Coventry Street | Country | GB | Local time | ≈ 15:40 (solar) | Driving side | Left | Vehicle | Starter Coupe | Starting direction | East ↑ | Environment | Generated from OpenStreetMap · reconstructed scenery

### tokyo: "35.65950, 139.70050" (Shibuya, by coordinates)

- PASS search returns a result: 35.65950, 139.70050 Coordinates
- PASS pin resolves to a drivable road: Ready to drive. in 63.7 s
- PASS country detected: JP (expected JP)
- PASS driving side: Left
- PASS car spawns on a road at rest: 渋谷センター街, height 0 m
- PASS accelerates and moves under keyboard control: 26.4 km/h, moved 8 m
- FAIL neighbourhood streams in: 6/9 tiles ready, 3 failed, 35 requests, 3.1 MB, avg build 119 ms
- PASS has real geometry: 16082 road pieces, 23987 walls, 2087 junction nodes
- PASS R recovers onto a road: 旧大山街道
- PASS no script errors
- timings: {"searchMs":317,"readyMs":63740,"spawnMs":1636,"neighbourhoodMs":67504}
- panel: Street | 道玄坂 | Country | JP | Local time | ≈ 01:02 (solar) | Driving side | Left | Vehicle | Starter Coupe | Starting direction | East ↑ | Environment | Generated from OpenStreetMap · reconstructed scenery

### monaco: "Casino de Monte-Carlo"

- PASS search returns a result: Monte-Carlo Casino and Opera House Casino Square, Monaco City, Monaco, Monaco MC
- PASS pin resolves to a drivable road: Ready to drive. in 65.8 s
- PASS country detected: MC (expected MC)
- PASS driving side: Right
- PASS car spawns on a road at rest: Unnamed road, height 51.7 m
- PASS accelerates and moves under keyboard control: 26 km/h, moved 9 m
- FAIL neighbourhood streams in: 7/11 tiles ready, 1 failed, 32 requests, 1.5 MB, avg build 55 ms
- PASS has real geometry: 8957 road pieces, 10063 walls, 1887 junction nodes
- FAIL R recovers onto a road: Avenue des Spélugues
- PASS no script errors
- timings: {"searchMs":841,"readyMs":65761,"spawnMs":980,"neighbourhoodMs":75075}
- panel: Street | — | Country | MC | Local time | ≈ 16:16 (solar) | Driving side | Right | Vehicle | Starter Coupe | Starting direction | North ↑ | Environment | Generated from OpenStreetMap · reconstructed scenery
