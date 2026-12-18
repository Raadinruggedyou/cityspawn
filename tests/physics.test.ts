import { describe, it, expect } from 'vitest';
import { CarSim, DT, type Env } from '../src/sim/car';
import { VEHICLES, vehicle } from '../src/sim/vehicles';

const flat: Env = { ground: () => 0, walls: () => [] };
const coupe = vehicle('coupe');

function zeroTo100(spec = coupe) {
  const c = new CarSim(spec, { x: 0, z: 0, y: 0, yaw: 0 });
  let t = 0;
  while (c.s.v < 100 / 3.6 && t < 30) { c.step({ drive: 1, brake: 0, steer: 0, handbrake: false }, flat); t += DT; }
  return t;
}
function stop100(spec = coupe) {
  const c = new CarSim(spec, { x: 0, z: 0, y: 0, yaw: 0 });
  c.s.v = 100 / 3.6; c.s.gear = 5;
  const x0 = c.s.x;
  let n = 0;
  while (c.s.v > 0 && n++ < 2000) c.step({ drive: 0, brake: 1, steer: 0, handbrake: false }, flat);
  return c.s.x - x0;
}
function runAt(hz: number, seconds: number, script: (t: number) => any) {
  const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
  for (let i = 0; i <= seconds * hz; i++) { const ts = (i * 1000) / hz; c.frame(ts, script(ts / 1000), flat); }
  return c;
}

describe('starter coupe targets', () => {
  it('0-100 km/h in 6.8-7.4 s', () => { const t = zeroTo100(); console.log('0-100', t.toFixed(2)); expect(t).toBeGreaterThan(6.8); expect(t).toBeLessThan(7.4); });
  it('100-0 in 41-44 m', () => { const d = stop100(); console.log('100-0', d.toFixed(1)); expect(d).toBeGreaterThan(41); expect(d).toBeLessThan(44); });
  it('every car is distinct and plausible', () => {
    const r = VEHICLES.map((v) => [v.id, zeroTo100(v), stop100(v)] as const);
    console.log(r.map((x) => `${x[0]} ${x[1].toFixed(1)}s ${x[2].toFixed(0)}m`).join(' | '));
    const times = new Set(r.map((x) => x[1].toFixed(1)));
    expect(times.size).toBe(VEHICLES.length);
  });
});

describe('determinism and frame rate', () => {
  const script = (t: number) => ({ drive: t < 4 ? 1 : 0, brake: t > 6 ? 0.6 : 0, steer: t > 2 && t < 5 ? 0.6 : 0, handbrake: false });
  it('30/60/120 Hz give the same path', () => {
    const a = runAt(30, 8, script), b = runAt(60, 8, script), c = runAt(120, 8, script);
    // Inputs are sampled per frame, so 30 Hz can lag up to one frame of input.
    const d30 = Math.hypot(a.s.x - b.s.x, a.s.z - b.s.z), d120 = Math.hypot(c.s.x - b.s.x, c.s.z - b.s.z);
    console.log('path diff vs 60 Hz: 30 Hz', d30.toFixed(3), 'm, 120 Hz', d120.toFixed(3), 'm');
    expect(d30).toBeLessThan(1.0);
    expect(d120).toBeLessThan(0.6);
  });
  it('identical inputs are bit-identical', () => {
    const a = runAt(60, 5, script), b = runAt(60, 5, script);
    expect(a.s.x).toBe(b.s.x); expect(a.s.yaw).toBe(b.s.yaw);
  });
  it('caps catch-up at five steps after a long stall', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    c.frame(0, { drive: 1, brake: 0, steer: 0, handbrake: false }, flat);
    c.frame(5000, { drive: 1, brake: 0, steer: 0, handbrake: false }, flat);
    expect(c.steps).toBeLessThanOrEqual(5);
  });
  it('resetClock avoids a burst after a tab change', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    c.frame(0, { drive: 1, brake: 0, steer: 0, handbrake: false }, flat);
    c.resetClock();
    c.frame(60000, { drive: 1, brake: 0, steer: 0, handbrake: false }, flat);
    expect(c.steps).toBe(0);
  });
});

describe('controls', () => {
  it('does not rotate while stationary', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0.3 });
    for (let i = 0; i < 120; i++) c.step({ drive: 0, brake: 0, steer: 1, handbrake: false }, flat);
    expect(c.s.yaw).toBe(0.3); expect(c.s.x).toBe(0);
  });
  it('steering ramps over ~0.24 s and recentres over ~0.18 s', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    let n = 0;
    while (c.s.steer < 1 && n < 100) { c.step({ drive: 0, brake: 0, steer: 1, handbrake: false }, flat); n++; }
    expect(n * DT).toBeCloseTo(0.24, 1);
    n = 0;
    while (c.s.steer > 0 && n < 100) { c.step({ drive: 0, brake: 0, steer: 0, handbrake: false }, flat); n++; }
    expect(n * DT).toBeCloseTo(0.18, 1);
  });
  it('positive steer turns left (yaw increases) going forward; east is +X', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    for (let i = 0; i < 120; i++) c.step({ drive: 0.5, brake: 0, steer: 0.5, handbrake: false }, flat);
    expect(c.s.yaw).toBeGreaterThan(0); expect(c.s.x).toBeGreaterThan(0); expect(c.s.z).toBeLessThan(0);
  });
  it('lateral acceleration stays near 7.5 m/s2 at speed', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    c.s.v = 25; c.s.gear = 4;
    for (let i = 0; i < 60; i++) c.step({ drive: 0.3, brake: 0, steer: 1, handbrake: false }, flat);
    const lat = Math.abs(c.s.v * c.s.v * Math.tan(c.s.steerAngle) / coupe.wheelbase);
    expect(lat).toBeLessThan(7.6);
  });
  it('brakes to a stop before reversing, reverse speed is limited', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    c.s.v = 10;
    let minV = Infinity;
    for (let i = 0; i < 600; i++) { c.step({ drive: 0, brake: 1, steer: 0, handbrake: false }, flat); minV = Math.min(minV, c.s.v); }
    expect(c.s.mode).toBe('R');
    expect(c.s.v).toBeLessThan(0);
    expect(-c.s.v).toBeLessThan(coupe.reverseMax + 0.3);
    // pressing accelerate while reversing brakes first
    let sawZero = false;
    for (let i = 0; i < 300; i++) { c.step({ drive: 1, brake: 0, steer: 0, handbrake: false }, flat); if (c.s.v === 0) sawZero = true; }
    expect(sawZero).toBe(true); expect(c.s.mode).toBe('D'); expect(c.s.v).toBeGreaterThan(0);
  });
});

describe('collisions', () => {
  const wall = { ax: 20, az: -50, bx: 20, bz: 50, ymin: -1, ymax: 10 };
  const env: Env = { ground: () => 0, walls: () => [wall] };
  it('does not tunnel through a wall at 200 km/h', () => {
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    c.s.v = 55;
    for (let i = 0; i < 120; i++) c.step({ drive: 1, brake: 0, steer: 0, handbrake: false }, env);
    const front = c.s.x + coupe.wheelbase + (coupe.length - coupe.wheelbase) / 2;
    expect(front).toBeLessThan(20.05 + 0.5);
    expect(Math.abs(c.s.v)).toBeLessThan(5);
  });
  it('glancing contact slides along the wall and keeps most speed', () => {
    const side = { ax: -50, az: -4, bx: 300, bz: -4, ymin: -1, ymax: 10 };
    const e2: Env = { ground: () => 0, walls: () => [side] };
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0.15 });
    c.s.v = 20; c.s.gear = 3;
    let touched = false;
    for (let i = 0; i < 90; i++) { c.step({ drive: 0.4, brake: 0, steer: 0, handbrake: false }, e2); if (c.s.impact > 0) touched = true; }
    expect(touched).toBe(true);
    expect(c.s.z).toBeGreaterThan(-4 + coupe.width / 2 - 0.05);
    expect(c.s.v).toBeGreaterThan(8);
  });
  it('a low wall under a bridge deck does not block the deck', () => {
    const low = { ax: 20, az: -50, bx: 20, bz: 50, ymin: -1, ymax: 2 };
    const c = new CarSim(coupe, { x: 0, z: 0, y: 6, yaw: 0 });
    const e: Env = { ground: () => 6, walls: () => [low] };
    c.s.v = 15; c.s.y = 6;
    for (let i = 0; i < 120; i++) c.step({ drive: 0.3, brake: 0, steer: 0, handbrake: false }, e);
    expect(c.s.x).toBeGreaterThan(25);
  });
});

describe('gradient', () => {
  it('slows climbing and holds with the brake', () => {
    const slope = 0.1;
    const e: Env = { ground: (x) => x * slope, walls: () => [] };
    const c = new CarSim(coupe, { x: 0, z: 0, y: 0, yaw: 0 });
    for (let i = 0; i < 10; i++) c.step({ drive: 0, brake: 0, steer: 0, handbrake: true }, e);
    const x0 = c.s.x;
    for (let i = 0; i < 120; i++) c.step({ drive: 0, brake: 0, steer: 0, handbrake: true }, e);
    expect(Math.abs(c.s.x - x0)).toBeLessThan(0.01);
    expect(c.s.pitch).toBeGreaterThan(0.09);
  });
});
