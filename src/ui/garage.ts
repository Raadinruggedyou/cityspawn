// Garage: rotating, lit platform. Rotate by drag, zoom with wheel/pinch.
import * as THREE from 'three';
import { CarModel, type Look } from '../render/carModel';
import type { VehicleSpec } from '../sim/vehicles';
import type { Stage } from '../render/stage';

export class GarageScene {
  scene = new THREE.Scene();
  model: CarModel | null = null;
  yaw = 0.6; dist = 7.5; private drag = false; private lx = 0; spin = true; interior = false;
  constructor(stage: Stage, canvas: HTMLCanvasElement) {
    const s = this.scene;
    s.environment = stage.scene.environment; s.environmentIntensity = 0.9;
    s.background = new THREE.Color('#07111F');
    s.fog = new THREE.Fog('#07111F', 12, 30);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 64).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#0d1a30', roughness: 0.35, metalness: 0.4 }));
    s.add(floor);
    const plat = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.7, 0.16, 64), new THREE.MeshStandardMaterial({ color: '#15253f', roughness: 0.25, metalness: 0.6 }));
    plat.position.y = 0.08; s.add(plat);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.65, 0.02, 8, 128).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#8496ff', emissive: '#8496ff', emissiveIntensity: 2 }));
    ring.position.y = 0.17; s.add(ring);
    s.add(new THREE.HemisphereLight('#b9c8ff', '#0b1020', 0.6));
    const key = new THREE.SpotLight('#ffffff', 220, 30, 0.6, 0.6, 1.5); key.position.set(4, 8, 5); s.add(key);
    const rim = new THREE.SpotLight('#b9a3ff', 160, 30, 0.7, 0.8, 1.5); rim.position.set(-6, 5, -5); s.add(rim);
    const cy = new THREE.SpotLight('#8ad8ff', 120, 30, 0.7, 0.8, 1.5); cy.position.set(6, 3, -6); s.add(cy);
    canvas.addEventListener('pointerdown', (e) => { if (!this.active) return; this.drag = true; this.lx = e.clientX; this.spin = false; });
    addEventListener('pointerup', () => (this.drag = false));
    addEventListener('pointermove', (e) => { if (this.drag && this.active) { this.yaw -= (e.clientX - this.lx) * 0.008; this.lx = e.clientX; } });
    canvas.addEventListener('wheel', (e) => { if (this.active) { this.dist = Math.max(4, Math.min(12, this.dist + e.deltaY * 0.005)); } }, { passive: true });
  }
  active = false;
  show(spec: VehicleSpec, look: Look) {
    this.model?.dispose();
    this.model = new CarModel(spec, look, false);
    this.model.root.position.set(-spec.wheelbase / 2, 0.16, 0);
    const pivot = new THREE.Group(); pivot.add(this.model.root); this.scene.add(pivot);
    (this as any).pivot?.removeFromParent(); (this as any).pivot = pivot;
  }
  update(stage: Stage, dt: number, reduced: boolean) {
    if (this.spin && !reduced) this.yaw += dt * 0.25;
    const cam = stage.camera;
    if (this.interior && this.model) {
      const sp = this.model.spec;
      cam.position.set(-sp.wheelbase / 2 + sp.wheelbase * 0.42, 0.16 + sp.height * 0.85, 0.36);
      cam.lookAt(5, 0.16 + sp.height * 0.6, 0.36);
    } else {
      cam.position.set(Math.cos(this.yaw) * this.dist, 1.8 + this.dist * 0.08, Math.sin(this.yaw) * this.dist);
      cam.lookAt(0, 0.6, 0);
    }
  }
}
