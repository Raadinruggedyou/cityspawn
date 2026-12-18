// The landing backdrop is rendered live: a silver coupe parked on a
// rain-darkened street at blue hour. An illustrative street, not a real place.
import * as THREE from 'three';
import { CarModel } from './carModel';
import { vehicle } from '../sim/vehicles';
import { facadeTexture, rng } from '../world/textures';
import type { Stage } from './stage';

export class LandingScene {
  scene = new THREE.Scene();
  car: CarModel;
  private t = 0;
  constructor(stage: Stage) {
    const s = this.scene;
    s.environment = stage.scene.environment;
    s.environmentIntensity = 0.55;
    s.background = new THREE.Color('#0d1b38');
    s.fog = new THREE.Fog('#1a2a55', 20, 140);
    const sky = stage.sky.clone(); s.add(sky); (sky as any).isLandingSky = true; this.sky = sky;
    s.add(new THREE.HemisphereLight('#7f93d8', '#1b1b22', 0.9));
    const moon = new THREE.DirectionalLight('#9fb2ff', 0.6); moon.position.set(-30, 40, 20); s.add(moon);
    // Wet asphalt with reflections from the environment and lamps.
    const road = new THREE.Mesh(new THREE.PlaneGeometry(400, 14).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#1d2129', roughness: 0.18, metalness: 0.55 }));
    s.add(road);
    const walk = new THREE.MeshStandardMaterial({ color: '#4a4c52', roughness: 0.35, metalness: 0.2 });
    for (const z of [-9, 9]) { const w = new THREE.Mesh(new THREE.BoxGeometry(400, 0.15, 4), walk); w.position.set(0, 0.07, z); s.add(w); }
    const dash = new THREE.MeshStandardMaterial({ color: '#d9dde3', roughness: 0.5, emissive: '#222' });
    for (let x = -200; x < 200; x += 8) { const d = new THREE.Mesh(new THREE.PlaneGeometry(3, 0.14).rotateX(-Math.PI / 2), dash); d.position.set(x, 0.01, 0); s.add(d); }
    // Facades with warm windows.
    const f = facadeTexture('continental');
    const r = rng(42);
    for (const side of [-1, 1]) for (let x = -120; x < 120;) {
      const w = 9 + r() * 10, hgt = 12 + r() * 18;
      const map = f.map.clone(); map.repeat.set(w / 4, hgt / 3.2 / 8); map.needsUpdate = true;
      const em = f.emissive.clone(); em.repeat.copy(map.repeat); em.offset.set(r(), r()); em.needsUpdate = true;
      const m = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(0.08 + r() * 0.05, 0.15, 0.42 + r() * 0.2), map, emissiveMap: em, emissive: '#ffd9a0', emissiveIntensity: 1.4, roughness: 0.8 });
      const b = new THREE.Mesh(new THREE.BoxGeometry(w - 0.4, hgt, 10), m);
      b.position.set(x + w / 2, hgt / 2, side * 16); s.add(b);
      x += w;
    }
    // Lamps with real light pools.
    const pole = new THREE.MeshStandardMaterial({ color: '#2a2e35', metalness: 0.6, roughness: 0.4 });
    const head = new THREE.MeshStandardMaterial({ color: '#fff', emissive: '#ffcf87', emissiveIntensity: 4 });
    for (const [x, z] of [[-14, -7.6], [10, 7.6], [34, -7.6], [-38, 7.6]]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 6.5, 8), pole); p.position.set(x, 3.25, z); s.add(p);
      const hd = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.15, 0.8), head); hd.position.set(x, 6.5, z * 0.88); s.add(hd);
      const l = new THREE.PointLight('#ffcf87', 40, 22, 1.6); l.position.set(x, 6.2, z * 0.88); s.add(l);
    }
    this.car = new CarModel(vehicle('coupe'), { paint: '#c9ced6', wheel: 'aero', interior: '#2a2d33', tint: 0.4 }, false);
    this.car.root.position.set(-1.35, 0, 2.2);
    this.car.root.rotation.y = 0.0;
    s.add(this.car.root);
    const glow = new THREE.SpotLight('#cfe0ff', 80, 30, 0.6, 0.7, 1.5); glow.position.set(4, 9, 8); glow.target = this.car.root; s.add(glow);
  }
  sky: THREE.Object3D;
  update(stage: Stage, dt: number, reduced: boolean) {
    this.t += reduced ? 0 : dt;
    const a = 0.55 + Math.sin(this.t * 0.06) * 0.25;
    const cam = stage.camera;
    cam.position.set(Math.cos(a) * 9 + 1, 1.5 + Math.sin(this.t * 0.1) * 0.15, Math.sin(a) * 9 + 2);
    cam.lookAt(0.2, 0.75, 2.2);
    this.sky.position.copy(cam.position);
  }
}
