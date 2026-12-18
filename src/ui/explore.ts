// World map (MapLibre, globe projection), search with disambiguation, pin drop,
// nearest-road preview, direction flip and Spawn Here.
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Bundle MapLibre's worker with its imports so production builds can start it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
try { (maplibregl as any).setWorkerUrl(workerUrl); } catch {}
import { h, toast } from './dom';
import { search, isLatest, reverse, type Place } from '../geo/geocode';
import { store } from '../state/store';

export const MAP_STYLES: Record<string, { label: string; url: string | null; note?: string }> = {
  midnight: { label: 'Midnight', url: 'https://tiles.openfreemap.org/styles/dark' },
  light: { label: 'Light', url: 'https://tiles.openfreemap.org/styles/positron' },
  terrain: { label: 'Terrain', url: 'https://tiles.openfreemap.org/styles/liberty' },
  satellite: { label: 'Satellite', url: null, note: 'Satellite needs a licensed imagery provider; none is configured.' },
};

export class WorldMap {
  map: maplibregl.Map | null = null;
  pin: maplibregl.Marker | null = null;
  carMarker: maplibregl.Marker | null = null;
  failed = '';
  onPick?: (lat: number, lon: number, place: Partial<Place> | null) => void;
  constructor(private el: HTMLElement) {}
  ensure(style = 'midnight') {
    if (this.map || this.failed) return;
    try {
      this.map = new maplibregl.Map({ container: this.el, style: MAP_STYLES[style].url!, center: [10, 25], zoom: 1.6, attributionControl: { compact: true }, maxPitch: 75 });
      this.map.on('style.load', () => { try { (this.map as any).setProjection({ type: 'globe' }); } catch {} this.addLayers(); });
      this.map.on('error', (e: any) => { if (String(e.error?.message ?? '').match(/style|Failed to fetch/i)) this.failed ||= 'Map tiles could not be loaded. Search still works.'; });
      this.map.on('click', (e: any) => this.drop(e.lngLat.lat, e.lngLat.lng, null));
      this.map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    } catch (e) { this.failed = 'Interactive map unavailable on this device (WebGL). Search still works.'; console.warn(e); }
  }
  setStyle(k: string) { const s = MAP_STYLES[k]; if (!s.url) { toast(s.note!); return false; } this.map?.setStyle(s.url); return true; }
  private addLayers() {
    const m = this.map!;
    if (!m.getSource('spawn')) m.addSource('spawn', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    if (!m.getLayer('spawn-line')) m.addLayer({ id: 'spawn-line', type: 'line', source: 'spawn', paint: { 'line-color': '#B9A3FF', 'line-width': 3, 'line-dasharray': [2, 1.5] } });
  }
  drop(lat: number, lon: number, place: Partial<Place> | null) {
    if (!this.map) { this.onPick?.(lat, lon, place); return; }
    this.pin?.remove();
    const el = h('div', { style: { width: '22px', height: '22px', borderRadius: '50% 50% 50% 0', transform: 'rotate(-45deg)', background: 'linear-gradient(135deg,#8AD8FF,#B9A3FF)', border: '2px solid #fff', boxShadow: '0 4px 14px rgba(0,0,0,.4)' } });
    this.pin = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([lon, lat]).addTo(this.map);
    this.onPick?.(lat, lon, place);
  }
  flyTo(lat: number, lon: number, zoom = 16) { this.map?.flyTo({ center: [lon, lat], zoom, speed: 1.6, essential: true }); }
  showSpawn(pin: { lat: number; lon: number }, spawn: { lat: number; lon: number } | null, yawDeg: number) {
    const m = this.map; if (!m) return;
    this.carMarker?.remove();
    const src = m.getSource('spawn') as maplibregl.GeoJSONSource | undefined;
    src?.setData({ type: 'FeatureCollection', features: spawn ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[pin.lon, pin.lat], [spawn.lon, spawn.lat]] } }] : [] });
    if (spawn) {
      const el = h('div', { 'aria-label': 'Car start and direction', style: { width: '34px', height: '34px', display: 'grid', placeItems: 'center' } });
      el.innerHTML = `<svg viewBox="0 0 34 34" width="34" height="34" style="transform:rotate(${yawDeg}deg)"><circle cx="17" cy="17" r="15" fill="#0B203D" stroke="#8AD8FF" stroke-width="2"/><path d="M17 6l7 16-7-4-7 4z" fill="#fff"/></svg>`;
      this.carMarker = new maplibregl.Marker({ element: el }).setLngLat([spawn.lon, spawn.lat]).addTo(m);
    }
  }
  /** Cinematic fly-down toward street level. Resolves when done or skipped. */
  flyDown(lat: number, lon: number, bearing: number, skip: { skipped: boolean }): Promise<void> {
    const m = this.map;
    if (!m) return Promise.resolve();
    return new Promise((res) => {
      // Never let the camera move block the drive: a hidden tab or a map that
      // failed to load would otherwise wait for a 'moveend' that never comes.
      const done = () => { clearInterval(iv); clearTimeout(cap); res(); };
      const iv = setInterval(() => { if (skip.skipped) { try { m.stop(); } catch {} done(); } }, 50);
      const cap = setTimeout(done, 3400);
      m.once('moveend', done);
      try { m.flyTo({ center: [lon, lat], zoom: 18.2, pitch: 72, bearing, duration: 2600, essential: true }); } catch { done(); }
    });
  }
  resize() { this.map?.resize(); }
}

/** Search box with debounced type-ahead, recents, keyboard navigation and stale-result protection. */
export function searchBox(opts: { placeholder: string; onChoose: (p: { name: string; detail: string; lat: number; lon: number; cc: string }) => void; near?: () => { lat: number; lon: number } | undefined; autofocus?: boolean }) {
  const input = h('input', { type: 'search', placeholder: opts.placeholder, 'aria-label': opts.placeholder, role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-controls': 'search-results', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const list = h('div', { class: 'results glass', id: 'search-results', role: 'listbox', hidden: true });
  const status = h('span', { class: 'sr', 'aria-live': 'polite' });
  let items: { name: string; detail: string; lat: number; lon: number; cc: string }[] = [];
  let active = -1, timer = 0;
  const render = (head: string | null) => {
    list.innerHTML = '';
    if (head) list.append(h('div', { class: 'head' }, head));
    items.forEach((it, i) => {
      const o = h('div', { role: 'option', id: `opt${i}`, 'aria-selected': String(i === active), onmousedown: (e: Event) => { e.preventDefault(); choose(i); } },
        h('div', {}, h('div', {}, it.name), h('div', { class: 'sub' }, it.detail || '—')), it.cc ? h('span', { class: 'cc' }, it.cc) : null);
      list.append(o);
    });
    list.hidden = !items.length && !head;
    input.setAttribute('aria-expanded', String(!list.hidden));
    input.setAttribute('aria-activedescendant', active >= 0 ? `opt${active}` : '');
  };
  const choose = (i: number) => { const it = items[i]; if (!it) return; list.hidden = true; input.value = it.name; store.addRecent(it); opts.onChoose(it); };
  const showRecents = () => { items = store.recents().slice(0, 6); active = -1; render(items.length ? 'Recent searches' : null); };
  input.addEventListener('focus', () => { if (!input.value) showRecents(); });
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 150));
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value;
    if (!q.trim()) { showRecents(); return; }
    timer = window.setTimeout(async () => {
      try {
        const r = await search(q, opts.near?.());
        if (!isLatest(r.seq)) return; // a newer query is in flight: never show stale results
        items = r.places.map((p: Place) => ({ name: p.name, detail: p.detail, lat: p.lat, lon: p.lon, cc: p.countryCode }));
        active = items.length ? 0 : -1;
        render(items.length ? null : 'No matches. Try a city, street or coordinates like 35.69, 51.39');
        status.textContent = `${items.length} results`;
      } catch (e: any) { if (e?.name !== 'AbortError') { items = []; render('Search is unavailable right now. You can still drop a pin on the map.'); } }
    }, 280);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); render(null); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); render(null); }
    else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) choose(active); }
    else if (e.key === 'Escape') { list.hidden = true; }
  });
  const field = h('div', { class: 'field glass' }, h('span', { 'aria-hidden': 'true', style: { opacity: '.7' } }, '⌕'), input);
  const el = h('div', { class: 'search' }, field, list, status);
  if (opts.autofocus) setTimeout(() => input.focus(), 60);
  return { el, input, field };
}

export async function placeFor(lat: number, lon: number): Promise<Partial<Place>> {
  const p = await reverse(lat, lon);
  return p ?? { name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, detail: '', countryCode: '' };
}
