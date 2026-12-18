// node server/server.mjs — serves /api on PORT (default 8787). Reads .env if present.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { makeApp, config } from './app.mjs';
import { MemoryStore, SupabaseStore } from './grants.mjs';
import { TileCache } from './tiles.mjs';

if (existsSync('.env')) for (const line of readFileSync('.env', 'utf8').split('\n')) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2]; }
const env = process.env;
const store = env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY ? new SupabaseStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY) : new MemoryStore();
// The tile cache reuses the client's own normaliser and query (Node 22.18+ runs .ts by stripping types).
let tiles = null;
try {
  const osm = await import('../src/geo/osm.ts'), proj = await import('../src/geo/proj.ts');
  tiles = new TileCache({ normalize: osm.normalize, query: osm.overpassQuery, bounds: proj.tileBounds, dir: env.TILE_CACHE_DIR ?? '.tile-cache', upstream: env.OVERPASS_URL ?? 'https://overpass-api.de/api/interpreter' });
} catch (e) { console.warn('Tile cache disabled:', e.message); }
const handle = makeApp({ env, store, tiles });
http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => handle(req, res, Buffer.concat(chunks).toString('utf8')));
}).listen(Number(env.PORT ?? 8787), () => {
  const c = config(env);
  console.log(`CitySpawn API on :${env.PORT ?? 8787} · store=${store.constructor.name} · checkout ${c.checkoutEnabled ? 'enabled (test mode)' : 'off: ' + c.checkoutReason}`);
});
