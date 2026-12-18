// Local-first persistence. Guest data never leaves the device unless the
// player signs in and chooses cloud saves. Nothing here is sent to analytics.
import type { Look } from '../render/carModel';
import type { TimeOfDay, Weather, Preset } from '../render/stage';
import type { CamMode } from '../render/camera';

export interface SavedSpot {
  id: string; nickname: string; createdAt: number;
  lat: number; lon: number; y: number; yaw: number; roadId: number; street: string; place: string; country: string;
  car: string; camera: CamMode; tod: TimeOfDay; weather: Weather; dataVersion: string; dev?: boolean;
}
export interface Settings { steer: number; volume: number; reducedMotion: boolean; preset: Preset; units: 'auto' | 'kmh' | 'mph'; touchSize: number; tilt: boolean; traffic: number; flyDown: boolean; hints: boolean }
export interface Stats { distanceM: number; countries: string[]; places: string[]; streets: string[]; drives: number }

const P = 'cityspawn.';
function get<T>(k: string, d: T): T { try { const v = localStorage.getItem(P + k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } }
function set(k: string, v: unknown) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch {} }

export const DEFAULT_SETTINGS: Settings = { steer: 1, volume: 0.7, reducedMotion: matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, preset: 'auto', units: 'auto', touchSize: 84, tilt: false, traffic: 0.4, flyDown: true, hints: true };

export const store = {
  settings(): Settings { return { ...DEFAULT_SETTINGS, ...get<Partial<Settings>>('settings', {}) }; },
  saveSettings(s: Settings) { set('settings', s); },
  last(): SavedSpot | null { return get<SavedSpot | null>('last', null); },
  setLast(s: SavedSpot) { set('last', s); },
  saved(): SavedSpot[] { return get<SavedSpot[]>('saved', []); },
  addSaved(s: SavedSpot) { set('saved', [s, ...this.saved()].slice(0, 200)); },
  renameSaved(id: string, nickname: string) { set('saved', this.saved().map((s) => (s.id === id ? { ...s, nickname } : s))); },
  deleteSaved(id: string) { set('saved', this.saved().filter((s) => s.id !== id)); },
  recents(): { name: string; detail: string; lat: number; lon: number; cc: string; at: number }[] { return get('recents', []); },
  addRecent(r: { name: string; detail: string; lat: number; lon: number; cc: string }) { set('recents', [{ ...r, at: Date.now() }, ...this.recents().filter((x) => x.name !== r.name || x.detail !== r.detail)].slice(0, 12)); },
  clearRecents() { set('recents', []); },
  car(): string { return get<{ id: string }>('car', { id: 'coupe' }).id; },
  setCar(id: string) { set('car', { id }); },
  looks(): Record<string, Look & { name?: string }> { return get('looks', {}); },
  setLook(id: string, look: Look & { name?: string }) { set('looks', { ...this.looks(), [id]: look }); },
  stats(): Stats { return { distanceM: 0, countries: [], places: [], streets: [], drives: 0, ...get<Partial<Stats>>('stats', {}) }; },
  setStats(s: Stats) { set('stats', s); },
  seenIntro(): boolean { return get<boolean>('intro', false); },
  setSeenIntro() { set('intro', true); },
  /** Delete all local history and saves (privacy control). */
  wipe() { for (const k of Object.keys(localStorage)) if (k.startsWith(P)) localStorage.removeItem(k); },
};

/**
 * Free daily allowance: exactly 300 s of active driving per UTC day.
 * Counts only while the player is in control of a running drive. Persisted on
 * every tick so refreshes don't reset it. Signed-in players use the server copy.
 */
export class Allowance {
  static DAILY_MS = 300_000;
  private state: { day: string; usedMs: number };
  private lastPersist = 0;
  constructor(private now: () => number = Date.now, private storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null) {
    this.state = this.load();
  }
  static dayOf(ms: number) { return new Date(ms).toISOString().slice(0, 10); }
  static nextResetMs(ms: number) { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); }
  private load() {
    const today = Allowance.dayOf(this.now());
    try { const v = JSON.parse(this.storage?.getItem(P + 'allowance') ?? 'null'); if (v && v.day === today && typeof v.usedMs === 'number') return v; } catch {}
    return { day: today, usedMs: 0 };
  }
  private rollover() { const today = Allowance.dayOf(this.now()); if (this.state.day !== today) this.state = { day: today, usedMs: 0 }; }
  get remainingMs() { this.rollover(); return Math.max(0, Allowance.DAILY_MS - this.state.usedMs); }
  /** Add active driving time; returns remaining ms. */
  tick(dtMs: number) {
    this.rollover();
    this.state.usedMs = Math.min(Allowance.DAILY_MS, this.state.usedMs + Math.max(0, Math.min(dtMs, 250)));
    if (this.now() - this.lastPersist > 1000 || this.state.usedMs >= Allowance.DAILY_MS) this.persist();
    return this.remainingMs;
  }
  persist() { this.lastPersist = this.now(); try { this.storage?.setItem(P + 'allowance', JSON.stringify(this.state)); } catch {} }
  /** Server value wins for signed-in players. */
  syncFromServer(usedMs: number, day: string) { if (day === Allowance.dayOf(this.now())) { this.state = { day, usedMs: Math.max(usedMs, this.state.usedMs) }; this.persist(); } }
}

export interface Entitlements { unlimited: boolean; dayPassUntil: number | null; cars: string[]; checkedAt: number }
export const NO_ENTITLEMENTS: Entitlements = { unlimited: false, dayPassUntil: null, cars: [], checkedAt: 0 };
export function hasUnlimitedDriving(e: Entitlements, now = Date.now()) { return e.unlimited || (e.dayPassUntil !== null && e.dayPassUntil > now); }
