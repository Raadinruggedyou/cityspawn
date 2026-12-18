// Engine (pitch follows RPM), road noise (speed) and tyre noise (slip).
// The AudioContext starts only after a user gesture.
import type { VehicleSpec } from '../sim/vehicles';

export class CarAudio {
  ctx: AudioContext | null = null;
  private master!: GainNode; private eng: OscillatorNode[] = []; private engGain!: GainNode; private road!: GainNode; private tyre!: GainNode; private roadFilter!: BiquadFilterNode; private horn?: OscillatorNode; private hornGain!: GainNode;
  volume = 0.7;
  start(spec: VehicleSpec) {
    if (this.ctx) return;
    const C = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
    if (!C) return;
    const ctx = (this.ctx = new C());
    this.master = ctx.createGain(); this.master.gain.value = this.volume; this.master.connect(ctx.destination);
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900 + spec.sound.character * 1400;
    this.engGain.connect(lp); lp.connect(this.master);
    for (const [type, mul, g] of [['sawtooth', 1, 0.35], ['square', 0.5, 0.2], ['triangle', 2, 0.15]] as const) {
      const o = ctx.createOscillator(); o.type = type; const gg = ctx.createGain(); gg.gain.value = g; o.connect(gg); gg.connect(this.engGain); o.start(); (o as any).mul = mul; this.eng.push(o);
    }
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = (gain: GainNode, f: BiquadFilterNode) => { const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true; s.connect(f); f.connect(gain); gain.connect(this.master); s.start(); };
    this.road = ctx.createGain(); this.road.gain.value = 0; this.roadFilter = ctx.createBiquadFilter(); this.roadFilter.type = 'lowpass'; this.roadFilter.frequency.value = 400; src(this.road, this.roadFilter);
    this.tyre = ctx.createGain(); this.tyre.gain.value = 0; const bf = ctx.createBiquadFilter(); bf.type = 'bandpass'; bf.frequency.value = 1800; bf.Q.value = 3; src(this.tyre, bf);
    this.hornGain = ctx.createGain(); this.hornGain.gain.value = 0; this.hornGain.connect(this.master);
    this.spec = spec;
  }
  spec?: VehicleSpec;
  update(rpm: number, speed: number, slip: number, throttle: number, horn: boolean, paused: boolean) {
    if (!this.ctx || !this.spec) return;
    const t = this.ctx.currentTime, cyl = this.spec.sound.cylinders;
    const f = (rpm / 60) * (cyl / 2) * 0.5;
    for (const o of this.eng) o.frequency.setTargetAtTime(f * (o as any).mul, t, 0.03);
    this.engGain.gain.setTargetAtTime(paused ? 0 : 0.05 + throttle * 0.1 + (rpm / this.spec.redline) * 0.05, t, 0.05);
    this.road.gain.setTargetAtTime(paused ? 0 : Math.min(0.25, speed / 120), t, 0.1);
    this.roadFilter.frequency.setTargetAtTime(250 + speed * 20, t, 0.1);
    this.tyre.gain.setTargetAtTime(paused ? 0 : slip * 0.25, t, 0.05);
    if (horn && !this.horn) { const o = this.ctx.createOscillator(); o.type = 'square'; o.frequency.value = 415; const o2 = this.ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 523; o.connect(this.hornGain); o2.connect(this.hornGain); o.start(); o2.start(); this.horn = o; (o as any).pair = o2; this.hornGain.gain.setTargetAtTime(0.08, t, 0.01); }
    if (!horn && this.horn) { this.hornGain.gain.setTargetAtTime(0, t, 0.02); const o = this.horn; setTimeout(() => { o.stop(); (o as any).pair.stop(); }, 100); this.horn = undefined; }
  }
  setVolume(v: number) { this.volume = v; if (this.master) this.master.gain.value = v; }
  suspend() { this.ctx?.suspend(); }
  resume() { this.ctx?.resume(); }
  stop() { this.ctx?.close(); this.ctx = null; this.eng = []; }
}
