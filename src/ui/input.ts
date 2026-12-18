// Keyboard, touch and gamepad merged into one analogue input. Held inputs are
// cleared on blur, visibility change, pointer cancel and gamepad disconnect.
export interface Controls { drive: number; brake: number; steer: number; handbrake: boolean }
type Action = 'camera' | 'recover' | 'pause' | 'map' | 'lights' | 'horn' | 'postcard';

export class InputManager {
  private keys = new Set<string>();
  touch = { steer: 0, drive: 0, brake: 0, handbrake: false };
  tilt = { enabled: false, steer: 0 };
  hadInput = false;
  onAction?: (a: Action) => void;
  onAnyInput?: () => void;
  enabled = true;
  private padPrev: boolean[] = [];
  constructor() {
    addEventListener('keydown', (e) => {
      if (isTyping(e.target)) return;
      const k = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(k) && this.enabled) e.preventDefault();
      if (e.repeat) return;
      if (k === 'Escape') return this.onAction?.('pause');
      if (!this.enabled) return;
      this.keys.add(k);
      const map: Record<string, Action> = { KeyC: 'camera', KeyR: 'recover', KeyM: 'map', KeyF: 'lights', KeyH: 'horn', KeyP: 'postcard' };
      if (map[k]) this.onAction?.(map[k]);
      if (/^(Key[WASD]|Arrow|Space)/.test(k)) this.mark();
    });
    addEventListener('keyup', (e) => { this.keys.delete(e.code); if (e.code === 'KeyH') this.horn = false; });
    addEventListener('blur', () => this.clear());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.clear(); });
    addEventListener('gamepaddisconnected', () => this.clear());
    addEventListener('deviceorientation', (e) => { if (this.tilt.enabled && e.gamma !== null) { const landscape = innerWidth > innerHeight; const v = landscape ? (e.beta ?? 0) * (screen.orientation?.angle === 270 ? -1 : 1) : e.gamma; this.tilt.steer = Math.max(-1, Math.min(1, -v / 30)); } });
  }
  horn = false;
  private mark() { if (!this.hadInput) { this.hadInput = true; } this.onAnyInput?.(); }
  clear() { this.keys.clear(); this.touch = { steer: 0, drive: 0, brake: 0, handbrake: false }; this.horn = false; }
  read(): Controls {
    if (!this.enabled) return { drive: 0, brake: 0, steer: 0, handbrake: false };
    const k = this.keys;
    let drive = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    let brake = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    let steer = (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) - (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0);
    let handbrake = k.has('Space');
    this.horn = this.horn || k.has('KeyH');
    drive = Math.max(drive, this.touch.drive); brake = Math.max(brake, this.touch.brake);
    if (this.touch.steer) steer = this.touch.steer;
    if (this.tilt.enabled && !steer) steer = this.tilt.steer;
    handbrake = handbrake || this.touch.handbrake;
    // Gamepads: left stick / d-pad steer, RT/LT analogue pedals.
    for (const pad of navigator.getGamepads?.() ?? []) {
      if (!pad) continue;
      const ax = pad.axes[0] ?? 0;
      if (Math.abs(ax) > 0.12) steer = -Math.sign(ax) * ((Math.abs(ax) - 0.12) / 0.88);
      const rt = pad.buttons[7]?.value ?? 0, lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.05) drive = Math.max(drive, rt);
      if (lt > 0.05) brake = Math.max(brake, lt);
      if (pad.buttons[0]?.pressed) handbrake = true;
      const edges: [number, Action][] = [[3, 'camera'], [2, 'recover'], [9, 'pause'], [8, 'map'], [1, 'lights']];
      for (const [b, a] of edges) { const now = !!pad.buttons[b]?.pressed; if (now && !this.padPrev[b]) this.onAction?.(a); this.padPrev[b] = now; }
      if (rt > 0.05 || lt > 0.05 || Math.abs(ax) > 0.12) this.mark();
    }
    return { drive, brake, steer, handbrake };
  }
}

export function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** On-screen controls: steering on the left, pedals on the right, all simultaneous. */
export function mountTouch(root: HTMLElement, input: InputManager, size: number) {
  root.innerHTML = `
    <div class="tc-steer" aria-label="Steering"><button class="tc-btn" data-k="left" aria-label="Steer left">◀</button><button class="tc-btn" data-k="right" aria-label="Steer right">▶</button></div>
    <div class="tc-pedals"><button class="tc-btn tc-brake" data-k="brake" aria-label="Brake and reverse">Brake</button><button class="tc-btn tc-gas" data-k="gas" aria-label="Accelerate">Gas</button></div>`;
  root.style.setProperty('--tc', `${size}px`);
  const held = new Map<number, string>();
  const apply = () => {
    const v = [...held.values()];
    input.touch.steer = (v.includes('left') ? 1 : 0) - (v.includes('right') ? 1 : 0);
    input.touch.drive = v.includes('gas') ? 1 : 0;
    input.touch.brake = v.includes('brake') ? 1 : 0;
  };
  root.querySelectorAll<HTMLButtonElement>('.tc-btn').forEach((b) => {
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); held.set(e.pointerId, b.dataset.k!); b.classList.add('on'); apply(); input.onAnyInput?.(); });
    const up = (e: PointerEvent) => { held.delete(e.pointerId); b.classList.remove('on'); apply(); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  return () => { held.clear(); apply(); };
}
