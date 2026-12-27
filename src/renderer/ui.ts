// SPDX-License-Identifier: GPL-3.0-or-later
import { currentLocale, isRtl, t } from '../shared/i18n';
import { isMobile } from '../shared/platform';
import { icons } from './generated/icons';
import { logCaught } from './debug-log';

type Child = Node | string | null | undefined | false;
type Props = Record<string, string | number | boolean | EventListener | undefined> & {
  class?: string;
  style?: string;
};

/** Tiny element builder: h('button', { class: 'x', onclick }, 'Label') */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), value as EventListener);
    } else if (key === 'class') {
      el.className = String(value);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

export function icon(name: string): SVGElement {
  const wrapper = document.createElement('span');
  wrapper.innerHTML = icons[name] ?? icons['x'];
  const svg = wrapper.firstElementChild as SVGElement;
  svg.classList.add('icon');
  // which icon this is, so a stylesheet can turn the directional ones round in
  // Arabic without the script having to redraw anything
  svg.setAttribute('data-icon', name);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

/** Replaces <i data-icon="name"> placeholders in static HTML with real icons. */
/**
 * Translates the window's built-in text (button labels and tooltips written
 * in index.html) and sets the page's language and direction.
 */
export function localizeStatic(root: HTMLElement = document.body) {
  document.documentElement.lang = currentLocale();
  document.documentElement.dir = isRtl() ? 'rtl' : 'ltr';
  if (currentLocale() === 'en') return;
  for (const el of root.querySelectorAll<HTMLElement>('[title], [aria-label], [placeholder]')) {
    for (const attr of ['title', 'aria-label', 'placeholder']) {
      const value = el.getAttribute(attr);
      if (value && /[A-Za-z]/.test(value)) el.setAttribute(attr, t(value));
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue?.trim();
    if (text && /[A-Za-z]/.test(text) && text !== 'InkLeaf PDF' && !node.parentElement?.closest('script, style')) {
      node.nodeValue = node.nodeValue!.replace(text, t(text));
    }
  }
}

export function hydrateIcons(root: ParentNode = document) {
  for (const el of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    el.replaceWith(icon(el.dataset.icon!));
  }
}

// --- toasts ----------------------------------------------------------------

/** Set in engine mode, where the phone app shows messages itself. */
export const toastHook: { send: ((message: string, kind: string) => void) | null } = { send: null };

export function toast(message: string, kind: 'info' | 'error' | 'success' = 'info', ms = 4200) {
  if (toastHook.send) return toastHook.send(message, kind);
  const root = document.getElementById('toasts')!;
  const el = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, message);
  root.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    el.addEventListener('transitionend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 400);
  }, ms);
}

/**
 * A translated sentence with elements (links, bold names) in it: the
 * sentence keeps {name} placeholders so translators can move them freely.
 */
export function richText(sentence: string, parts: Record<string, Node>): (Node | string)[] {
  return sentence.split(/(\{\w+\})/).filter(Boolean).map((piece) => {
    const m = /^\{(\w+)\}$/.exec(piece);
    return m && parts[m[1]] ? parts[m[1]] : piece;
  });
}

/** One toast that stays up and can be updated, for things like downloads. */
let liveToast: HTMLElement | null = null;
let liveTimer = 0;
export function liveStatus(message: string | null) {
  clearTimeout(liveTimer);
  if (message === null) {
    const el = liveToast;
    liveToast = null;
    el?.classList.remove('show');
    setTimeout(() => el?.remove(), 400);
    return;
  }
  if (!liveToast) {
    liveToast = h('div', { class: 'toast toast-info', role: 'status' });
    document.getElementById('toasts')!.append(liveToast);
    const el = liveToast;
    requestAnimationFrame(() => el.classList.add('show'));
  }
  liveToast.textContent = message;
  // never left hanging if the last update doesn't arrive
  liveTimer = window.setTimeout(() => liveStatus(null), 60_000);
}

// --- modals ------------------------------------------------------------------

export interface ModalButton {
  label: string;
  value: string;
  primary?: boolean;
  danger?: boolean;
  /** Starts greyed out; a dialog turns it on later through the handle it gets in onOpen. */
  disabled?: boolean;
}

/** What a dialog gets once it's showing: ways to close it, and to change a button while it's open. */
export interface ModalHandle {
  close(value: string): void;
  /** Greys a button out, or makes it live again, by the button's value. */
  setDisabled(value: string, disabled: boolean): void;
}

/** Frame widths, in the order a dialog grows: 440, 640, 940, 1180 pixels. */
export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

export interface ModalOptions {
  title: string;
  body?: Node | string;
  buttons?: ModalButton[];
  /** Value returned when the user presses Escape or clicks outside. */
  dismissValue?: string;
  /** How wide the frame is. Default 'sm'. */
  size?: ModalSize;
  /**
   * A stable name for a large dialog. With one, the dialog can be moved by its
   * title bar and resized from its corner, and it opens again the size and
   * place it was left in.
   */
  remember?: string;
  /** Runs before closing with a non-dismiss value; return false to stay open. */
  validate?: (value: string) => boolean | Promise<boolean>;
  /** Called once the dialog is showing, with a way to close it from code, and to change its buttons. */
  onOpen?: (close: (value: string) => void, handle: ModalHandle) => void;
}

let openModals = 0;
/** Open dialogs, newest last: only the top one answers the keyboard. */
const modalStack: object[] = [];

export function isModalOpen() {
  return openModals > 0;
}

/** A dialog's remembered shape: its size, and how far it sits from the middle. */
interface Geometry {
  w: number;
  h: number;
  dx: number;
  dy: number;
}

const GEOMETRY_PREFIX = 'inkleaf.dialog.';
const MIN_W = 420;
const MIN_H = 260;

function readGeometry(key: string): Geometry | null {
  try {
    const raw = localStorage.getItem(GEOMETRY_PREFIX + key);
    if (!raw) return null;
    const g = JSON.parse(raw) as Geometry;
    return [g.w, g.h, g.dx, g.dy].every((n) => Number.isFinite(n)) ? g : null;
  } catch (err) {
    logCaught('ui.ts readGeometry', err);
    return null;
  }
}

function writeGeometry(key: string, g: Geometry) {
  try {
    localStorage.setItem(GEOMETRY_PREFIX + key, JSON.stringify(g));
  } catch (err) {
    logCaught('ui.ts writeGeometry', err);
    // a full or locked store only means the dialog opens at its usual size
  }
}

/** Keeps a remembered dialog on the screen it is opening on now. */
function fitGeometry(g: Geometry): Geometry {
  const w = Math.min(Math.max(g.w, MIN_W), Math.max(MIN_W, innerWidth - 32));
  const h = Math.min(Math.max(g.h, MIN_H), Math.max(MIN_H, innerHeight - 32));
  // the frame is centred first, so the room to move is what's left either side
  const roomX = Math.max(0, (innerWidth - w) / 2 - 8);
  const roomY = Math.max(0, (innerHeight - h) / 2 - 8);
  return {
    w,
    h,
    dx: Math.min(Math.max(g.dx, -roomX), roomX),
    dy: Math.min(Math.max(g.dy, -roomY), roomY),
  };
}

/** The field the dialog starts in: the first one you can type into, else the first one at all. */
function firstField(dialog: HTMLElement): HTMLElement | null {
  const fields = [...dialog.querySelectorAll<HTMLElement>('.modal-body input, .modal-body select, .modal-body textarea')]
    .filter((el) => {
      if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
      if (el instanceof HTMLInputElement && ['hidden', 'file'].includes(el.type)) return false;
      return el.getClientRects().length > 0;
    });
  const typing = fields.find((el) =>
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && /^(text|search|number|password|email|tel|url|date|time)$/.test(el.type)));
  return typing ?? fields[0] ?? null;
}

export function modal(options: ModalOptions): Promise<string> {
  return new Promise((resolve) => {
    const dismiss = options.dismissValue ?? 'cancel';
    const size: ModalSize = options.size ?? 'sm';
    const buttons = (options.buttons ?? [{ label: t('OK'), value: 'ok', primary: true }]).map((b) => ({ ...b }));
    // one primary action per dialog, even when the only thing it does is close
    if (buttons.length === 1 && !buttons[0].primary) buttons[0].primary = true;
    const previousFocus = document.activeElement as HTMLElement | null;

    // a phone shows a full-width sheet: there is nothing there to move or resize
    const floating = !!options.remember && !isMobile();
    const self = {};
    const close = async (value: string) => {
      if (value !== dismiss && options.validate && !(await options.validate(value))) return;
      const at = modalStack.indexOf(self);
      if (at < 0) return;
      modalStack.splice(at, 1);
      resize?.disconnect();
      backdrop.classList.add('closing');
      backdrop.classList.remove('show');
      // let clicks through while it fades out
      backdrop.style.pointerEvents = 'none';
      openModals--;
      document.removeEventListener('keydown', onKey, true);
      setTimeout(() => backdrop.remove(), 160);
      previousFocus?.focus?.();
      resolve(value);
    };

    /** Everything in the dialog Tab can reach, in the order it reaches it. */
    const focusables = () => [...dialog.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    )].filter((el) => !el.hasAttribute('disabled') && el.getClientRects().length > 0);

    /** Enter belongs to a button you have tabbed to, and to a box that takes new lines. */
    const enterIsTheirs = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      if (target.closest('textarea, [contenteditable="true"]')) return true;
      return !!target.closest('.modal-actions button, .modal-actions a');
    };

    const onKey = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== self) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void close(dismiss);
      } else if (e.key === 'Tab') {
        // Tab stays in the dialog: the page behind it is not there to be typed in
        const list = focusables();
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !dialog.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === 'Enter' && !e.isComposing && !enterIsTheirs(e.target)) {
        const primary = buttons.find((b) => b.primary);
        if (primary) {
          e.preventDefault();
          e.stopPropagation();
          void close(primary.value);
        }
      }
    };

    // one button per value, so a dialog can grey one out while it's open
    const buttonEls = new Map<string, HTMLButtonElement>();
    const footer = h('footer', { class: 'modal-actions' },
      ...buttons.map((b) => {
        const el = h('button', {
          class: `btn${b.primary ? ' btn-primary' : ''}${b.danger ? ' btn-danger' : ''}`,
          disabled: b.disabled === true,
          onclick: () => close(b.value),
        }, b.label);
        buttonEls.set(b.value, el);
        return el;
      }),
    );

    const head = h('header', { class: 'modal-head' }, h('h2', { class: 'modal-title', id: titleId() }, options.title));
    const body = h('div', { class: 'modal-body' },
      typeof options.body === 'string' ? h('p', { class: 'modal-text' }, options.body) : options.body ?? null,
    );
    const dialog = h('div', {
      class: `modal modal-${size}${floating ? ' modal-floating' : ''}`,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': head.querySelector('h2')!.id,
    }, head, body, footer);
    const backdrop = h('div', { class: 'modal-backdrop' }, dialog);
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) void close(dismiss);
    });

    // A large dialog keeps the size and place it was left in, and can be moved
    // by its title bar and resized from its corner meanwhile.
    let geometry: Geometry | null = null;
    let resize: ResizeObserver | null = null;
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    if (floating) {
      const saved = readGeometry(options.remember!);
      if (saved) {
        geometry = fitGeometry(saved);
        paint();
      }
      head.classList.add('modal-grip');
      head.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button, a, input, select')) return;
        geometry ??= measure();
        const from = { x: e.clientX, y: e.clientY, dx: geometry.dx, dy: geometry.dy };
        head.setPointerCapture(e.pointerId);
        head.classList.add('dragging');
        const move = (ev: PointerEvent) => {
          geometry = fitGeometry({ ...geometry!, dx: from.dx + ev.clientX - from.x, dy: from.dy + ev.clientY - from.y });
          paint();
        };
        const up = () => {
          head.removeEventListener('pointermove', move);
          head.removeEventListener('pointerup', up);
          head.removeEventListener('pointercancel', up);
          head.classList.remove('dragging');
          if (floating && geometry) writeGeometry(options.remember!, geometry);
        };
        head.addEventListener('pointermove', move);
        head.addEventListener('pointerup', up);
        head.addEventListener('pointercancel', up);
      });
      // the corner grip writes its own size; this is how it is caught and kept
      resize = new ResizeObserver(() => {
        const w = dialog.offsetWidth;
        const h = dialog.offsetHeight;
        if (!geometry || (w === geometry.w && h === geometry.h)) return;
        geometry = fitGeometry({ ...geometry, w, h });
        paint();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          if (floating && geometry) writeGeometry(options.remember!, geometry);
        }, 250);
      });
      resize.observe(dialog);
    }

    /** The frame as it stands now: its first size, before anyone has moved it. */
    function measure(): Geometry {
      return fitGeometry({ w: dialog.offsetWidth, h: dialog.offsetHeight, dx: 0, dy: 0 });
    }

    function paint() {
      if (!geometry) return;
      dialog.style.width = `${geometry.w}px`;
      dialog.style.height = `${geometry.h}px`;
      dialog.style.left = `${geometry.dx}px`;
      dialog.style.top = `${geometry.dy}px`;
    }

    document.getElementById('modal-root')!.append(backdrop);
    openModals++;
    modalStack.push(self);
    document.addEventListener('keydown', onKey, true);
    options.onOpen?.((value) => void close(value), {
      close: (value) => void close(value),
      setDisabled: (value, disabled) => {
        const el = buttonEls.get(value);
        if (el) el.disabled = disabled;
      },
    });
    requestAnimationFrame(() => {
      backdrop.classList.add('show');
      if (floating && !geometry) {
        geometry = measure();
        paint();
      }
      // A dialog that knows where the cursor belongs says so, and that wins over
      // the first field it would otherwise pick: the print window's first typing
      // box is Copies, which is not what a person opens it to type in.
      const asked = dialog.querySelector<HTMLElement>('[data-autofocus]');
      (asked ?? firstField(dialog) ?? footer.querySelector<HTMLElement>('.btn-primary') ?? footer.querySelector<HTMLElement>('button'))?.focus();
    });
  });
}

let titleSeq = 0;
function titleId() {
  titleSeq += 1;
  return `modal-title-${titleSeq}`;
}

export async function confirmDialog(title: string, body: string, confirmLabel = 'OK', danger = false) {
  const result = await modal({
    title,
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: confirmLabel, value: 'ok', primary: true, danger },
    ],
  });
  return result === 'ok';
}

export async function promptDialog(
  title: string,
  label: string,
  options: { value?: string; type?: string; placeholder?: string; hint?: string; validate?: (v: string) => string | null } = {},
): Promise<string | null> {
  const input = h('input', {
    class: 'field-input',
    type: options.type ?? 'text',
    value: options.value ?? '',
    placeholder: options.placeholder,
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const error = h('p', { class: 'field-error' });
  const body = h('label', { class: 'field' },
    h('span', { class: 'field-label' }, label),
    input,
    options.hint ? h('span', { class: 'field-hint' }, options.hint) : null,
    error,
  );
  const result = await modal({
    title,
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('OK'), value: 'ok', primary: true },
    ],
    validate: () => {
      const message = options.validate?.(input.value) ?? null;
      error.textContent = message ?? '';
      if (message) input.focus();
      return !message;
    },
  });
  return result === 'ok' ? input.value : null;
}

/** Opens the system file chooser for images and resolves with a data URL. */
export function pickImage(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml' });
    // The input has to be in the page: Chromium ignores click() on one that
    // isn't, so the picker never opened and Image did nothing at all.
    input.style.display = 'none';
    const done = (value: string | null) => {
      input.remove();
      resolve(value);
    };
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      done(file ? await imageFileToDataUrl(file) : null);
    });
    input.addEventListener('cancel', () => done(null));
    document.body.append(input);
    input.click();
  });
}

/**
 * PDFs can only hold PNG and JPEG, so anything else is redrawn to a PNG.
 * Very large photos are scaled down too; nobody needs a 6000px signature.
 */
export async function imageFileToDataUrl(file: Blob, maxSide = 2400): Promise<string> {
  const original = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const img = new Image();
  img.src = original;
  await img.decode();
  const isPdfFriendly = /^data:image\/(png|jpeg)/.test(original);
  const tooBig = Math.max(img.naturalWidth, img.naturalHeight) > maxSide;
  if (isPdfFriendly && !tooBig) return original;

  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = h('canvas', { width: Math.round(img.naturalWidth * scale), height: Math.round(img.naturalHeight * scale) });
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  const jpeg = /^data:image\/jpeg/.test(original);
  return canvas.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.9);
}

// --- choices shown as rows ---------------------------------------------------

/** One row of a choice: the value it stands for, its words, and a glyph. */
export interface ChoiceRow<T extends string> {
  value: T;
  label: string;
  /** SVG markup drawn at the start of the row; it is sized to 18×20. */
  glyph?: string;
  disabled?: boolean;
}

export interface ChoiceList<T extends string> {
  /** The rows, ready to put in a window. */
  el: HTMLElement;
  /** The chosen value. */
  value(): T;
  /** Chooses one, exactly as a click would. */
  set(value: T): void;
  /** The row for a value, for a test or a window that wants to press it. */
  row(value: T): HTMLElement | null;
  /** Puts the keyboard on the chosen row. */
  focus(): void;
}

/** SVG markup of ours, parsed once into an element a row can hold. */
function glyphOf(markup: string): SVGElement {
  const box = document.createElement('span');
  box.innerHTML = markup;
  const svg = box.firstElementChild as SVGElement;
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

/**
 * A choice shown as rows that are pressed, rather than a combo box that hides
 * every option but one: the options are all on screen, each is read without
 * opening anything, and the chosen one wears the accent. It is built from
 * native radios, so the arrow keys move between the rows and a screen reader
 * says the group's name and which row is chosen without a line of script for
 * either.
 */
export function choiceList<T extends string>(options: {
  /** The group's name: what a screen reader says before the chosen row. */
  label: string;
  /** The radio group's name; unique within the window. */
  name: string;
  value: T;
  choices: ChoiceRow<T>[];
  onChange?: (value: T) => void;
}): ChoiceList<T> {
  const el = h('div', { class: 'choice-rows', role: 'radiogroup', 'aria-label': options.label });
  const rows = new Map<T, HTMLElement>();
  const inputs = new Map<T, HTMLInputElement>();
  for (const choice of options.choices) {
    const input = h('input', { type: 'radio', name: options.name, value: choice.value }) as HTMLInputElement;
    input.checked = choice.value === options.value;
    input.disabled = !!choice.disabled;
    input.addEventListener('change', () => { if (input.checked) options.onChange?.(choice.value); });
    const row = h('label', { class: 'choice-row', title: choice.label, 'data-value': choice.value },
      input,
      ...(choice.glyph ? [h('span', { class: 'choice-glyph' }, glyphOf(choice.glyph))] : []),
      h('span', { class: 'choice-text' }, choice.label));
    rows.set(choice.value, row);
    inputs.set(choice.value, input);
    el.append(row);
  }
  return {
    el,
    // read from the inputs rather than kept beside them: one source of truth
    value: () => options.choices.find((c) => inputs.get(c.value)?.checked)?.value ?? options.value,
    set: (value) => { const input = inputs.get(value); if (input) input.checked = true; },
    row: (value) => rows.get(value) ?? null,
    focus: () => inputs.get(options.value)?.focus(),
  };
}
