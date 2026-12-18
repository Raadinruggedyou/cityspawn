# Test fixtures

`omt/14/<x>/<y>.pbf` are real vector tiles (OpenMapTiles schema) downloaded from
OpenFreeMap by `scripts/fetch-fixtures.mjs`, kept here so the map reader is tested
against real-world data without a network:

- 8812–8813 / 5724–5725: Hallstatt, Austria (mountain village, lake, tunnels), a 2 × 2 block for tile-edge tests
- 8529–8530 / 5974: Monaco (dense, steep, tunnels, roundabouts, sea)
- 12869 / 5811: rural Mongolia (sparse)
- 6371 / 6489: mid-Atlantic (open sea)

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).
Tile schema © [OpenMapTiles](https://openmaptiles.org/) (CC-BY). Tiles served by [OpenFreeMap](https://openfreemap.org).
