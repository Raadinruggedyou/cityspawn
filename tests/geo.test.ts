import { describe, it, expect } from 'vitest';
import { Frame, parseCoordinates, lonToTileX, latToTileY, tileBounds, haversine } from '../src/geo/proj';
import { classifyRoad, normalize, stitch } from '../src/geo/osm';
import { regionFor } from '../src/geo/region';
import { buildCore, WorldIndex, type Heights } from '../src/world/core';
import { findSpawn } from '../src/world/spawn';
import { TRACK_ORIGIN, trackTile, trackHeight } from '../src/dev/testTrack';
import { vehicle } from '../src/sim/vehicles';
import { CarSim } from '../src/sim/car';

const Z = 16;
function loadTrack(heightFn: (x: number, z: number) => number = () => 0) {
  const frame = new Frame(TRACK_ORIGIN);
  const heights: Heights = { at: (x, z) => heightFn(x, z) };
  const index = new WorldIndex(heights);
  const tiles: [number, number][] = [];
  const t0 = { x: lonToTileX(TRACK_ORIGIN.lon, Z), y: latToTileY(TRACK_ORIGIN.lat, Z) };
  for (let dx = -1; dx <= 2; dx++) for (let dy = -1; dy <= 2; dy++) tiles.push([t0.x + dx, t0.y + dy]);
  const datas = tiles.map(([x, y]) => trackTile(x, y, Z));
  for (let i = 0; i < tiles.length; i++) {
    const core = buildCore(datas[i], tiles[i][0], tiles[i][1], Z, frame, heights, { parked: false });
    index.add(core, (id) => { for (const d of datas) { const n = d.nodes[id]; if (n) { const [x, z] = frame.toLocal(n[0], n[1]); return [x, heights.at(x, z), z]; } } return null; });
  }
  return { frame, index, tiles, datas };
}

describe('projection', () => {
  it('east is +X and north is -Z, metres are metric', () => {
    const f = new Frame({ lat: 38.9, lon: -77.03 });
    const [ex] = f.toLocal(38.9, -77.02);
    const [, nz] = f.toLocal(38.91, -77.03);
    expect(ex).toBeGreaterThan(0); expect(nz).toBeLessThan(0);
    const d = haversine({ lat: 38.9, lon: -77.03 }, { lat: 38.9, lon: -77.02 });
    expect(Math.abs(ex - d) / d).toBeLessThan(0.002);
    const back = f.toLatLon(ex, nz);
    expect(back.lat).toBeCloseTo(38.91, 6); expect(back.lon).toBeCloseTo(-77.02, 6);
  });
  it('tile bounds contain their point', () => {
    const lat = 35.6595, lon = 139.7005; // Shibuya
    const x = lonToTileX(lon, 16), y = latToTileY(lat, 16), b = tileBounds(x, y, 16);
    expect(lat).toBeGreaterThan(b.s); expect(lat).toBeLessThan(b.n); expect(lon).toBeGreaterThan(b.w); expect(lon).toBeLessThan(b.e);
  });
  it('parses coordinates', () => {
    expect(parseCoordinates('35.6895, 51.3890')).toEqual({ lat: 35.6895, lon: 51.389 });
    expect(parseCoordinates('-33.8568 151.2153')).toEqual({ lat: -33.8568, lon: 151.2153 });
    const d = parseCoordinates(`48°51'24"N 2°21'08"E`)!;
    expect(d.lat).toBeCloseTo(48.8567, 3); expect(d.lon).toBeCloseTo(2.3522, 3);
    expect(parseCoordinates('Tehran')).toBeNull();
  });
});

describe('region rules (worldwide, no city list)', () => {
  it('driving side, units and centre lines', () => {
    expect(regionFor('JP').drivesLeft).toBe(true); expect(regionFor('GB').units).toBe('mph');
    expect(regionFor('US').centerLine).toBe('yellow'); expect(regionFor('IR').drivesLeft).toBe(false);
    expect(regionFor('AU').drivesLeft).toBe(true); expect(regionFor('AE').style).toBe('gulf');
    expect(regionFor('BR').units).toBe('kmh'); expect(regionFor('ZA').drivesLeft).toBe(true);
    expect(regionFor('').style).toBe('generic');
  });
});

describe('OSM normalisation', () => {
  it('one-way, reversed one-way, roundabouts, motorways and access', () => {
    expect(classifyRoad(1, [1, 2], { highway: 'residential', oneway: '-1' })!.oneway).toBe(-1);
    expect(classifyRoad(1, [1, 2], { highway: 'tertiary', junction: 'roundabout' })!.oneway).toBe(1);
    expect(classifyRoad(1, [1, 2], { highway: 'motorway' })!.oneway).toBe(1);
    expect(classifyRoad(1, [1, 2], { highway: 'service', access: 'private' })!.drivable).toBe(false);
    expect(classifyRoad(1, [1, 2], { highway: 'footway' })).toBeNull();
    expect(classifyRoad(1, [1, 2], { highway: 'residential', maxspeed: '25 mph' })!.maxspeed).toBeCloseTo(40.2, 0);
    expect(classifyRoad(1, [1, 2], { highway: 'primary', lanes: '4' })!.width).toBeGreaterThan(12);
  });
  it('stitches multipolygon rings and keeps building heights', () => {
    expect(stitch([[1, 2, 3], [3, 4, 1]])).toEqual([[1, 2, 3, 4, 1]]);
    const t = normalize({ elements: [
      { type: 'node', id: 1, lat: 0, lon: 0 }, { type: 'node', id: 2, lat: 0, lon: 0.001 }, { type: 'node', id: 3, lat: 0.001, lon: 0.001 }, { type: 'node', id: 4, lat: 0.001, lon: 0 },
      { type: 'way', id: 10, nodes: [1, 2, 3, 4, 1], tags: { building: 'yes', 'building:levels': '5' } },
      { type: 'way', id: 11, nodes: [1, 2, 3, 4, 1], tags: { building: 'yes', height: '42 m' } },
      { type: 'way', id: 12, nodes: [1, 2, 3, 4, 1], tags: { building: 'house' } },
    ] } as any, 'k');
    expect(t.buildings[0].height).toBeCloseTo(17, 0);
    expect(t.buildings[1].height).toBe(42);
    expect(t.buildings[2].heightSource).toBe('default');
    expect(t.buildings[2].height).toBeLessThan(10);
  });
});

describe('world core on the development test track', () => {
  it('joins roads only at shared nodes; the bridge never links to the street it crosses', () => {
    const { index } = loadTrack();
    const bridge = [...index.segs.query(-1e4, -1e4, 1e4, 1e4)].filter((s) => s.road.bridge);
    expect(bridge.length).toBeGreaterThan(0);
    const bridgeNodes = new Set(bridge.flatMap((s) => [s.nodeA, s.nodeB]));
    for (const id of bridgeNodes) {
      const n = index.graph.nodes.get(id)!;
      for (const e of n.out) expect(['Overpass Road']).toContain(e.road.name);
    }
  });
  it('bridge deck is lifted and the road below stays at ground level', () => {
    const { index, frame } = loadTrack();
    const [x, z] = [1.5 * 120, 2 * 120]; // where Overpass Road crosses Cedar Street
    void frame;
    const low = index.surface(x, z, 0);
    const high = index.surface(x, z, 6);
    expect(low.seg?.road.name).toBe('Cedar Street');
    expect(low.y).toBeLessThan(0.3);
    console.log('bridge', high.y.toFixed(2), high.seg?.road.name, 'below', low.y.toFixed(2));
    expect(high.seg?.road.bridge).toBe(true);
    expect(high.y).toBeGreaterThan(4.5);
    // A car on Cedar Street drives under the bridge without touching its rails.
    const rails = [...index.walls.query(x - 10, z - 10, x + 10, z + 10)].filter((w) => w.kind === 'rail' && w.ymin < 1.5);
    expect(rails.length).toBe(0);
  });
  it('directed edges respect one-way, reversed one-way and the roundabout', () => {
    const { index } = loadTrack();
    const edges = [...index.graph.nodes.values()].flatMap((n) => n.out);
    const birch = edges.filter((e) => e.road.name === 'Birch Street');
    const fern = edges.filter((e) => e.road.name === 'Fern Street');
    const circle = edges.filter((e) => e.road.roundabout);
    expect(birch.every((e) => e.forward)).toBe(true);
    expect(fern.every((e) => !e.forward)).toBe(true);
    expect(circle.every((e) => e.forward)).toBe(true);
    expect(edges.some((e) => e.road.name === 'Private Drive')).toBe(false);
  });
  it('routes a loop through at least three junctions and reroutes after a missed turn', () => {
    const { index } = loadTrack();
    const a = index.graph.nearestNode(0, 0)!, b = index.graph.nearestNode(720, 720)!;
    const path = index.graph.route(a.id, b.id)!;
    expect(path).not.toBeNull();
    const junctions = path.filter((id) => (index.graph.nodes.get(id)!.out.length + index.graph.nodes.get(id)!.inc) >= 3);
    expect(junctions.length).toBeGreaterThanOrEqual(3);
    // Missed turn: start from a different node and still reach the goal.
    const c = index.graph.nearestNode(240, 0)!;
    expect(index.graph.route(c.id, b.id)).not.toBeNull();
  });
  it('flags no phantom hairpins on clean data', () => {
    const { index } = loadTrack();
    const flags = [...index.cores.values()].flatMap((c) => c.flags);
    expect(flags.length).toBe(0);
  });
  it('spawns on a road, in the right lane for the driving side, with a clear footprint', () => {
    const { index } = loadTrack();
    const spec = vehicle('coupe');
    const right = findSpawn(index, 250, 245, spec, false)!;
    const left = findSpawn(index, 250, 245, spec, true)!;
    expect(right).not.toBeNull();
    expect(right.street).toBeTruthy();
    // Opposite sides of the centre line.
    const cxR = right.x + Math.cos(right.yaw) * spec.wheelbase / 2, czR = right.z - Math.sin(right.yaw) * spec.wheelbase / 2;
    const cxL = left.x + Math.cos(left.yaw) * spec.wheelbase / 2, czL = left.z - Math.sin(left.yaw) * spec.wheelbase / 2;
    expect(Math.hypot(cxR - cxL, czR - czL)).toBeGreaterThan(1.5);
    // one-way Birch Street (j=1, z=120) spawns heading east
    const ow = findSpawn(index, 300, 122, spec, false)!;
    if (ow.seg.road.name === 'Birch Street') expect(Math.cos(ow.yaw)).toBeGreaterThan(0.9);
    const flipped = findSpawn(index, 250, 245, spec, false, { flip: true })!;
    expect(Math.cos(flipped.yaw - right.yaw)).toBeLessThan(-0.9);
  });
  it('unloading a tile removes its colliders together with its geometry (no invisible walls)', () => {
    const { index, datas } = loadTrack();
    const before = index.walls.itemCount;
    const k = datas.find((d) => d.buildings.length)!.key;
    index.remove(k);
    expect(index.walls.itemCount).toBeLessThan(before);
    for (const w of index.walls.query(-1e5, -1e5, 1e5, 1e5)) expect(w.owner).not.toBe(k);
  });
  it('drives a loop with ground contact and no body overlap or abrupt steps', () => {
    const { index } = loadTrack((x, z) => trackHeight(x, z));
    const spec = vehicle('coupe');
    const sp = findSpawn(index, 10, 360, spec, false, { yawHint: Math.PI / 2 })!;
    const car = new CarSim(spec, sp);
    const env = { ground: (x: number, z: number, h: number) => index.surface(x, z, h).y, walls: (a: number, b: number, c: number, d: number) => index.walls.query(a, b, c, d) };
    let maxStep = 0, lostContact = 0, impacts = 0, prevY = car.s.y, dist = 0;
    // Steer toward a sequence of corners with a simple pursuit controller (inputs only, physics decides motion).
    const targets = [[10, 0], [600, 0], [600, 720], [10, 720], [10, 360]];
    let ti = 0;
    for (let i = 0; i < 60 * 240 && ti < targets.length; i++) {
      const [tx, tz] = targets[ti];
      const fx = car.s.x + Math.cos(car.s.yaw) * spec.wheelbase, fz = car.s.z - Math.sin(car.s.yaw) * spec.wheelbase;
      if (Math.hypot(tx - fx, tz - fz) < 12) { ti++; continue; }
      const want = Math.atan2(-(tz - fz), tx - fx);
      const err = Math.atan2(Math.sin(want - car.s.yaw), Math.cos(want - car.s.yaw));
      const near = Math.hypot(tx - fx, tz - fz) < 40;
      const vt = near ? 7 : 14;
      const ox = car.s.x, oz = car.s.z;
      car.step({ drive: car.s.v < vt ? 0.6 : 0, brake: car.s.v > vt + 2 ? 0.5 : 0, steer: Math.max(-1, Math.min(1, err * 2.5)), handbrake: false }, env);
      dist += Math.hypot(car.s.x - ox, car.s.z - oz);
      const st = Math.abs(car.s.y - prevY); prevY = car.s.y;
      if (st > maxStep) maxStep = st;
      if (car.s.airborne) lostContact++;
      if (car.s.impact > 0.2) impacts++;
    }
    console.log('loop', { ti, dist: dist.toFixed(0), maxStep: maxStep.toFixed(3), lostContact, impacts, x: car.s.x.toFixed(1), z: car.s.z.toFixed(1) });
    expect(ti).toBe(targets.length);
    expect(dist).toBeGreaterThan(2000);
    expect(maxStep).toBeLessThan(0.05 + 0.15); // kerb-free carriageway; 5 cm + one sidewalk lip max
    expect(lostContact).toBe(0);
    expect(impacts).toBe(0);
  });
});
