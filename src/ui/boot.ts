// First-load intro: ~150 glossy particles drift in, orbit, assemble into the
// wheel and catch one glint. Max 900 ms, fewer particles on phones, skipped on
// repeat loads and replaced by a static mark for reduced motion. It never
// delays readiness: the app initialises underneath and the intro just fades.
import { h } from './dom';

export function playIntro(first: boolean, reduced: boolean): Promise<void> {
  const root = h('div', { class: 'boot', role: 'img', 'aria-label': 'CitySpawn' });
  document.body.append(root);
  const finish = () => { root.style.opacity = '0'; setTimeout(() => root.remove(), 380); };
  if (!first || reduced) { root.append(h('img', { src: (import.meta.env.BASE_URL + 'brand/symbol.svg'), alt: '' })); return new Promise((r) => setTimeout(() => { finish(); r(); }, reduced ? 250 : 120)); }
  const c = root.appendChild(h('canvas', { width: 440, height: 440 })) as HTMLCanvasElement;
  const g = c.getContext('2d')!;
  const N = matchMedia('(pointer: coarse)').matches ? 80 : 150;
  const cols = ['#8AD8FF', '#8496FF', '#B9A3FF', '#FFFFFF'];
  // Target shape: wheel ring, spokes and the arrow.
  const targets: [number, number][] = [];
  for (let i = 0; i < N; i++) {
    const k = i / N;
    if (k < 0.62) { const a = k / 0.62 * Math.PI * 2; targets.push([220 + Math.cos(a) * 110, 220 + Math.sin(a) * 110]); }
    else if (k < 0.86) { const t = (k - 0.62) / 0.24; targets.push(t < 0.5 ? [120 + t * 2 * 200, 228 - Math.sin(t * 2 * Math.PI) * 18] : [220, 240 + (t - 0.5) * 2 * 80]); }
    else { const t = (k - 0.86) / 0.14; const s = t < 0.5 ? t * 2 : (1 - t) * 2; targets.push([220 + (t < 0.5 ? s : -s) * 30, 185 + s * 70]); }
  }
  const ps = targets.map(([tx, ty], i) => ({ x: Math.random() * 440, y: Math.random() * 440, tx, ty, r: 2 + Math.random() * 2.5, c: cols[i % cols.length], a: Math.random() * 6.28 }));
  const t0 = performance.now(), D = 900;
  return new Promise((resolve) => {
    const frame = (now: number) => {
      const t = Math.min(1, (now - t0) / D);
      g.clearRect(0, 0, 440, 440);
      const e = 1 - Math.pow(1 - Math.min(1, t / 0.75), 3);
      for (const p of ps) {
        const orbit = (1 - e) * 60, ang = p.a + t * 4;
        const x = p.x + (p.tx - p.x) * e + Math.cos(ang) * orbit * (1 - e);
        const y = p.y + (p.ty - p.y) * e + Math.sin(ang) * orbit * (1 - e);
        const gr = g.createRadialGradient(x - p.r * 0.3, y - p.r * 0.3, 0, x, y, p.r);
        gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.4, p.c); gr.addColorStop(1, 'rgba(11,32,61,0)');
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, p.r, 0, 7); g.fill();
      }
      if (t > 0.75) { // single glint sweep
        const gx = -80 + ((t - 0.75) / 0.25) * 600;
        const gl = g.createLinearGradient(gx - 60, 0, gx + 60, 440);
        gl.addColorStop(0, 'rgba(255,255,255,0)'); gl.addColorStop(0.5, 'rgba(255,255,255,0.35)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
        g.globalCompositeOperation = 'source-atop'; g.fillStyle = gl; g.fillRect(0, 0, 440, 440); g.globalCompositeOperation = 'source-over';
      }
      if (t < 1) requestAnimationFrame(frame); else { finish(); resolve(); }
    };
    requestAnimationFrame(frame);
  });
}
