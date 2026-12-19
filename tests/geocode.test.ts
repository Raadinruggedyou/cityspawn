// Searching a town by name should drop the pin in the town, not at the middle of its administrative area.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { search } from '../src/geo/geocode';

const feat = (name: string, key: string, value: string, lon: number, lat: number, extra: Record<string, unknown> = {}) => ({
  geometry: { coordinates: [lon, lat] },
  properties: { name, osm_key: key, osm_value: value, osm_type: key === 'boundary' ? 'R' : 'N', osm_id: Math.round(lon * 1000), countrycode: 'AT', country: 'Austria', ...extra },
});
const area = feat('Hallstatt', 'boundary', 'administrative', 13.62, 47.53, { extent: [13.5, 47.6, 13.8, 47.45] }); // its middle is on a mountain
const village = feat('Hallstatt', 'place', 'village', 13.6493, 47.5622);
const far = feat('Hallstatt', 'place', 'village', 11.0, 48.0); // same name, other end of the country

function stub(replies: Record<string, unknown[]>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
    calls.push(String(url));
    const tagged = new URL(String(url)).searchParams.get('osm_tag') === 'place';
    return { ok: true, status: 200, json: async () => ({ features: tagged ? replies.place : replies.plain }) };
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('town search', () => {
  it('puts the settlement point ahead of the area whose middle is off the roads', async () => {
    const calls = stub({ plain: [area], place: [far, village] });
    const { places } = await search('Hallstatt');
    expect(calls.length).toBe(2);
    expect(places[0].lat).toBeCloseTo(47.5622, 4);
    expect(places[0].lon).toBeCloseTo(13.6493, 4);
    expect(places.length).toBe(2); // the area stays as the second choice
  });
  it('uses a settlement already in the list without asking again', async () => {
    const calls = stub({ plain: [area, village], place: [] });
    const { places } = await search('Hallstatt');
    expect(calls.length).toBe(1);
    expect(places[0].lat).toBeCloseTo(47.5622, 4);
    expect(places.length).toBe(2);
  });
  it('keeps Photon\'s order when there is no matching settlement inside the area', async () => {
    stub({ plain: [area], place: [far] });
    const { places } = await search('Hallstatt');
    expect(places[0].lat).toBeCloseTo(47.53, 4);
  });
  it('does not ask twice for an ordinary result such as a street or a museum', async () => {
    const calls = stub({ plain: [feat('Hallstatt Museum', 'tourism', 'museum', 13.646, 47.561)], place: [village] });
    const { places } = await search('Hallstatt Museum');
    expect(calls.length).toBe(1);
    expect(places[0].name).toBe('Hallstatt Museum');
  });
});
