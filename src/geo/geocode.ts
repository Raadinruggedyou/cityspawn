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
  return { seq: my, places: (j.features ?? []).map(toPlace) };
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
