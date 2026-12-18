// Normalise raw Overpass JSON into a compact, frame-independent tile model.
// Node IDs are preserved so roads join only at shared navigable nodes.

export type LL = [number, number]; // [lat, lon]

export interface Road {
  id: number; nodes: number[]; highway: string; name: string; ref: string;
  oneway: -1 | 0 | 1; lanes: number; width: number; layer: number;
  bridge: boolean; tunnel: boolean; drivable: boolean; routable: boolean;
  roundabout: boolean; maxspeed: number; sidewalk: boolean; surface: string;
  /** Roundabout recognised from its shape (vector tiles carry no junction tag); its direction follows the driving side. */
  inferredRing?: boolean;
}
export interface Building {
  id: number; ring: LL[]; height: number; minHeight: number; levels: number;
  roof: string; kind: string; name: string; landmark: boolean; heightSource: 'tag' | 'levels' | 'default';
  colour?: string;
}
export interface Area { id: number; kind: AreaKind; ring: LL[]; holes: LL[][]; sea?: boolean }
export type AreaKind = 'park' | 'grass' | 'wood' | 'water' | 'sand' | 'parking' | 'farmland' | 'pedestrian' | 'paved';
export interface Line { id: number; kind: 'river' | 'stream' | 'canal'; nodes: LL[]; width: number }
export interface Point { id: number; kind: string; lat: number; lon: number; name?: string; dir?: number }

export interface TileData {
  key: string; fetchedAt: string; source: string;
  nodes: Record<number, LL>;
  roads: Road[]; buildings: Building[]; areas: Area[]; lines: Line[]; points: Point[];
  country?: string;
  /** Nothing is mapped here at all (open desert, ice). */
  empty?: boolean;
  /** Share of this tile under building footprints (0..1), when the source knows it. */
  cover?: number;
}

const DRIVABLE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'road', 'track']);
const RENDER_ONLY = new Set(['pedestrian']);
export const ROAD_RANK: Record<string, number> = { motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5, motorway_link: 5, trunk_link: 5, primary_link: 5, secondary_link: 4, tertiary_link: 4, unclassified: 3, residential: 3, living_street: 2, road: 2, service: 1, track: 1, pedestrian: 0 };

const DEFAULT_LANES: Record<string, number> = { motorway: 3, trunk: 2, primary: 2, secondary: 2, tertiary: 2, unclassified: 2, residential: 2, living_street: 1, service: 1, track: 1, road: 2, pedestrian: 1, motorway_link: 1, trunk_link: 1, primary_link: 1, secondary_link: 1, tertiary_link: 1 };

function num(v: string | undefined, d = NaN) {
  if (!v) return d;
  const m = v.match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : d;
}
function speed(v: string | undefined) {
  if (!v) return NaN;
  const n = num(v);
  return /mph/.test(v) ? n * 1.609 : n;
}

export function classifyRoad(id: number, nodes: number[], t: Record<string, string>): Road | null {
  const hw = t.highway;
  if (!hw || !(DRIVABLE.has(hw) || RENDER_ONLY.has(hw))) return null;
  if (t.area === 'yes') return null;
  const access = t.motor_vehicle ?? t.vehicle ?? t.access ?? '';
  const blocked = /^(no|private|agricultural|forestry|delivery|customers|emergency)$/.test(access) || t.construction !== undefined;
  const roundabout = t.junction === 'roundabout' || t.junction === 'circular';
  let oneway: -1 | 0 | 1 = 0;
  if (t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true') oneway = 1;
  else if (t.oneway === '-1' || t.oneway === 'reverse') oneway = -1;
  else if (t.oneway !== 'no' && (roundabout || hw === 'motorway' || hw === 'motorway_link')) oneway = 1;
  let lanes = num(t.lanes);
  if (!(lanes > 0)) lanes = oneway && DEFAULT_LANES[hw] > 1 ? Math.max(1, DEFAULT_LANES[hw] - (hw === 'motorway' ? 0 : 1)) : DEFAULT_LANES[hw] ?? 2;
  lanes = Math.min(8, Math.max(1, Math.round(lanes)));
  const laneW = hw.startsWith('motorway') || hw.startsWith('trunk') ? 3.6 : hw === 'service' || hw === 'track' ? 2.8 : 3.2;
  let width = num(t.width);
  if (!(width > 2 && width < 40)) width = lanes * laneW + (hw === 'residential' && lanes >= 2 ? 1.2 : 0);
  if (lanes === 1 && !oneway && hw !== 'track' && hw !== 'service') width = Math.max(width, 5);
  const layer = Math.max(-5, Math.min(5, Math.round(num(t.layer, 0))));
  const service = t.service ?? '';
  const drivable = DRIVABLE.has(hw) && !blocked;
  return {
    id, nodes, highway: hw, name: t.name ?? t['name:en'] ?? '', ref: t.ref ?? '',
    oneway, lanes, width, layer,
    bridge: !!t.bridge && t.bridge !== 'no', tunnel: !!t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage',
    drivable, routable: drivable && !/^(driveway|parking_aisle|drive-through|emergency_access)$/.test(service) && hw !== 'track',
    roundabout, maxspeed: speed(t.maxspeed), surface: t.surface ?? '',
    sidewalk: t.sidewalk === 'no' || t.sidewalk === 'none' ? false : /both|left|right|yes|separate/.test(t.sidewalk ?? '') || /^(primary|secondary|tertiary|residential|living_street)$/.test(hw),
  };
}

function buildingHeight(t: Record<string, string>, id: number): { h: number; min: number; levels: number; src: Building['heightSource'] } {
  const levels = num(t['building:levels']);
  const min = num(t.min_height, NaN) || (num(t['building:min_level'], 0) * 3.2) || 0;
  const h = num(t.height);
  if (h > 1 && h < 900) return { h, min, levels: levels > 0 ? levels : Math.max(1, Math.round(h / 3.2)), src: 'tag' };
  if (levels > 0) return { h: levels * 3.2 + 1, min, levels, src: 'levels' };
  // Documented default: deterministic 2-4 storeys for houses, 3-6 elsewhere.
  const b = t.building;
  const r = ((id * 2654435761) >>> 0) / 4294967296;
  const small = /^(house|detached|semidetached_house|bungalow|garage|garages|shed|hut|cabin|roof|carport|kiosk)$/.test(b);
  const lv = small ? (b === 'garage' || b === 'shed' || b === 'roof' || b === 'carport' ? 1 : 1 + Math.floor(r * 2)) : 3 + Math.floor(r * 4);
  return { h: lv * 3.1 + (small ? 1.5 : 1), min, levels: lv, src: 'default' };
}

function areaKind(t: Record<string, string>): AreaKind | null {
  if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin') return 'water';
  if (t.leisure === 'park' || t.leisure === 'garden' || t.leisure === 'playground' || t.landuse === 'village_green' || t.landuse === 'recreation_ground' || t.leisure === 'golf_course' || t.landuse === 'cemetery') return 'park';
  if (t.leisure === 'pitch' || t.landuse === 'grass' || t.landuse === 'meadow' || t.natural === 'grassland' || t.natural === 'scrub' || t.natural === 'heath') return 'grass';
  if (t.landuse === 'forest' || t.natural === 'wood') return 'wood';
  if (t.natural === 'beach' || t.natural === 'sand') return 'sand';
  if (t.amenity === 'parking' && t.parking !== 'underground' && t.parking !== 'multi-storey') return 'parking';
  if (t.landuse === 'farmland' || t.landuse === 'orchard' || t.landuse === 'vineyard') return 'farmland';
  if (t.highway === 'pedestrian' && t.area === 'yes') return 'pedestrian';
  return null;
}

interface OverpassEl { type: 'node' | 'way' | 'relation'; id: number; lat?: number; lon?: number; nodes?: number[]; tags?: Record<string, string>; members?: { type: string; ref: number; role: string }[] }

export function normalize(json: { elements: OverpassEl[]; osm3s?: { timestamp_osm_base?: string } }, key: string, source = 'overpass'): TileData {
  const nodes: Record<number, LL> = {};
  const wayNodes = new Map<number, number[]>();
  for (const e of json.elements) {
    if (e.type === 'node' && e.lat !== undefined) nodes[e.id] = [e.lat, e.lon!];
    if (e.type === 'way' && e.nodes) wayNodes.set(e.id, e.nodes);
  }
  const ring = (ids: number[]) => ids.map((n) => nodes[n]).filter(Boolean) as LL[];
  const out: TileData = { key, fetchedAt: json.osm3s?.timestamp_osm_base ?? new Date().toISOString(), source, nodes: {}, roads: [], buildings: [], areas: [], lines: [], points: [] };
  const used = new Set<number>();
  for (const e of json.elements) {
    const t = e.tags;
    if (!t) continue;
    if (e.type === 'way' && e.nodes) {
      const road = classifyRoad(e.id, e.nodes.filter((n) => nodes[n]), t);
      if (road && road.nodes.length >= 2) { out.roads.push(road); road.nodes.forEach((n) => used.add(n)); continue; }
      if (t.building && t.building !== 'no' && e.nodes.length >= 4) {
        const r = ring(e.nodes);
        if (r.length >= 4) {
          const bh = buildingHeight(t, e.id);
          out.buildings.push({ id: e.id, ring: r, height: bh.h, minHeight: bh.min, levels: bh.levels, roof: t['roof:shape'] ?? '', kind: t.building, name: t.name ?? '', landmark: !!(t.wikidata || t.historic || t.tourism === 'attraction' || t.building === 'cathedral' || t.building === 'church' || t.building === 'mosque' || t.building === 'temple'), heightSource: bh.src });
        }
        continue;
      }
      const ak = areaKind(t);
      if (ak && e.nodes.length >= 4 && e.nodes[0] === e.nodes[e.nodes.length - 1]) { out.areas.push({ id: e.id, kind: ak, ring: ring(e.nodes), holes: [] }); continue; }
      if (t.waterway === 'river' || t.waterway === 'stream' || t.waterway === 'canal') {
        out.lines.push({ id: e.id, kind: t.waterway as Line['kind'], nodes: ring(e.nodes), width: num(t.width) || (t.waterway === 'river' ? 18 : t.waterway === 'canal' ? 10 : 3) });
      }
    } else if (e.type === 'relation' && e.members) {
      const outers = e.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => wayNodes.get(m.ref)).filter(Boolean) as number[][];
      const inners = e.members.filter((m) => m.type === 'way' && m.role === 'inner').map((m) => wayNodes.get(m.ref)).filter(Boolean) as number[][];
      const rings = stitch(outers).map(ring).filter((r) => r.length >= 4);
      const holes = stitch(inners).map(ring).filter((r) => r.length >= 4);
      if (t.building) {
        const bh = buildingHeight(t, e.id);
        for (const r of rings) out.buildings.push({ id: e.id, ring: r, height: bh.h, minHeight: bh.min, levels: bh.levels, roof: t['roof:shape'] ?? '', kind: t.building, name: t.name ?? '', landmark: !!(t.wikidata || t.historic), heightSource: bh.src });
      } else {
        const ak = areaKind(t);
        if (ak) for (const r of rings) out.areas.push({ id: e.id, kind: ak, ring: r, holes });
      }
    } else if (e.type === 'node' && e.lat !== undefined) {
      const kind = t.highway === 'traffic_signals' ? 'signal' : t.highway === 'stop' ? 'stop' : t.highway === 'give_way' ? 'give_way' : t.highway === 'crossing' ? 'crossing' : t.highway === 'street_lamp' ? 'lamp' : t.highway === 'bus_stop' ? 'bus_stop' : t.natural === 'tree' ? 'tree' : t.amenity === 'bench' ? 'bench' : t.amenity === 'post_box' ? 'post_box' : t.highway === 'speed_camera' ? '' : '';
      if (kind) { out.points.push({ id: e.id, kind, lat: e.lat, lon: e.lon!, name: t.name }); used.add(e.id); }
    }
  }
  for (const id of used) if (nodes[id]) out.nodes[id] = nodes[id];
  return out;
}

/** Join open way segments of a multipolygon into closed rings. */
export function stitch(parts: number[][]): number[][] {
  const rings: number[][] = [];
  const pool = parts.map((p) => p.slice());
  while (pool.length) {
    let cur = pool.shift()!;
    let guard = 0;
    while (cur[0] !== cur[cur.length - 1] && guard++ < 1000) {
      const end = cur[cur.length - 1];
      const i = pool.findIndex((p) => p[0] === end || p[p.length - 1] === end);
      if (i < 0) break;
      const p = pool.splice(i, 1)[0];
      cur = cur.concat(p[0] === end ? p.slice(1) : p.reverse().slice(1));
    }
    if (cur[0] === cur[cur.length - 1]) rings.push(cur);
  }
  return rings;
}

/** Overpass QL for one bounding box. Roads, buildings, land cover, water and street furniture. */
export function overpassQuery(s: number, w: number, n: number, e: number) {
  const bb = `${s.toFixed(6)},${w.toFixed(6)},${n.toFixed(6)},${e.toFixed(6)}`;
  return `[out:json][timeout:40][bbox:${bb}];
(
 way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|road|track|pedestrian)$"];
 way[building];
 relation[building][type=multipolygon];
 way[natural~"^(water|wood|scrub|grassland|heath|beach|sand)$"];
 relation[natural~"^(water|wood|beach)$"][type=multipolygon];
 way[landuse~"^(grass|forest|meadow|recreation_ground|village_green|cemetery|farmland|orchard|vineyard|reservoir|basin)$"];
 way[leisure~"^(park|garden|pitch|playground|golf_course)$"];
 relation[leisure=park][type=multipolygon];
 way[waterway~"^(river|stream|canal|riverbank)$"];
 way[amenity=parking];
 node[highway~"^(traffic_signals|stop|give_way|crossing|street_lamp|bus_stop)$"];
 node[natural=tree];
 node[amenity~"^(bench|post_box)$"];
);
out body;
>;
out skel qt;`;
}

export function countryQuery(lat: number, lon: number) {
  return `[out:json][timeout:15];is_in(${lat.toFixed(5)},${lon.toFixed(5)})->.a;area.a[admin_level=2]["ISO3166-1"];out tags;`;
}
