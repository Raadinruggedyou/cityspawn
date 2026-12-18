// CI only: downloads a few real vector tiles (OpenFreeMap, OpenMapTiles schema)
// so the data pipeline can be developed and unit-tested against real places.
// Data © OpenStreetMap contributors (ODbL), schema © OpenMapTiles (CC-BY).
import { mkdirSync, writeFileSync } from 'node:fs';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const PLACES = {
  washington: [38.9097, -77.0434], london: [51.5101, -0.134], tokyo: [35.6595, 139.7005], monaco: [43.7392, 7.4277],
  paris: [48.8738, 2.295], sydney: [-33.8613, 151.2106], cairo: [30.0444, 31.2357], hallstatt: [47.5622, 13.6493],
  saopaulo: [-23.5614, -46.6559], rural: [46.264, 102.775], ocean: [35.0, -40.0], amsterdam: [52.3731, 4.8926],
  sanfrancisco: [37.8021, -122.4187], newyork: [40.758, -73.9855], tehran: [35.6892, 51.389],
};
const Z = 14, n = 2 ** Z;
const out = 'tests/live-results'; mkdirSync(out, { recursive: true });
const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
writeFileSync(`${out}/tilejson.json`, JSON.stringify(tj, null, 1));
const template = tj.tiles[0];
console.log('template', template, 'maxzoom', tj.maxzoom);
const index = {}, summary = {};
for (const [name, [lat, lon]] of Object.entries(PLACES)) {
  const fx = ((lon + 180) / 360) * n, fy = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  // The pin's tile plus the three neighbours on the pin's side: what a first drive needs.
  const dx = fx - x0 < 0.5 ? -1 : 1, dy = fy - y0 < 0.5 ? -1 : 1;
  index[name] = { lat, lon, tiles: [] };
  for (const [ax, ay] of [[0, 0], [dx, 0], [0, dy], [dx, dy]]) {
    const x = x0 + ax, y = y0 + ay;
    const url = template.replace('{z}', Z).replace('{x}', x).replace('{y}', y);
    const t0 = Date.now();
    const r = await fetch(url);
    const buf = new Uint8Array(await r.arrayBuffer());
    const key = `${Z}/${x}/${y}`;
    index[name].tiles.push({ key, status: r.status, bytes: buf.length, ms: Date.now() - t0, encoding: r.headers.get('content-encoding'), cors: r.headers.get('access-control-allow-origin'), cache: r.headers.get('cache-control') });
    if (!r.ok || !buf.length) continue;
    mkdirSync(`${out}/omt/${Z}/${x}`, { recursive: true });
    writeFileSync(`${out}/omt/${Z}/${x}/${y}.pbf`, buf);
    if (ax || ay) continue;
    // Schema as actually served: layers, counts, attribute keys with sample values.
    const vt = new VectorTile(new PbfReader(buf));
    const s = (summary[name] = {});
    for (const [ln, layer] of Object.entries(vt.layers)) {
      const keys = {}; const types = {};
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        types[f.type] = (types[f.type] ?? 0) + 1;
        for (const [k, v] of Object.entries(f.properties)) { const e = (keys[k] ??= {}); if (Object.keys(e).length < 14 || e[v] !== undefined) e[v] = (e[v] ?? 0) + 1; }
      }
      s[ln] = { features: layer.length, extent: layer.extent, types, keys };
    }
  }
  console.log(name, JSON.stringify(index[name].tiles.map((t) => `${t.key}:${t.status}:${t.bytes}b:${t.ms}ms`)));
}
writeFileSync(`${out}/index.json`, JSON.stringify(index, null, 1));
writeFileSync(`${out}/summary.json`, JSON.stringify(summary, null, 1));
