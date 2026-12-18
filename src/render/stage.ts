// One renderer, one scene graph per mode, one animation loop (owned by the app).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export type Preset = 'low' | 'medium' | 'high' | 'ultra' | 'auto';
export type TimeOfDay = 'sunrise' | 'morning' | 'afternoon' | 'golden' | 'sunset' | 'blue' | 'night';
export type Weather = 'clear' | 'cloudy' | 'rain' | 'fog' | 'snow';

const TOD: Record<TimeOfDay, { sunEl: number; sun: string; sky: [string, string]; amb: number; sunI: number; night: number; fog: string }> = {
  sunrise: { sunEl: 6, sun: '#ffb27a', sky: ['#f2b8a0', '#5a6fa8'], amb: 0.55, sunI: 1.4, night: 0.35, fog: '#c9a9a4' },
  morning: { sunEl: 28, sun: '#fff2dc', sky: ['#cfe3f5', '#5f93d1'], amb: 0.9, sunI: 2.6, night: 0, fog: '#c6d6e6' },
  afternoon: { sunEl: 52, sun: '#ffffff', sky: ['#d5e7f7', '#4a86cf'], amb: 1.0, sunI: 3.0, night: 0, fog: '#cad9e8' },
  golden: { sunEl: 12, sun: '#ffc47a', sky: ['#f6d1a0', '#6d8fc4'], amb: 0.7, sunI: 2.2, night: 0.1, fog: '#e0c6a6' },
  sunset: { sunEl: 3, sun: '#ff8a5c', sky: ['#f59a77', '#46558f'], amb: 0.5, sunI: 1.3, night: 0.45, fog: '#b98a8a' },
  blue: { sunEl: -4, sun: '#8496ff', sky: ['#5b6fb8', '#0b203d'], amb: 0.42, sunI: 0.25, night: 0.9, fog: '#3a4a78' },
  night: { sunEl: -20, sun: '#8ab0ff', sky: ['#14243f', '#05101e'], amb: 0.22, sunI: 0.08, night: 1, fog: '#0f1a2c' },
};

export class Stage {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(62, 1, 0.1, 4000);
  sun = new THREE.DirectionalLight('#ffffff', 3);
  hemi = new THREE.HemisphereLight('#cfe3ff', '#5a5446', 1);
  sky: THREE.Mesh; skyMat: THREE.ShaderMaterial;
  sea: THREE.Mesh;
  rain: THREE.Points; rainVel = 0;
  night = 0; wet = 0;
  tod: TimeOfDay = 'blue'; weather: Weather = 'clear';
  pixelRatio = 1; maxPixelRatio = 2;
  shadows = true;
  lost = false;
  private frameTimes: number[] = [];
  preset: Preset = 'auto';
  onContextLost?: () => void; onContextRestored?: () => void;

  constructor(public canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.6;
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color() } },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position.z = gl_Position.w; }',
      fragmentShader: 'uniform vec3 top; uniform vec3 bottom; uniform vec3 sunDir; uniform vec3 sunCol; varying vec3 vP; void main(){ float h = clamp(vP.y*1.6+0.08,0.0,1.0); vec3 c = mix(bottom, top, pow(h,0.7)); float s = max(dot(normalize(vP), sunDir),0.0); c += sunCol * (pow(s,600.0)*2.0 + pow(s,8.0)*0.25); gl_FragColor = vec4(c,1.0); }',
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 24, 12), this.skyMat);
    this.sky.frustumCulled = false; this.sky.renderOrder = -1;
    this.scene.add(this.sky, this.sun, this.sun.target, this.hemi);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera; sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90; sc.near = 1; sc.far = 600;
    this.sun.shadow.bias = -0.0005; this.sun.shadow.normalBias = 0.04;
    this.scene.fog = new THREE.Fog('#3a4a78', 250, 1400);
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#2b5675', roughness: 0.12, metalness: 0.2 }));
    this.sea.visible = false;
    this.scene.add(this.sea);
    // Rain / snow particles around the camera.
    const N = 6000, pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { pos[i * 3] = (Math.random() - 0.5) * 80; pos[i * 3 + 1] = Math.random() * 40; pos[i * 3 + 2] = (Math.random() - 0.5) * 80; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.rain = new THREE.Points(g, new THREE.PointsMaterial({ color: '#c9d8f0', size: 0.06, transparent: true, opacity: 0.6, depthWrite: false }));
    this.rain.visible = false; this.rain.frustumCulled = false;
    this.scene.add(this.rain);
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; this.onContextLost?.(); });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.onContextRestored?.(); });
    this.setAtmosphere('blue', 'clear');
    this.resize();
  }

  setPreset(p: Preset) {
    this.preset = p;
    const mobile = matchMedia('(pointer: coarse)').matches;
    const cfg = { low: [0.75, false, 1024], medium: [1, true, 1024], high: [1.5, true, 2048], ultra: [2, true, 4096], auto: [mobile ? 1 : 1.5, !mobile, mobile ? 1024 : 2048] }[p] as [number, boolean, number];
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, cfg[0]);
    this.pixelRatio = this.maxPixelRatio;
    this.shadows = cfg[1];
    this.renderer.shadowMap.enabled = cfg[1];
    this.sun.castShadow = cfg[1];
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); (this.sun.shadow as any).map = null; }
    this.sun.shadow.mapSize.set(cfg[2], cfg[2]);
    this.resize();
  }

  setAtmosphere(tod: TimeOfDay, weather: Weather) {
    this.tod = tod; this.weather = weather;
    const t = TOD[tod];
    const cloudy = weather === 'cloudy' || weather === 'rain' || weather === 'fog' || weather === 'snow';
    const el = (t.sunEl * Math.PI) / 180, az = 2.3;
    const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), -Math.cos(el) * Math.sin(az)).normalize();
    this.skyMat.uniforms.sunDir.value.copy(dir);
    this.skyMat.uniforms.sunCol.value.set(t.sun).multiplyScalar(cloudy ? 0.15 : t.sunEl > -2 ? 1 : 0.2);
    const top = new THREE.Color(t.sky[1]), bottom = new THREE.Color(t.sky[0]);
    if (cloudy) { const grey = new THREE.Color('#8b93a0').multiplyScalar(0.3 + (1 - t.night) * 0.7); top.lerp(grey, 0.7); bottom.lerp(grey, 0.6); }
    this.skyMat.uniforms.top.value.copy(top); this.skyMat.uniforms.bottom.value.copy(bottom);
    this.sun.color.set(t.sun); this.sun.intensity = t.sunI * (cloudy ? 0.35 : 1);
    this.sunDir.copy(dir);
    this.hemi.intensity = t.amb * (cloudy ? 0.85 : 1);
    this.hemi.color.copy(top).lerp(new THREE.Color('#ffffff'), 0.4);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(bottom).lerp(new THREE.Color(t.fog), 0.5);
    fog.near = weather === 'fog' ? 10 : weather === 'rain' || weather === 'snow' ? 60 : 250;
    fog.far = weather === 'fog' ? 180 : weather === 'rain' ? 700 : weather === 'snow' ? 500 : 1400;
    this.night = t.night;
    this.wet = weather === 'rain' ? 1 : tod === 'blue' ? 0.55 : 0;
    this.rain.visible = weather === 'rain' || weather === 'snow';
    const pm = this.rain.material as THREE.PointsMaterial;
    pm.size = weather === 'snow' ? 0.14 : 0.05; pm.color.set(weather === 'snow' ? '#ffffff' : '#b9c9e6');
    this.rainVel = weather === 'snow' ? 1.6 : 18;
    this.renderer.toneMappingExposure = tod === 'night' ? 1.25 : tod === 'blue' ? 1.15 : 1.0;
    this.scene.environmentIntensity = 0.25 + (1 - t.night) * 0.45 + this.wet * 0.2;
  }
  sunDir = new THREE.Vector3(0, 1, 0);

  /** Keep the sun's shadow box, sky and particles centred on the car. */
  follow(x: number, y: number, z: number, dt: number) {
    this.sun.position.set(x + this.sunDir.x * 300, y + Math.max(40, this.sunDir.y * 300), z + this.sunDir.z * 300);
    this.sun.target.position.set(x, y, z);
    this.sky.position.copy(this.camera.position);
    this.sea.position.set(this.camera.position.x, 0, this.camera.position.z);
    if (this.rain.visible) {
      this.rain.position.set(this.camera.position.x, this.camera.position.y - 20, this.camera.position.z);
      const p = this.rain.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) { let yy = p.getY(i) - this.rainVel * dt; if (yy < 0) yy += 40; p.setY(i, yy); if (this.weather === 'snow') p.setX(i, p.getX(i) + Math.sin(yy + i) * 0.01); }
      p.needsUpdate = true;
    }
  }

  resize() {
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  /** Adaptive resolution toward 60 fps (desktop) or 30 fps (mobile). */
  adapt(dtMs: number) {
    this.frameTimes.push(dtMs);
    if (this.frameTimes.length < 90) return;
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    const p90 = sorted[Math.floor(sorted.length * 0.9)];
    this.frameTimes = [];
    const target = matchMedia('(pointer: coarse)').matches ? 33.4 : 16.9;
    if (p90 > target * 1.25 && this.pixelRatio > 0.6) { this.pixelRatio = Math.max(0.6, this.pixelRatio - 0.15); this.resize(); }
    else if (p90 < target * 0.8 && this.pixelRatio < this.maxPixelRatio) { this.pixelRatio = Math.min(this.maxPixelRatio, this.pixelRatio + 0.1); this.resize(); }
  }

  render(scene: THREE.Scene = this.scene) { if (!this.lost) this.renderer.render(scene, this.camera); }
}
