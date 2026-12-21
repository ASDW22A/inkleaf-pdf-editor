// SPDX-License-Identifier: GPL-3.0-or-later
// Quick Access Toolbar (fork feature): a slim strip of pinned buttons in the
// title bar, left of the document tabs, like Foxit's.
//
// There is no hand-made list of commands here: the catalog is read from the
// live DOM (buttons marked data-command, data-tool or data-menu), so a button
// that upstream adds shows up by itself. A pinned button carries its source's
// data-* attribute, so app.ts's delegated click handler runs it.

import { MENU } from '../shared/commands';
import { t } from '../shared/i18n';
import { h, icon, modal } from './ui';
import { logCaught } from './debug-log';

export type QatKind = 'command' | 'tool' | 'menu';

export interface QatItem {
  kind: QatKind;
  id: string;
}

const STORE_KEY = 'inkleaf.qat.v1';
const KINDS: QatKind[] = ['command', 'tool', 'menu'];

/** Foxit-parity starting set, used only when nothing is stored yet. */
export const DEFAULTS: QatItem[] = [
  { kind: 'command', id: 'save' },
  { kind: 'command', id: 'undo' },
  { kind: 'command', id: 'redo' },
  { kind: 'command', id: 'print' },
];

const same = (a: QatItem, b: QatItem) => a.kind === b.kind && a.id === b.id;
const cloneItem = (item: QatItem): QatItem => ({ kind: item.kind, id: item.id });
const attrOf = (kind: QatKind) => `data-${kind}`;

/** The app menu's own words for each command, for a button that only carries an
 *  icon: a pinned entry would otherwise show its id (`convert-to-pdf`) instead
 *  of the name the menu gives it. */
let commandLabels: Map<string, string> | null = null;
function menuLabel(item: QatItem): string | null {
  if (item.kind !== 'command') return null;
  if (!commandLabels) {
    commandLabels = new Map();
    for (const section of MENU) {
      for (const entry of section.items) {
        if (entry === 'separator' || commandLabels.has(entry.command)) continue;
        commandLabels.set(entry.command, entry.label);
      }
    }
  }
  const label = commandLabels.get(item.id);
  return label ? t(label) : null;
}

/** The words on a button, without its shortcut key and with its parts spaced. */
function visibleText(el: HTMLElement): string {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('kbd').forEach((key) => key.remove());
  return [...copy.childNodes]
    .map((node) => (node.textContent ?? '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What to call a catalog button: its own title, else the words on it, else its
 *  menu name, and only then the raw id. */
function nameOf(el: HTMLElement, item: QatItem): string {
  const own = el.getAttribute('title') ?? el.getAttribute('aria-label');
  if (own) return own;
  const visible = visibleText(el);
  if (visible) return visible;
  return menuLabel(item) ?? item.id;
}
const keyOf = (item: QatItem) => `${item.kind}:${item.id}`;

function isItem(value: unknown): value is QatItem {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return KINDS.includes(v.kind as QatKind) && typeof v.id === 'string' && v.id !== '';
}

/** The pinned items, in order. Defaults show until the user changes anything. */
export function loadQat(): QatItem[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw === null) return DEFAULTS.map(cloneItem);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULTS.map(cloneItem);
    return parsed.filter(isItem).map(cloneItem);
  } catch (err) {
    logCaught('qat.ts loadQat', err);
    return DEFAULTS.map(cloneItem);
  }
}

export function saveQat(items: QatItem[]): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(items.map(cloneItem)));
  } catch (err) {
    logCaught('qat.ts saveQat', err);
    // only a convenience: it's just not remembered
  }
}

export function isPinned(item: QatItem): boolean {
  return loadQat().some((x) => same(x, item));
}

/** Adds the item, or takes it off. Returns true when it is now pinned. */
export function togglePinned(item: QatItem): boolean {
  const items = loadQat();
  const at = items.findIndex((x) => same(x, item));
  if (at >= 0) items.splice(at, 1);
  else items.push(cloneItem(item));
  saveQat(items);
  return at < 0;
}

// --- the catalog -----------------------------------------------------------------

interface Entry {
  item: QatItem;
  title: string;
  iconNode: Node | null;
  disabled: boolean;
  pressed: boolean;
}

/** Last known look of each button, so a pinned item keeps its icon when its
 *  source is off screen (the ribbon shows one tab at a time). */
const remembered = new Map<string, Entry>();

export function itemOf(el: Element | null): QatItem | null {
  if (!el) return null;
  for (const kind of KINDS) {
    const id = el.getAttribute(attrOf(kind));
    if (id) return { kind, id };
  }
  return null;
}

/** Reads every marked button in the window, once per kind+id. */
function catalog(): Entry[] {
  const found = new Map<string, Entry>();
  for (const kind of KINDS) {
    for (const el of document.querySelectorAll<HTMLElement>(`button[${attrOf(kind)}]`)) {
      if (el.closest('#qat') || el.closest('#menus')) continue;
      const id = el.getAttribute(attrOf(kind));
      if (!id) continue;
      const item: QatItem = { kind, id };
      const key = keyOf(item);
      if (found.has(key)) continue;
      const source = el.querySelector<Element>('svg.icon, [data-icon]');
      const entry: Entry = {
        item,
        title: nameOf(el, item),
        iconNode: source ? source.cloneNode(true) : null,
        disabled: (el as HTMLButtonElement).disabled === true,
        pressed: el.getAttribute('aria-pressed') === 'true',
      };
      found.set(key, entry);
      remembered.set(key, entry);
    }
  }
  return [...found.values()];
}

function entryFor(item: QatItem): Entry {
  return remembered.get(keyOf(item)) ?? {
    item,
    title: item.id,
    iconNode: null,
    disabled: false,
    pressed: false,
  };
}

/** The live source button for an item, outside the QAT itself. */
function sourceOf(item: QatItem): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`button[${attrOf(item.kind)}]`)) {
    if (el.closest('#qat') || el.closest('#menus')) continue;
    if (el.getAttribute(attrOf(item.kind)) === item.id) return el;
  }
  return null;
}

/** Runs a pinned item through its source button, so app.ts handles it as usual. */
function runItem(item: QatItem): void {
  const source = sourceOf(item);
  if (!source || (source as HTMLButtonElement).disabled) return;
  source.click();
}

// --- the strip -------------------------------------------------------------------

let hostEl: HTMLElement | null = null;
let resizeHooked = false;
let observedWidth = -1;

function makeButton(entry: Entry): HTMLButtonElement {
  const b = h('button', {
    class: 'qat-btn',
    type: 'button',
    title: entry.title,
    'aria-label': entry.title,
    [attrOf(entry.item.kind)]: entry.item.id,
  });
  b.append(entry.iconNode ? entry.iconNode.cloneNode(true) : icon('circle'));
  if (entry.pressed) b.setAttribute('aria-pressed', 'true');
  if (entry.disabled) b.disabled = true;
  return b;
}

function arrowButton(name: string, title: string, action: () => void, disabled: boolean): HTMLButtonElement {
  const b = h('button', { class: 'qat-btn', type: 'button', title, 'aria-label': title }, icon(name));
  b.disabled = disabled;
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    action();
  });
  return b;
}

/** Puts the strip in the title bar, collapsing what does not fit into ». */
export function renderQat(target?: HTMLElement): void {
  const host = target ?? hostEl ?? document.getElementById('qat');
  if (!host) return;
  hostEl = host;
  if (!resizeHooked) {
    resizeHooked = true;
    window.addEventListener('resize', () => renderQat());
    // The title bar is still narrow while the window boots, so measure again
    // when its width settles, or buttons that fit would stay in the ».  
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver((entries) => {
        const width = Math.round(entries[0].contentRect.width);
        if (width === observedWidth) return;
        observedWidth = width;
        renderQat();
      }).observe(host);
    }
  }
  catalog();
  const visible = loadQat().map((item) => makeButton(entryFor(item)));
  const customize = h('button', {
    class: 'qat-btn qat-customize',
    type: 'button',
    title: t('Customize Quick Access Toolbar…'),
    'aria-label': t('Customize Quick Access Toolbar…'),
  }, icon('chevron-down'));
  customize.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    showPopup(customize, (menu) => {
      menu.append(menuEntry(t('Customize Quick Access Toolbar…'), () => openCustomize(), icon('settings-2')));
    });
  });

  host.replaceChildren(...visible, customize);
  collapseIntoMore(host, visible, customize);
}

/** What does not fit goes behind ». The measuring waits one frame: at boot the
 *  title bar can be narrower than it ends up, and a wrong width would hide
 *  buttons that fit. */
let measureFrame = 0;

function collapseIntoMore(host: HTMLElement, visible: HTMLButtonElement[], customize: HTMLButtonElement): void {
  cancelAnimationFrame(measureFrame);
  measureFrame = requestAnimationFrame(() => {
    if (!host.isConnected || host.clientWidth <= 0) return;
    if (host.scrollWidth <= host.clientWidth) return;
    const hidden: HTMLButtonElement[] = [];
    const more = h('button', {
      class: 'qat-btn qat-more',
      type: 'button',
      title: t('More Quick Access Toolbar buttons'),
      'aria-label': t('More Quick Access Toolbar buttons'),
    }, '»');
    host.insertBefore(more, customize);
    while (visible.length && host.scrollWidth > host.clientWidth) {
      const gone = visible.pop()!;
      hidden.unshift(gone);
      gone.remove();
    }
    more.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showPopup(more, (menu) => {
        for (const b of hidden) {
          const item = itemOf(b);
          if (!item) continue;
          const source = sourceOf(item);
          menu.append(menuEntry(b.title, () => runItem(item), b.querySelector('svg.icon'),
            !source || (source as HTMLButtonElement).disabled));
        }
        menu.append(h('div', { class: 'menu-separator' }));
        menu.append(menuEntry(t('Customize Quick Access Toolbar…'), () => openCustomize(), icon('settings-2')));
      });
    });
  });
}

// --- a small popup, using the app's menu look ------------------------------------

let popupEl: HTMLElement | null = null;

function closePopup(): void {
  popupEl?.remove();
  popupEl = null;
  document.removeEventListener('pointerdown', onPopupPointer, true);
  document.removeEventListener('keydown', onPopupKey, true);
}

function onPopupPointer(e: PointerEvent): void {
  const target = e.target as HTMLElement;
  if (popupEl && !target.closest('.menu') && !target.closest('#qat')) closePopup();
}

function onPopupKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') closePopup();
}

function menuEntry(label: string, action: () => void, iconNode: Node | null, disabled = false): HTMLElement {
  const b = h('button', { class: 'menu-item', type: 'button', role: 'menuitem', disabled },
    iconNode ? iconNode.cloneNode(true) : h('span', { class: 'icon' }),
    h('span', { class: 'menu-label' }, label));
  b.addEventListener('click', () => {
    closePopup();
    action();
  });
  return b;
}

function showPopup(anchor: HTMLElement, build: (menu: HTMLElement) => void): void {
  const wasOpen = popupEl !== null;
  closePopup();
  if (wasOpen) return;
  const menu = h('div', { class: 'menu qat-menu', role: 'menu' });
  build(menu);
  document.getElementById('menus')!.append(menu);
  popupEl = menu;
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  const below = window.innerHeight - r.bottom - 14;
  const up = menu.offsetHeight > below && r.top > below;
  menu.style.top = up ? `${Math.max(8, r.top - menu.offsetHeight - 6)}px` : `${r.bottom + 4}px`;
  menu.querySelector<HTMLElement>('.menu-item')?.focus();
  document.addEventListener('pointerdown', onPopupPointer, true);
  document.addEventListener('keydown', onPopupKey, true);
}

// --- Customize… ------------------------------------------------------------------

/** Lists every catalog command with a checkbox, arrows to reorder the pinned
 *  ones, a remove button and a way back to the defaults. */
export function openCustomize(): void {
  catalog();
  const list = h('div', { class: 'qat-customize-list' });
  const reset = h('button', { class: 'btn btn-ghost qat-reset', type: 'button' },
    icon('rotate-ccw'), h('span', {}, t('Reset to defaults')));
  reset.addEventListener('click', () => {
    saveQat(DEFAULTS.map(cloneItem));
    renderQat();
    draw();
  });

  function move(item: QatItem, delta: number): void {
    const items = loadQat();
    const from = items.findIndex((x) => same(x, item));
    const to = from + delta;
    if (from < 0 || to < 0 || to >= items.length) return;
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    saveQat(items);
    renderQat();
    draw();
  }

  function row(entry: Entry, pinnedAt: number): HTMLElement {
    const box = h('input', { class: 'qat-check', type: 'checkbox' });
    box.checked = pinnedAt >= 0;
    box.addEventListener('change', () => {
      const items = loadQat();
      const at = items.findIndex((x) => same(x, entry.item));
      if (box.checked && at < 0) items.push(cloneItem(entry.item));
      if (!box.checked && at >= 0) items.splice(at, 1);
      saveQat(items);
      renderQat();
      draw();
    });
    const el = h('div', { class: `qat-customize-row${pinnedAt >= 0 ? ' pinned' : ''}` },
      h('label', { class: 'qat-customize-name' }, box, h('span', { class: 'qat-customize-label' }, entry.title)));
    if (pinnedAt >= 0) {
      el.append(
        arrowButton('arrow-up', t('Move up'), () => move(entry.item, -1), pinnedAt === 0),
        arrowButton('arrow-down', t('Move down'), () => move(entry.item, 1), pinnedAt === loadQat().length - 1),
      );
      const remove = arrowButton('x', t('Remove'), () => {
        const items = loadQat().filter((x) => !same(x, entry.item));
        saveQat(items);
        renderQat();
        draw();
      }, false);
      remove.classList.add('qat-remove');
      el.append(remove);
    }
    return el;
  }

  function draw(): void {
    const entries = catalog();
    const items = loadQat();
    const pinned: HTMLElement[] = [];
    for (const item of items) {
      const entry = entries.find((e) => same(e.item, item)) ?? entryFor(item);
      pinned.push(row(entry, items.findIndex((x) => same(x, item))));
    }
    const rest = entries
      .filter((e) => !items.some((x) => same(x, e.item)))
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((e) => row(e, -1));
    list.replaceChildren(
      ...(pinned.length ? [h('div', { class: 'menu-heading' }, t('In the Quick Access Toolbar')), ...pinned] : []),
      ...(rest.length ? [h('div', { class: 'menu-heading' }, t('More commands')), ...rest] : []),
      ...(!pinned.length && !rest.length ? [h('p', { class: 'muted' }, t('No commands are available here.'))] : []),
    );
  }

  draw();
  void modal({
    title: t('Customize Quick Access Toolbar'),
    body: h('div', { class: 'qat-customize-dialog' },
      h('p', { class: 'qat-customize-hint' }, t('Tick a command to show it in the Quick Access Toolbar. Use the arrows to change its order.')),
      reset,
      list),
    buttons: [{ label: t('Close'), value: 'close', primary: true }],
  });
}
