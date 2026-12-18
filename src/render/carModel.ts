// Original procedural car models: four distinct silhouettes from side profiles.
// Origin is the rear axle on the ground; +X is forward in model space.
import * as THREE from 'three';
import type { VehicleSpec } from '../sim/vehicles';
import type { CarState } from '../sim/car';

export interface Look { paint: string; wheel: 'aero' | 'spoke' | 'classic'; interior: string; tint: number }
export const PAINTS = ['#c9ced6', '#e8edf2', '#1c1f24', '#8496ff', '#b9a3ff', '#8ad8ff', '#7d1f2b', '#2f5d50', '#d9a441', '#3a4b63'];

// [x from rear bumper, y] outline of body and glass, normalised to length 1 and height 1.
const PROFILES: Record<VehicleSpec['shape'], { body: number[][]; glass: number[][]; open?: boolean }> = {
  coupe: { body: [[0, 0.22], [0.0, 0.5], [0.06, 0.6], [0.24, 0.63], [0.52, 0.6], [0.82, 0.52], [0.97, 0.44], [1, 0.32], [0.99, 0.2]], glass: [[0.16, 0.6], [0.3, 0.98], [0.52, 1.0], [0.6, 0.96], [0.74, 0.6]] },
  roadster: { body: [[0, 0.25], [0.01, 0.62], [0.12, 0.7], [0.36, 0.64], [0.44, 0.62], [0.58, 0.66], [0.86, 0.62], [0.98, 0.5], [1, 0.32], [0.98, 0.22]], glass: [[0.5, 0.64], [0.55, 0.88], [0.57, 0.88], [0.6, 0.66]], open: true },
  hatch: { body: [[0, 0.24], [0.0, 0.6], [0.04, 0.64], [0.3, 0.64], [0.62, 0.62], [0.86, 0.55], [0.98, 0.46], [1, 0.32], [0.99, 0.22]], glass: [[0.02, 0.64], [0.06, 0.98], [0.5, 1.0], [0.62, 0.96], [0.76, 0.62]] },
  midengine: { body: [[0, 0.24], [0.0, 0.55], [0.08, 0.62], [0.3, 0.66], [0.5, 0.66], [0.76, 0.48], [0.96, 0.38], [1, 0.3], [0.98, 0.18]], glass: [[0.3, 0.66], [0.4, 0.98], [0.56, 1.0], [0.68, 0.94], [0.78, 0.56]] },
};

export class CarModel {
  readonly root = new THREE.Group();
  private body = new THREE.Group();
  private wheels: THREE.Group[] = [];
  private brake: THREE.MeshStandardMaterial;
  private reverse: THREE.MeshStandardMaterial;
  private head: THREE.MeshStandardMaterial;
  private indicator: THREE.MeshStandardMaterial;
  paint: THREE.MeshPhysicalMaterial;
  headlights: THREE.SpotLight[] = [];
  private glassMat: THREE.MeshPhysicalMaterial;
  private interior: THREE.MeshStandardMaterial;
  lightsOn = false;
  constructor(public spec: VehicleSpec, look: Partial<Look> = {}, private castShadow = true) {
    const L = spec.length, H = spec.height, W = spec.width, rear = -(L - spec.wheelbase) / 2;
    const prof = PROFILES[spec.shape];
    this.paint = new THREE.MeshPhysicalMaterial({ color: look.paint ?? spec.defaultColor, metalness: 0.65, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08 });
    this.glassMat = new THREE.MeshPhysicalMaterial({ color: '#0d1620', metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.55 + (look.tint ?? 0.3) * 0.4, clearcoat: 1 });
    this.interior = new THREE.MeshStandardMaterial({ color: look.interior ?? '#2a2d33', roughness: 0.8 });
    const trim = new THREE.MeshStandardMaterial({ color: '#15181c', roughness: 0.6 });
    const shape = (pts: number[][], h: number) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(rear + x * L, y * h) : s.moveTo(rear + x * L, y * h))); s.closePath(); return s; };
    const bodyH = H * 0.7;
    const bodyGeo = new THREE.ExtrudeGeometry(shape(prof.body.map(([x, y]) => [x, y * (H / bodyH)]), bodyH), { depth: W - 0.12, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 3, curveSegments: 4 });
    bodyGeo.translate(0, 0, -(W - 0.12) / 2);
    const bodyMesh = new THREE.Mesh(bodyGeo, this.paint);
    bodyMesh.castShadow = castShadow; this.body.add(bodyMesh);
    const gW = W * (prof.open ? 0.9 : 0.78);
    const glassGeo = new THREE.ExtrudeGeometry(shape(prof.glass, H), { depth: gW, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2 });
    glassGeo.translate(0, 0, -gW / 2);
    const glass = new THREE.Mesh(glassGeo, this.glassMat);
    this.body.add(glass);
    if (prof.open) { // seats and roll hoops visible in the open roadster
      for (const z of [-0.36, 0.36]) { const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), this.interior); seat.position.set(rear + 0.42 * L, H * 0.62, z); this.body.add(seat); }
    } else {
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(L * 0.35, H * 0.25, gW * 0.9), this.interior); cabin.position.set(rear + 0.45 * L, H * 0.68, 0); this.body.add(cabin);
    }
    // Dashboard for the cockpit camera.
    const dash = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.12, W * 0.8), this.interior); dash.position.set(rear + (spec.shape === 'midengine' ? 0.62 : 0.66) * L, H * 0.72, 0); this.body.add(dash);
    // Lights
    this.head = new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#e8f2ff', emissiveIntensity: 0.4 });
    this.brake = new THREE.MeshStandardMaterial({ color: '#5a0710', emissive: '#ff1f3a', emissiveIntensity: 0.3 });
    this.reverse = new THREE.MeshStandardMaterial({ color: '#dddddd', emissive: '#ffffff', emissiveIntensity: 0 });
    this.indicator = new THREE.MeshStandardMaterial({ color: '#a86a12', emissive: '#ffb02e', emissiveIntensity: 0 });
    const frontX = rear + L - 0.05, backX = rear + 0.02;
    for (const z of [-1, 1]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.42), this.head); hl.position.set(frontX, H * 0.42, z * (W / 2 - 0.3)); this.body.add(hl);
      const bl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.46), this.brake); bl.position.set(backX, H * 0.48, z * (W / 2 - 0.3)); this.body.add(bl);
      const rv = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.14), this.reverse); rv.position.set(backX, H * 0.38, z * (W / 2 - 0.55)); this.body.add(rv);
      const ind = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.1), this.indicator); ind.position.set(frontX - 0.02, H * 0.36, z * (W / 2 - 0.12)); this.body.add(ind);
    }
    const grille = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.12, W * 0.45), trim); grille.position.set(frontX, H * 0.3, 0); this.body.add(grille);
    this.root.add(this.body);
    // Wheels: tyre + rim design, rotated by signed travel / radius.
    const r = spec.wheelRadius;
    const tyreGeo = new THREE.CylinderGeometry(r, r, 0.24, 20).rotateX(Math.PI / 2);
    const tyre = new THREE.MeshStandardMaterial({ color: '#141518', roughness: 0.9 });
    const rimMat = new THREE.MeshStandardMaterial({ color: look.wheel === 'classic' ? '#d8d8d8' : '#b9bec6', metalness: 0.9, roughness: 0.25 });
    for (const [x, z] of [[spec.wheelbase, 1], [spec.wheelbase, -1], [0, 1], [0, -1]]) {
      const steer = new THREE.Group(); steer.position.set(x, r, z * (spec.track / 2));
      const spin = new THREE.Group(); steer.add(spin);
      const t = new THREE.Mesh(tyreGeo, tyre); t.castShadow = castShadow; spin.add(t);
      const rim = this.rim(look.wheel ?? 'aero', r * 0.68, rimMat); rim.position.z = z * 0.125; spin.add(rim);
      this.root.add(steer); this.wheels.push(steer);
    }
  }
  private rim(kind: Look['wheel'], r: number, m: THREE.Material) {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.02, 20).rotateX(Math.PI / 2), m));
    const n = kind === 'spoke' ? 10 : kind === 'classic' ? 16 : 5;
    for (let i = 0; i < n; i++) {
      const s = new THREE.Mesh(new THREE.BoxGeometry(kind === 'classic' ? 0.015 : 0.05, r * 1.9, 0.03), m);
      s.rotation.z = (i / n) * Math.PI; g.add(s);
    }
    return g;
  }
  setPaint(c: string) { this.paint.color.set(c); }
  setHeadlights(on: boolean, scene?: THREE.Object3D) {
    this.lightsOn = on;
    if (on && !this.headlights.length && scene) {
      for (const z of [-1, 1]) {
        const s = new THREE.SpotLight('#eef4ff', 30, 60, 0.45, 0.5, 1.6);
        s.position.set(this.spec.wheelbase + 0.9, 0.6, z * 0.6);
        s.target.position.set(this.spec.wheelbase + 12, -0.5, z * 0.8);
        this.root.add(s, s.target); this.headlights.push(s);
      }
    }
    for (const s of this.headlights) s.visible = on;
    this.head.emissiveIntensity = on ? 3 : 0.4;
  }
  update(pose: { x: number; y: number; z: number; yaw: number; pitch: number; roll: number }, s: CarState, t: number) {
    this.root.position.set(pose.x, pose.y, pose.z);
    this.root.rotation.set(pose.roll, pose.yaw, pose.pitch, 'YZX');
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.rotation.y = i < 2 ? s.steerAngle : 0;
      (w.children[0] as THREE.Group).rotation.z = -s.spin;
    }
    this.brake.emissiveIntensity = s.braking ? 3.5 : this.lightsOn ? 1 : 0.3;
    this.reverse.emissiveIntensity = s.mode === 'R' ? 2.5 : 0;
    this.indicator.emissiveIntensity = Math.abs(s.steer) > 0.6 && Math.abs(s.v) < 8 && Math.floor(t * 2.6) % 2 === 0 ? 2.5 : 0;
  }
  dispose() { this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); } }); this.root.removeFromParent(); }
}
