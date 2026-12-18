// Tiny DOM helpers and shared accessible components (modal, confirm, toast, menu, tooltip).
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c as any);
  return el;
}
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

let toastRoot: HTMLElement | null = null;
export function toast(msg: string, ms = 3200) {
  toastRoot ??= document.body.appendChild(h('div', { class: 'toast-stack', role: 'status', 'aria-live': 'polite' }));
  const t = toastRoot.appendChild(h('div', { class: 'toast glass' }, msg));
  setTimeout(() => t.remove(), ms);
}

/** Accessible modal with focus trap and Escape to close. */
export function modal(content: HTMLElement, opts: { label: string; wide?: boolean; onClose?: () => void; dismissable?: boolean } = { label: 'Dialog' }) {
  const prev = document.activeElement as HTMLElement | null;
  const box = h('div', { class: `modal glass${opts.wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.label }, content);
  const scrim = h('div', { class: 'scrim' }, box);
  const close = () => { scrim.remove(); document.removeEventListener('keydown', key, true); prev?.focus?.(); opts.onClose?.(); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && opts.dismissable !== false) { e.stopPropagation(); close(); }
    if (e.key === 'Tab') {
      const f = [...box.querySelectorAll<HTMLElement>('button,[href],input,select,textarea,summary,[tabindex]:not([tabindex="-1"])')].filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  document.addEventListener('keydown', key, true);
  if (opts.dismissable !== false) scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
  document.body.append(scrim);
  setTimeout(() => (box.querySelector<HTMLElement>('[autofocus],input,button') ?? box).focus(), 30);
  return { close, box };
}

export function confirmDialog(title: string, body: string, confirmLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; m.close(); resolve(v); } };
    const c = h('div', {}, h('header', {}, h('h2', {}, title)), h('p', { class: 'muted' }, body),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'), h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, autofocus: true, onclick: () => finish(true) }, confirmLabel)));
    const m = modal(c, { label: title, onClose: () => { if (!done) { done = true; resolve(false); } } });
  });
}

export function promptDialog(title: string, label: string, value: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', value, maxlength: 60, 'aria-label': label });
    let done = false;
    const finish = (v: string | null) => { if (!done) { done = true; m.close(); resolve(v); } };
    const form = h('form', { onsubmit: (e: Event) => { e.preventDefault(); finish(input.value.trim() || null); } },
      h('header', {}, h('h2', {}, title)), h('label', { class: 'field' }, label, input),
      h('div', { class: 'row', style: { marginTop: '14px' } }, h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, 'Cancel'), h('button', { type: 'submit', class: 'btn primary' }, 'Save')));
    const m = modal(form, { label: title, onClose: () => { if (!done) { done = true; resolve(null); } } });
    setTimeout(() => { input.focus(); input.select(); }, 40);
  });
}

/** "…" context menu with keyboard support. */
export function contextMenu(anchor: HTMLElement, items: { label: string; run: () => void }[]) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const menu = h('div', { class: 'menu glass', role: 'menu' }, ...items.map((it) => h('button', { role: 'menuitem', onclick: () => { menu.remove(); it.run(); } }, it.label)));
  anchor.parentElement!.style.position = 'relative';
  anchor.parentElement!.append(menu);
  const btns = [...menu.querySelectorAll<HTMLButtonElement>('button')];
  btns[0]?.focus();
  menu.addEventListener('keydown', (e) => {
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
    if (e.key === 'Escape') { menu.remove(); anchor.focus(); }
  });
  setTimeout(() => document.addEventListener('click', function off(e) { if (!menu.contains(e.target as Node)) { menu.remove(); document.removeEventListener('click', off); } }), 0);
}

export function tooltip(trigger: HTMLElement, text: string) {
  const id = 'tt' + Math.random().toString(36).slice(2);
  trigger.setAttribute('aria-describedby', id);
  return h('span', { class: 'tip' }, trigger, h('span', { role: 'tooltip', id }, text));
}

export function fmtDist(m: number, units: 'kmh' | 'mph') {
  if (units === 'mph') { const mi = m / 1609.34; return mi < 0.2 ? `${Math.round(m * 3.28084 / 10) * 10} ft` : `${mi.toFixed(1)} mi`; }
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}
