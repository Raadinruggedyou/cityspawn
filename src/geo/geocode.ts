// Replaceable place search. Development default: Photon (komoot), which allows
// type-ahead use within fair limits. Production should point VITE_GEOCODER at
// a self-hosted Photon instance. Coordinates are parsed locally.
import { parseCoordinates } from './proj';

export interface Place { id: string; name: string; detail: string; country: string; countryCode: string; lat: number; lon: number; kind: string; extent?: [number, number, number, number] }

const BASE: string = (import.meta as any).env?.VITE_GEOCODER ?? 'https://photon.komoot.io';
let seq = 0;
let ctrl: AbortController | null = null;

export async function search(q: string, near?: { lat: number; lon: number }): Promise<{ seq: number; places: Place[] }> {
  const my = ++seq;
  ctrl?.abort();
  const coord = parseCoordinates(q);
  if (coord) return { seq: my, places: [{ id: `c:${coord.lat},${coord.lon}`, name: `${coord.lat.toFixed(5)}, ${coord.lon.toFixed(5)}`, detail: 'Coordinates', country: '', countryCode: '', ...coord, kind: 'coordinate' }] };
  if (q.trim().length < 3) return { seq: my, places: [] };
  ctrl = new AbortController();
  const u = new URL(`${BASE}/api/`);
  u.searchParams.set('q', q); u.searchParams.set('limit', '7');
  const lang = (navigator.language || 'en').slice(0, 2);
  if (['en', 'de', 'fr'].includes(lang)) u.searchParams.set('lang', lang);
  if (near) { u.searchParams.set('lat', String(near.lat)); u.searchParams.set('lon', String(near.lon)); }
  const r = await fetch(u, { signal: ctrl.signal });
  if (!r.ok) throw new Error(`search ${r.status}`);
  const j = await r.json();
  const feats: any[] = j.features ?? [];
  let places: Place[] = feats.map(toPlace);
  // A town searched by name often comes back as its administrative area, whose middle can lie on a mountain or in fields.
  // When Photon also knows the settlement's own point, put that first so the pin lands in the town.
  const top = feats[0]?.properties;
  if (top?.osm_key === 'boundary' && Array.isArray(top.extent)) {
    const own = await settlementOf(top, feats, u, ctrl.signal).catch((e) => { if (e?.name === 'AbortError') throw e; return null; });
    if (own) { const first = toPlace(own); places = [first, ...places.filter((p) => p.id !== first.id)]; }
  }
  return { seq: my, places };
}

const SETTLEMENTS = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'quarter', 'neighbourhood', 'borough', 'municipality', 'island', 'islet', 'locality']);
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
async function settlementOf(top: any, feats: any[], u: URL, signal: AbortSignal): Promise<any | null> {
  const [w, n, e, s] = top.extent as [number, number, number, number];
  const m = 0.02; // a little slack around the area's box
  const fits = (f: any) => {
    const p = f.properties ?? {}, [lon, lat] = f.geometry?.coordinates ?? [];
    return p.osm_key === 'place' && SETTLEMENTS.has(p.osm_value) && fold(p.name ?? '') === fold(top.name ?? '') && (p.countrycode ?? '') === (top.countrycode ?? '') && lon >= w - m && lon <= e + m && lat >= s - m && lat <= n + m;
  };
  const here = feats.find(fits);
  if (here) return here;
  const u2 = new URL(u); u2.searchParams.set('osm_tag', 'place'); u2.searchParams.set('limit', '5');
  const r = await fetch(u2, { signal });
  if (!r.ok) return null;
  return ((await r.json()).features ?? []).find(fits) ?? null;
}
export function isLatest(s: number) { return s === seq; }

export async function reverse(lat: number, lon: number): Promise<Place | null> {
  try {
    const r = await fetch(`${BASE}/reverse?lat=${lat}&lon=${lon}`);
    if (!r.ok) return null;
    const f = (await r.json()).features?.[0];
    return f ? toPlace(f) : null;
  } catch { return null; }
}

function toPlace(f: any): Place {
  const p = f.properties ?? {};
  const [lon, lat] = f.geometry.coordinates;
  const name = p.name ?? [p.street, p.housenumber].filter(Boolean).join(' ') ?? 'Unnamed place';
  const street = p.street ? [p.housenumber, p.street].filter(Boolean).join(' ') : '';
  const detail = [street !== name ? street : '', p.district, p.city !== name ? p.city : '', p.state, p.country].filter(Boolean).join(', ');
  return { id: `${p.osm_type}${p.osm_id}`, name: name || street || 'Unnamed place', detail, country: p.country ?? '', countryCode: (p.countrycode ?? '').toUpperCase(), lat, lon, kind: p.osm_value ?? p.type ?? '', extent: p.extent };
}
