// Procedural, deterministic canvas textures. No external art is needed.
import * as THREE from 'three';
import type { ArchStyle } from '../geo/region';

const cache = new Map<string, THREE.Texture>();
function canvas(w: number, h: number) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
export function rng(seed: number) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

/** Lane markings along V (one texture tile = 12 m), lanes across U. */
export function roadTexture(lanes: number, oneway: boolean, center: 'yellow' | 'white', major: boolean, aniso: number) {
  const key = `road:${lanes}:${oneway}:${center}:${major}`;
  if (cache.has(key)) return cache.get(key)!;
  const W = 256, H = 256, c = canvas(W, H), g = c.getContext('2d')!;
  g.fillStyle = '#5d6168'; g.fillRect(0, 0, W, H);
  const r = rng(lanes * 31 + (oneway ? 7 : 0));
  for (let i = 0; i < 2600; i++) { const v = 70 + r() * 40; g.fillStyle = `rgba(${v},${v},${v + 4},0.35)`; g.fillRect(r() * W, r() * H, 2, 2); }
  // tyre polish in each lane
  for (let l = 0; l < lanes; l++) { const x = ((l + 0.5) / lanes) * W; g.fillStyle = 'rgba(30,32,36,0.18)'; g.fillRect(x - W / lanes * 0.3, 0, W / lanes * 0.18, H); g.fillRect(x + W / lanes * 0.12, 0, W / lanes * 0.18, H); }
  const line = (x: number, col: string, dashed: boolean, w = 3) => { g.fillStyle = col; if (dashed) { g.fillRect(x - w / 2, 0, w, H * 0.25); g.fillRect(x - w / 2, H * 0.5, w, H * 0.25); } else g.fillRect(x - w / 2, 0, w, H); };
  const white = '#e9ecef', yellow = '#e7b93c';
  if (lanes >= 2 || oneway) { line(5, white, false, 3); line(W - 5, white, false, 3); }
  for (let l = 1; l < lanes; l++) {
    const x = (l / lanes) * W;
    const isCenter = !oneway && l === lanes / 2;
    if (isCenter) {
      const col = center === 'yellow' ? yellow : white;
      if (major || center === 'yellow') { line(x - 3, col, false, 2.5); line(x + 3, col, false, 2.5); } else line(x, col, true, 3);
    } else if (!oneway && lanes % 2 === 1 && l === Math.floor(lanes / 2)) line(x, center === 'yellow' ? yellow : white, true, 3);
    else line(x, white, true, 2.5);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; t.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, t);
  return t;
}

export function plainTexture(kind: 'asphalt' | 'concrete' | 'grass' | 'sand' | 'water' | 'cobble' | 'ground', aniso: number) {
  const key = 'plain:' + kind;
  if (cache.has(key)) return cache.get(key)!;
  const c = canvas(128, 128), g = c.getContext('2d')!;
  const base = { asphalt: '#5a5e65', concrete: '#a9a8a2', grass: '#55704a', sand: '#d8c79f', water: '#2c5a7a', cobble: '#7d746b', ground: '#ededed' }[kind]; // 'ground' is neutral: the mesh colours tint it
  g.fillStyle = base; g.fillRect(0, 0, 128, 128);
  const r = rng(kind.length * 977);
  for (let i = 0; i < 1500; i++) { const a = r() * 0.25; g.fillStyle = r() > 0.5 ? `rgba(255,255,255,${a * 0.4})` : `rgba(0,0,0,${a})`; g.fillRect(r() * 128, r() * 128, 2, 2); }
  if (kind === 'concrete') { g.strokeStyle = 'rgba(0,0,0,0.18)'; for (let i = 0; i < 128; i += 32) { g.beginPath(); g.moveTo(0, i); g.lineTo(128, i); g.stroke(); } }
  if (kind === 'cobble') { g.strokeStyle = 'rgba(40,30,25,0.5)'; for (let y = 0; y < 128; y += 10) for (let x = (y / 10) % 2 * 6; x < 128; x += 12) g.strokeRect(x, y, 11, 9); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; t.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, t);
  return t;
}

export interface Facade { map: THREE.Texture; emissive: THREE.Texture }
/** Window grid facade per style. One tile = 4 m wide x 1 floor. Atlas row 0..3 = variants. */
export function facadeTexture(style: ArchStyle): Facade {
  const key = 'facade:' + style;
  if (cache.has(key)) return cache.get(key) as any;
  const W = 512, H = 512, c = canvas(W, H), g = c.getContext('2d')!, ce = canvas(W, H), ge = ce.getContext('2d')!;
  ge.fillStyle = '#000'; ge.fillRect(0, 0, W, H);
  const r = rng(style.length * 131 + 7);
  const cols = 4, rows = 8; // cell = one bay x one floor
  const cw = W / cols, rh = H / rows;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H); // tinted by vertex colour
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const ox = x * cw, oy = y * rh;
    // subtle wall noise
    for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(0,0,0,${r() * 0.05})`; g.fillRect(ox + r() * cw, oy + r() * rh, 3, 3); }
    let wx = cw * 0.22, ww = cw * 0.56, wy = rh * 0.22, wh = rh * 0.56;
    if (style === 'gulf') { wx = cw * 0.05; ww = cw * 0.9; wy = rh * 0.1; wh = rh * 0.8; }
    if (style === 'japan') { wx = cw * 0.12; ww = cw * 0.76; wy = rh * 0.25; wh = rh * 0.45; }
    if (style === 'french' || style === 'continental') { wx = cw * 0.3; ww = cw * 0.4; wy = rh * 0.15; wh = rh * 0.65; }
    if (style === 'persian') { wx = cw * 0.25; ww = cw * 0.5; wy = rh * 0.25; wh = rh * 0.5; }
    if (style === 'mediterranean') { wx = cw * 0.32; ww = cw * 0.36; wy = rh * 0.18; wh = rh * 0.6; }
    const tone = 40 + r() * 40;
    g.fillStyle = `rgb(${tone * 0.6},${tone * 0.75},${tone})`;
    g.fillRect(ox + wx, oy + wy, ww, wh);
    // reflection gradient
    const gr = g.createLinearGradient(ox + wx, oy + wy, ox + wx + ww, oy + wy + wh);
    gr.addColorStop(0, 'rgba(180,200,230,0.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(ox + wx, oy + wy, ww, wh);
    // frames, shutters, balconies
    g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 2; g.strokeRect(ox + wx, oy + wy, ww, wh);
    if (style === 'mediterranean' && r() > 0.3) { g.fillStyle = r() > 0.5 ? '#3f6b4a' : '#6b4a2f'; g.fillRect(ox + wx - ww * 0.35, oy + wy, ww * 0.33, wh); g.fillRect(ox + wx + ww * 1.02, oy + wy, ww * 0.33, wh); }
    if ((style === 'french' || style === 'mediterranean' || style === 'persian') && r() > 0.5) { g.fillStyle = 'rgba(30,30,35,0.8)'; g.fillRect(ox + wx - 4, oy + wy + wh - 6, ww + 8, 3); for (let k = 0; k < 6; k++) g.fillRect(ox + wx - 2 + (k * (ww + 4)) / 5, oy + wy + wh - 18, 1.5, 14); }
    if (style === 'uk' || style === 'us') { g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(ox + wx, oy + wy + wh / 2 - 1, ww, 2); g.fillRect(ox + wx + ww / 2 - 1, oy + wy, 2, wh); }
    if (style === 'japan' && r() > 0.7) { g.fillStyle = 'rgba(220,220,225,0.9)'; g.fillRect(ox + 4, oy + wy + wh + 4, cw - 8, 4); }
    // night windows (deterministic ~45%)
    if (r() < 0.45) { const w = 150 + r() * 90; ge.fillStyle = `rgb(${w},${w * 0.78},${w * 0.45})`; ge.fillRect(ox + wx + 2, oy + wy + 2, ww - 4, wh - 4); }
    // floor band
    g.fillStyle = 'rgba(0,0,0,0.08)'; g.fillRect(ox, oy + rh - 3, cw, 3);
  }
  const map = new THREE.CanvasTexture(c), emissive = new THREE.CanvasTexture(ce);
  for (const t of [map, emissive]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; }
  const f = { map, emissive };
  cache.set(key, f as any);
  return f;
}

export function labelTexture(text: string, bg: string, fg: string, shape: 'circle' | 'octagon' | 'rect' = 'rect') {
  const key = `label:${text}:${bg}:${fg}:${shape}`;
  if (cache.has(key)) return cache.get(key)!;
  const c = canvas(128, 128), g = c.getContext('2d')!;
  g.fillStyle = bg;
  if (shape === 'circle') { g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(64, 64, 46, 0, Math.PI * 2); g.fill(); }
  else if (shape === 'octagon') { g.beginPath(); for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + (i * Math.PI) / 4; g.lineTo(64 + 62 * Math.cos(a), 64 + 62 * Math.sin(a)); } g.fill(); }
  else { g.fillRect(4, 4, 120, 120); }
  g.fillStyle = fg; g.font = `bold ${text.length > 3 ? 30 : 48}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 64, 66);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, t);
  return t;
}
