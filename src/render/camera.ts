// Chase / hood / cockpit / cinematic orbit / free-look cameras with
// frame-rate-independent damping, collision shortening and look-ahead.
import * as THREE from 'three';
import type { Pose } from '../sim/car';
import type { VehicleSpec } from '../sim/vehicles';

export type CamMode = 'chase' | 'hood' | 'cockpit' | 'orbit';
export const CAM_MODES: CamMode[] = ['chase', 'hood', 'cockpit', 'orbit'];

export class CameraRig {
  mode: CamMode = 'chase';
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private yawSmooth = 0;
  private init = false;
  dragYaw = 0; dragPitch = 0; private dragIdle = 0;
  orbitT = 0;
  reducedMotion = false;
  constructor(public cam: THREE.PerspectiveCamera) {}
  reset() { this.init = false; }
  drag(dx: number, dy: number) { this.dragYaw -= dx * 0.005; this.dragPitch = Math.max(-0.5, Math.min(0.6, this.dragPitch + dy * 0.004)); this.dragIdle = 0; }

  update(p: Pose, v: number, spec: VehicleSpec, dt: number, blocked: (ax: number, az: number, bx: number, bz: number, y: number) => number) {
    this.dragIdle += dt;
    if (this.dragIdle > 1.5) { const k = 1 - Math.exp(-dt * 2); this.dragYaw *= 1 - k; this.dragPitch *= 1 - k; }
    const hx = Math.cos(p.yaw), hz = -Math.sin(p.yaw);
    const cx = p.x + hx * spec.wheelbase * 0.5, cz = p.z + hz * spec.wheelbase * 0.5;
    if (!this.init) { this.yawSmooth = p.yaw; }
    // Reverse: swing gradually toward looking backward only when reversing for a while.
    let dy = p.yaw - this.yawSmooth; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yawSmooth += dy * (1 - Math.exp(-dt * (this.mode === 'chase' ? 4.5 : 30)));
    const yaw = this.yawSmooth + this.dragYaw;
    const fx = Math.cos(yaw), fz = -Math.sin(yaw);
    let want = new THREE.Vector3(), look = new THREE.Vector3();
    if (this.mode === 'chase') {
      const dist = 6.2 + Math.min(2.5, Math.abs(v) * 0.05), height = 2.1 + this.dragPitch * 4;
      want.set(cx - fx * dist, p.y + height, cz - fz * dist);
      const ahead = v * 0.25; // negative when reversing, so the view eases behind the car
      look.set(cx + hx * (2 + ahead), p.y + 1.1, cz + hz * (2 + ahead));
      // Collision shortening: pull in if a building is between car and camera.
      const t = blocked(cx, cz, want.x, want.z, p.y + 1.2);
      if (t < 1) { const k = Math.max(0.25, t - 0.08); want.set(cx + (want.x - cx) * k, p.y + 1.4 + (height - 1.4) * k, cz + (want.z - cz) * k); }
    } else if (this.mode === 'hood' || this.mode === 'cockpit') {
      const fwd = this.mode === 'hood' ? spec.wheelbase + 0.3 : spec.wheelbase * 0.42;
      const up = this.mode === 'hood' ? spec.height * 0.95 : spec.height * 0.88;
      const side = this.mode === 'cockpit' ? 0.36 : 0;
      const lx = Math.cos(p.yaw), lz = -Math.sin(p.yaw);
      want.set(p.x + lx * fwd + lz * side * 1, p.y + up, p.z + lz * fwd - lx * side * 1);
      look.set(want.x + fx * 20, want.y - 0.6 + this.dragPitch * 15 + Math.sin(p.pitch) * 20, want.z + fz * 20);
    } else {
      this.orbitT += dt * (this.reducedMotion ? 0.05 : 0.18);
      const a = this.orbitT + yaw;
      want.set(cx + Math.cos(a) * 9, p.y + 3 + this.dragPitch * 4, cz - Math.sin(a) * 9);
      look.set(cx, p.y + 0.8, cz);
    }
    if (!this.init) { this.pos.copy(want); this.look.copy(look); this.init = true; }
    const kp = this.mode === 'chase' ? 1 - Math.exp(-dt * 7) : 1;
    const kl = this.mode === 'chase' ? 1 - Math.exp(-dt * 10) : 1;
    this.pos.lerp(want, kp); this.look.lerp(look, kl);
    this.cam.position.copy(this.pos);
    this.cam.lookAt(this.look);
    this.cam.near = this.mode === 'cockpit' ? 0.05 : 0.1; this.cam.updateProjectionMatrix();
  }
}
