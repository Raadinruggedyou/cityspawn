// Local metric frame built on Web Mercator with a fixed session scale factor.
// East is +X, north is -Z, Y is up. Mercator keeps chunks built at different
// times seamless; the floating origin only ever translates.
const R = 6378137;
const D2R = Math.PI / 180;

export interface LatLon { lat: number; lon: number }

export function mercX(lon: number) { return R * lon * D2R; }
export function mercY(lat: number) {
  const c = Math.max(-85.05, Math.min(85.05, lat));
  return R * Math.log(Math.tan(Math.PI / 4 + (c * D2R) / 2));
}
export function invMercX(x: number) { return x / R / D2R; }
export function invMercY(y: number) { return (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / D2R; }

export class Frame {
  readonly k: number; // metres per mercator metre, fixed for the session
  ox: number; oy: number; // mercator origin
  constructor(origin: LatLon) {
    this.k = Math.cos(origin.lat * D2R);
    this.ox = mercX(origin.lon);
    this.oy = mercY(origin.lat);
  }
  toLocal(lat: number, lon: number): [number, number] {
    return [(mercX(lon) - this.ox) * this.k, -(mercY(lat) - this.oy) * this.k];
  }
  toLatLon(x: number, z: number): LatLon {
    return { lat: invMercY(this.oy - z / this.k), lon: invMercX(this.ox + x / this.k) };
  }
  /** Shift the origin by a local offset (floating origin). Returns the delta applied. */
  shift(dx: number, dz: number) {
    this.ox += dx / this.k;
    this.oy -= dz / this.k;
    return { dx, dz };
  }
}

// Slippy tile maths
export function lonToTileX(lon: number, z: number) { return Math.floor(((lon + 180) / 360) * 2 ** z); }
export function latToTileY(lat: number, z: number) {
  const r = lat * D2R;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}
export function tileBounds(x: number, y: number, z: number) {
  const n = 2 ** z;
  const w = (x / n) * 360 - 180, e = ((x + 1) / n) * 360 - 180;
  const lat = (t: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * t) / n))) / D2R;
  return { s: lat(y + 1), w, n: lat(y), e };
}
export function haversine(a: LatLon, b: LatLon) {
  const dLat = (b.lat - a.lat) * D2R, dLon = (b.lon - a.lon) * D2R;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008 * Math.asin(Math.sqrt(h));
}

/** Parse "48.85, 2.35", "48.85 2.35" or "48°51'N 2°21'E". */
export function parseCoordinates(q: string): LatLon | null {
  const s = q.trim();
  const dec = s.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (dec) {
    const lat = +dec[1], lon = +dec[2];
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
  }
  const dms = /(\d+(?:\.\d+)?)°\s*(?:(\d+(?:\.\d+)?)['′]\s*)?(?:(\d+(?:\.\d+)?)["″]\s*)?([NSEW])/gi;
  const parts = [...s.matchAll(dms)];
  if (parts.length === 2) {
    const v = parts.map((m) => {
      let d = +m[1] + (+(m[2] || 0)) / 60 + (+(m[3] || 0)) / 3600;
      if (/[SW]/i.test(m[4])) d = -d;
      return { d, axis: /[NS]/i.test(m[4]) ? 'lat' : 'lon' };
    });
    const lat = v.find((p) => p.axis === 'lat')?.d, lon = v.find((p) => p.axis === 'lon')?.d;
    if (lat !== undefined && lon !== undefined) return { lat, lon };
  }
  return null;
}
