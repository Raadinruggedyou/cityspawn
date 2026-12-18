// Deterministic bicycle-model car. Fixed 60 Hz steps, render interpolation,
// at most five catch-up steps. Rear-axle position, yaw 0 faces east (+X),
// positive steer turns left going forward. World: east +X, north -Z, Y up.
import type { VehicleSpec } from './vehicles';

export const DT = 1 / 60;
const G = 9.81;

export interface Input { drive: number; brake: number; steer: number; handbrake: boolean }
export interface Env {
  /** Ground height under a point given the current body height. */
  ground(x: number, z: number, hint: number): number;
  /** Walls near a box, as segments with a vertical extent. */
  walls(minx: number, minz: number, maxx: number, maxz: number): Iterable<{ ax: number; az: number; bx: number; bz: number; ymin: number; ymax: number }>;
  /** Optional speed cap, e.g. while streaming roads ahead. */
  speedCap?(x: number, z: number, yaw: number): number;
}
export interface Pose { x: number; y: number; z: number; yaw: number; pitch: number; roll: number }

export interface CarState {
  x: number; z: number; y: number; vy: number; yaw: number; v: number; steer: number; steerAngle: number;
  gear: number; mode: 'D' | 'R'; rpm: number; shiftT: number; accel: number;
  pitch: number; roll: number; bodyPitch: number; bodyRoll: number; spin: number; slip: number;
  braking: boolean; airborne: boolean; impact: number; wheelY: [number, number, number, number];
}

export function maxSteerAngle(spec: VehicleSpec, v: number) {
  const lock = (spec.lockDeg * Math.PI) / 180;
  const v2 = v * v;
  return v2 < 1e-6 ? lock : Math.min(lock, Math.atan((spec.latAccMax * spec.wheelbase) / v2));
}

export class CarSim {
  s: CarState;
  prev: CarState;
  private acc = 0;
  private lastTs: number | null = null;
  steps = 0;
  sensitivity = 1;
  constructor(public spec: VehicleSpec, pose: { x: number; z: number; y: number; yaw: number }) {
    this.s = CarSim.rest(pose, spec);
    this.prev = { ...this.s };
  }
  static rest(p: { x: number; z: number; y: number; yaw: number }, spec: VehicleSpec): CarState {
    return { x: p.x, z: p.z, y: p.y, vy: 0, yaw: p.yaw, v: 0, steer: 0, steerAngle: 0, gear: 1, mode: 'D', rpm: spec.idleRpm, shiftT: 0, accel: 0, pitch: 0, roll: 0, bodyPitch: 0, bodyRoll: 0, spin: 0, slip: 0, braking: false, airborne: false, impact: 0, wheelY: [p.y, p.y, p.y, p.y] };
  }
  /** Place at rest (spawn, recovery, restore). */
  place(p: { x: number; z: number; y: number; yaw: number }) { this.s = CarSim.rest(p, this.spec); this.prev = { ...this.s }; this.acc = 0; }
  /** Forget the clock, e.g. after a tab change, so no burst of catch-up steps follows. */
  resetClock() { this.lastTs = null; this.acc = 0; }

  /** Call once per animation frame. Returns the interpolation factor. */
  frame(ts: number, input: Input, env: Env): number {
    if (this.lastTs === null) this.lastTs = ts;
    let dt = (ts - this.lastTs) / 1000;
    this.lastTs = ts;
    if (!(dt >= 0)) dt = 0;
    this.acc = Math.min(this.acc + dt, DT * 5);
    while (this.acc >= DT) { this.prev = { ...this.s, wheelY: [...this.s.wheelY] as CarState['wheelY'] }; this.step(input, env); this.acc -= DT; }
    return this.acc / DT;
  }

  /** Interpolated pose of the rear axle. */
  pose(alpha: number): Pose {
    const a = this.prev, b = this.s;
    let dy = b.yaw - a.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    return { x: a.x + (b.x - a.x) * alpha, y: a.y + (b.y - a.y) * alpha, z: a.z + (b.z - a.z) * alpha, yaw: a.yaw + dy * alpha, pitch: a.pitch + (b.pitch - a.pitch) * alpha + a.bodyPitch + (b.bodyPitch - a.bodyPitch) * alpha, roll: a.roll + (b.roll - a.roll) * alpha + a.bodyRoll + (b.bodyRoll - a.bodyRoll) * alpha };
  }

  get speedKmh() { return Math.abs(this.s.v) * 3.6; }

  private torque(rpm: number) {
    const p = this.spec;
    if (rpm <= p.peakRpm) return p.peakTorque * (0.72 + 0.28 * Math.max(0, (rpm - p.idleRpm) / (p.peakRpm - p.idleRpm)));
    return p.peakTorque * (1 - 0.25 * Math.min(1, (rpm - p.peakRpm) / (p.redline - p.peakRpm)));
  }

  step(inp: Input, env: Env) {
    this.steps++;
    const p = this.spec, s = this.s, L = p.wheelbase, m = p.mass;
    const drive = clamp01(inp.drive), brakeIn = clamp01(inp.brake);
    s.impact = Math.max(0, s.impact - DT * 4);

    // Direction changes only at rest.
    const stopped = Math.abs(s.v) < 0.05;
    if (s.mode === 'D' && stopped && brakeIn > 0.1 && drive < 0.05) s.mode = 'R';
    else if (s.mode === 'R' && stopped && drive > 0.1 && brakeIn < 0.05) s.mode = 'D';
    const throttle = s.mode === 'D' ? drive : brakeIn;
    const brake = s.mode === 'D' ? brakeIn : drive;

    // Gearbox and engine.
    const wheelRps = Math.abs(s.v) / p.wheelRadius;
    const ratio = s.mode === 'R' ? p.reverseRatio : p.gears[s.gear - 1];
    let rpm = (wheelRps * ratio * p.finalDrive * 60) / (2 * Math.PI);
    rpm = Math.max(p.idleRpm + throttle * 1400 * Math.max(0, 1 - Math.abs(s.v) / 4), rpm);
    s.shiftT = Math.max(0, s.shiftT - DT);
    if (s.mode === 'D' && s.shiftT === 0) {
      const up = p.redline - 500 - (1 - throttle) * 2600;
      if (rpm > up && s.gear < p.gears.length) { s.gear++; s.shiftT = 0.22; }
      else if (s.gear > 1 && rpm < p.idleRpm + 900 + throttle * 900) {
        const lower = (wheelRps * p.gears[s.gear - 2] * p.finalDrive * 60) / (2 * Math.PI);
        if (lower < p.redline - 700) { s.gear--; s.shiftT = 0.18; }
      }
    }
    if (s.mode === 'R') s.gear = 1;
    s.rpm += (Math.min(rpm, p.redline) - s.rpm) * Math.min(1, DT * 14);

    const eff = 0.88;
    let fDrive = 0;
    if (throttle > 0 && s.shiftT < 0.12 && rpm < p.redline) {
      fDrive = (this.torque(rpm) * ratio * p.finalDrive * eff) / p.wheelRadius * throttle;
      fDrive = Math.min(fDrive, p.grip * m * G * (0.42 + 0.58 * p.driveBias));
      if (s.mode === 'R' && Math.abs(s.v) > p.reverseMax) fDrive = 0;
    }
    const dir = s.mode === 'D' ? 1 : -1;
    const fDrag = 0.5 * 1.225 * p.cdA * s.v * s.v;
    const fRoll = p.crr * m * G;
    const fEngineBrake = throttle < 0.05 && Math.abs(s.v) > 1 ? 0.06 * m * (s.rpm / p.redline) : 0;
    const fBrake = brake * p.brakeDecel * p.grip * m * Math.min(1, 0.55 + Math.abs(s.v) * 0.2);
    const fHand = inp.handbrake ? 0.55 * G * m : 0;
    const fGrade = -m * G * Math.sin(s.pitch); // pitch > 0 means nose up
    const resist = fDrag + fRoll + fEngineBrake + fBrake + fHand;
    let v = s.v + ((dir * fDrive + fGrade) / m) * DT;
    // Resistive forces oppose motion and never reverse it, so braking ends at rest.
    const dvRes = (resist / m) * DT;
    if (Math.abs(v) <= dvRes) v = 0;
    else v -= Math.sign(v) * dvRes;
    s.accel = (v - s.v) / DT;
    s.braking = brake > 0.05 || inp.handbrake;

    // Speed cap from the world (e.g. unloaded roads ahead): slow down smoothly.
    const cap = env.speedCap?.(s.x, s.z, s.yaw) ?? Infinity;
    if (Math.abs(v) > cap) { v = Math.sign(v) * Math.max(cap, Math.abs(v) - 6 * DT); s.braking = true; }

    // Steering ramp and recentre, speed-sensitive lock.
    const target = Math.max(-1, Math.min(1, inp.steer * this.sensitivity));
    const toward = Math.abs(target) > Math.abs(s.steer) && Math.sign(target) === Math.sign(s.steer || target);
    const rate = (toward ? 1 / p.steerRampS : 1 / p.recenterS) * DT;
    s.steer += Math.max(-rate, Math.min(rate, target - s.steer));
    s.steerAngle = s.steer * maxSteerAngle(p, (s.v + v) / 2);

    // Midpoint integration of the bicycle model.
    const vm = (s.v + v) / 2;
    let yawRate = (vm * Math.tan(s.steerAngle)) / L;
    s.slip = 0;
    if (inp.handbrake && Math.abs(vm) > 6) { yawRate *= 1.35; s.slip = Math.min(1, Math.abs(yawRate) * 0.6); }
    const yawMid = s.yaw + yawRate * DT * 0.5;
    const dx = vm * Math.cos(yawMid) * DT, dz = -vm * Math.sin(yawMid) * DT;
    const ox = s.x, oz = s.z, oyaw = s.yaw;
    s.yaw += yawRate * DT;
    s.v = v;
    this.sweep(dx, dz, env);

    // Wheel contact: four samples for height, pitch and roll.
    const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
    const hx = c, hz = -sn, lx = -sn, lz = -c; // heading and left vectors
    const ht = p.track / 2;
    const wp: [number, number][] = [[s.x + hx * L + lx * ht, s.z + hz * L + lz * ht], [s.x + hx * L - lx * ht, s.z + hz * L - lz * ht], [s.x + lx * ht, s.z + lz * ht], [s.x - lx * ht, s.z - lz * ht]];
    const hint = s.y;
    const wy = wp.map(([x, z]) => env.ground(x, z, hint)) as CarState['wheelY'];
    const target_y = (wy[0] + wy[1] + wy[2] + wy[3]) / 4;
    if (target_y - s.y > 0.55 && !s.airborne) {
      // A sudden step this tall is a kerb wall or ledge: treat it as an obstacle.
      s.x = ox; s.z = oz; s.yaw = oyaw; s.v *= -0.1; s.impact = 1;
    } else if (target_y < s.y - (0.2 + Math.abs(s.v) * DT * 0.35) || s.airborne) {
      s.vy -= G * DT; s.y += s.vy * DT; s.airborne = true;
      if (s.y <= target_y) { s.y = target_y; s.vy = 0; s.airborne = false; }
    } else { s.y = target_y; s.vy = 0; s.airborne = false; s.wheelY = wy; }
    if (!s.airborne) {
      s.pitch = Math.atan2((wy[0] + wy[1]) / 2 - (wy[2] + wy[3]) / 2, L);
      s.roll = Math.atan2((wy[0] + wy[2]) / 2 - (wy[1] + wy[3]) / 2, p.track);
    }
    // Restrained body motion from weight transfer.
    const tp = -s.accel * p.suspension.pitch, tr = -(vm * yawRate) * p.suspension.roll;
    s.bodyPitch += (Math.max(-0.06, Math.min(0.06, tp)) - s.bodyPitch) * Math.min(1, DT * 8);
    s.bodyRoll += (Math.max(-0.07, Math.min(0.07, tr)) - s.bodyRoll) * Math.min(1, DT * 8);
    s.spin += (v * DT) / p.wheelRadius;
  }

  /** Swept circles along the body against wall segments; resolves without tunnelling and allows glancing slides. */
  private sweep(dx: number, dz: number, env: Env) {
    const s = this.s, p = this.spec;
    const dist = Math.hypot(dx, dz);
    const n = Math.max(1, Math.ceil(dist / 0.2));
    const r = p.width / 2;
    const offs = [-(p.length - p.wheelbase) / 2 + r, p.wheelbase / 2, p.wheelbase + (p.length - p.wheelbase) / 2 - r];
    for (let k = 0; k < n; k++) {
      s.x += dx / n; s.z += dz / n;
      const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
      const pad = p.length + 2;
      const near = [...env.walls(s.x - pad, s.z - pad, s.x + pad, s.z + pad)].filter((w) => w.ymax > s.y + 0.15 && w.ymin < s.y + 1.2);
      if (!near.length) continue;
      for (let it = 0; it < 3; it++) {
        let hit = false;
        for (const o of offs) {
          const px = s.x + c * o, pz = s.z - sn * o;
          for (const w of near) {
            const ex = w.bx - w.ax, ez = w.bz - w.az, l2 = ex * ex + ez * ez || 1;
            const t = Math.max(0, Math.min(1, ((px - w.ax) * ex + (pz - w.az) * ez) / l2));
            const qx = w.ax + ex * t, qz = w.az + ez * t;
            let nx = px - qx, nz = pz - qz;
            const d = Math.hypot(nx, nz);
            if (d >= r || d < 1e-9) continue;
            nx /= d; nz /= d;
            s.x += nx * (r - d); s.z += nz * (r - d);
            const vx = s.v * c, vz = -s.v * sn;
            const vn = vx * nx + vz * nz;
            if (vn < 0) {
              // Remove the normal component, keep the tangential slide with friction
              // proportional to the impact, and turn the nose along shallow walls.
              const tx = vx - vn * nx, tz = vz - vn * nz;
              let along = tx * c - tz * sn;
              along -= Math.sign(along) * Math.min(Math.abs(along), -vn * 0.25);
              s.impact = Math.max(s.impact, Math.min(1, -vn / 8));
              s.v = along;
              const tl = Math.hypot(tx, tz);
              if (tl > 0.5 && Math.abs(vn) < 0.7 * Math.abs(vx * c - vz * sn + 1e-9)) {
                const target = Math.atan2(-tz * Math.sign(s.v || 1), tx * Math.sign(s.v || 1));
                let dyaw = Math.atan2(Math.sin(target - s.yaw), Math.cos(target - s.yaw));
                s.yaw += Math.max(-0.04, Math.min(0.04, dyaw * 0.35));
              }
            }
            hit = true;
          }
        }
        if (!hit) break;
      }
    }
  }
}

function clamp01(x: number) { return Math.max(0, Math.min(1, x || 0)); }
