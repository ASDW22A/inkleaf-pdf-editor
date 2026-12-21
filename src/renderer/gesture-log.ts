// SPDX-License-Identifier: GPL-3.0-or-later
// A diagnostic for a drag that does nothing on one machine and works on every
// other. Off unless asked for, four ways, cheapest first:
//
//   1. Help ▸ Write Input Log for a Problem — on for this session, says where
//      the file is and shows it. This is the one to use; no console, no reload.
//   2. window.__inkleaf.gestureLog(true)   in the console of the running app
//   3. localStorage['inkleaf.gestureLog'] = '1'   (sticks for that profile)
//   4. GESTURE_LOG below, for a build that logs from the first frame
//
// It writes <user data>/gesture.log, rotating to gesture.1.log past 256 KB, so
// it is safe to leave on. Every line is one input event with what the app made
// of it, which is enough to tell the four things that look identical from
// outside:
//   - the press is a mousedown that never became a pointerdown
//   - the press became a pointerdown but no pointermove ever followed it
//   - the moves arrive at another element (an overlay taking the pointer)
//   - the moves arrive and the app has no drag to give them to (the pick
//     found nothing, or the drag was cancelled)
//
// It costs nothing while off: no listeners are attached at all.

import { rememberSwitch } from '../shared/switch-memory';
import { t } from '../shared/i18n';
import { logDebug, logCaught } from './debug-log';
import { toast } from './ui';

const GESTURE_LOG = false;
const KEY = 'inkleaf.gestureLog';
/** Set when the profile will not keep the switch, so this run still logs. */
let sessionOn = false;
const FLUSH_MS = 400;

interface Host {
  // read as they are at each event; `drag` and `imageCache` are private on the
  // editor, which is exactly why the log reads them off the live object
  editor: object & { tool: string; selection: unknown };
  viewer: {
    scale: number;
    container: HTMLElement;
    views: Map<string, { el: HTMLElement; renderedKey: string }>;
    viewAt(target: EventTarget | null): { ref: { id: string }; el: HTMLElement } | null;
  };
  doc(): { pages: readonly { id: string }[]; annots(pageId: string): readonly { type: string; id: string }[] } | null;
}

export function gestureLogOn(): boolean {
  if (GESTURE_LOG || sessionOn) return true;
  try {
    return localStorage.getItem(KEY) === '1';
  } catch (err) {
    logCaught('gesture-log.ts gestureLogOn', err);
    return false;
  }
}

function setGestureLog(on: boolean) {
  const kept = rememberSwitch(localStorage, KEY, on, logDebug);
  if (kept) {
    location.reload();
    return;
  }
  // the profile refused to keep it: turn it on for this run rather than
  // reloading into a log that is off again, and say what happened
  sessionOn = on;
  toast(t('InkLeaf PDF could not remember that the input log is on. It is on until you close the app.'), 'error', 9000);
  if (on) startGestureLog();
}

const describe = (el: Element | null): string => {
  if (!el) return 'none';
  const cls = (el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
  return `<${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}>`;
};

/** One line per event, plus what the app thought at that moment. */
/** The way in for whoever is at the keyboard: attach the listeners now, once. */
let begin: (() => void) | null = null;
let running = false;

/**
 * Turns the log on for this session, with no reload and no change to what is
 * kept on this computer. Returns true once the listeners are attached. This is
 * what the Help menu calls, so a machine where a drag does nothing can be
 * diagnosed without opening the developer tools.
 */
export function startGestureLog(): boolean {
  if (running || !begin) return running;
  running = true;
  begin();
  return true;
}

/** True once the log is writing. */
export function gestureLogRunning(): boolean {
  return running;
}

export function installGestureLog(host: Host) {
  (window as unknown as { __inkleaf: { gestureLog?: (on: boolean) => void } }).__inkleaf ??= {} as never;
  (window as unknown as { __inkleaf: { gestureLog?: (on: boolean) => void } }).__inkleaf.gestureLog = setGestureLog;
  begin = () => attach(host);
  if (gestureLogOn()) startGestureLog();
}

function attach(host: Host) {
  let lines: string[] = [];
  let lastMove = 0;
  const send = (text: string) => {
    try {
      window.inkleaf?.gestureLog?.(text);
    } catch {
      // no bridge (a browser harness): the console keeps it instead
      console.log(text);
    }
  };
  const flush = () => {
    if (!lines.length) return;
    send(lines.join('\n') + '\n');
    lines = [];
  };
  window.setInterval(flush, FLUSH_MS);
  window.addEventListener('pagehide', flush);

  const live = host.editor as unknown as { tool: string; drag?: { kind: string } | null; selection: unknown; imageCache?: Map<string, unknown> };
  const snapshot = (e: Event, type: string) => {
    const pe = e as PointerEvent & MouseEvent;
    const target = e.target as Element | null;
    const at = typeof pe.clientX === 'number' ? document.elementFromPoint(pe.clientX, pe.clientY) : null;
    const view = host.viewer.viewAt(target) ?? host.viewer.viewAt(at);
    const doc = host.doc();
    const pageId = view?.ref.id ?? null;
    const annots = doc && pageId ? doc.annots(pageId) : [];
    const rect = view?.el.getBoundingClientRect();
    const row: Record<string, unknown> = {
      t: type,
      ts: Math.round(performance.now()),
      // what the event says it is
      pt: 'pointerType' in pe ? pe.pointerType : undefined,
      id: 'pointerId' in pe ? pe.pointerId : undefined,
      btn: pe.button,
      btns: pe.buttons,
      x: Math.round(pe.clientX * 10) / 10,
      y: Math.round(pe.clientY * 10) / 10,
      // where it landed and what was there
      target: describe(target),
      at: describe(at),
      inPage: !!target?.closest('.page'),
      pageId,
      page: rect ? [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)] : null,
      // what the app had at that moment
      tool: live.tool,
      drag: live.drag?.kind ?? null,
      sel: live.selection ? 'yes' : null,
      annots: annots.length,
      images: annots.filter((a) => a.type === 'image').length,
      scan: pageId && live.imageCache?.has(pageId) ? 'warm' : 'cold',
      // the environment that differs between machines
      dpr: window.devicePixelRatio,
      zoom: Math.round(host.viewer.scale * 1000) / 1000,
      vis: Math.round((window.visualViewport?.scale ?? 1) * 1000) / 1000,
      focused: document.hasFocus(),
      // which listener is holding the pointer, when there is one
      captured: (() => {
        try {
          const c = host.viewer.container;
          return c.hasPointerCapture?.((pe as PointerEvent).pointerId ?? -1) ? 'container' : null;
        } catch {
          return null;
        }
      })(),
    };
    return JSON.stringify(row);
  };

  const log = (e: Event, type: string) => {
    // moves are the bulk of it: while the button is up, one every 100 ms is
    // plenty to show that they are arriving at all
    const pe = e as MouseEvent;
    if ((type === 'pointermove' || type === 'mousemove') && pe.buttons === 0) {
      const now = performance.now();
      if (now - lastMove < 100) return;
      lastMove = now;
    }
    lines.push(snapshot(e, type));
    if (lines.length > 200) flush();
  };

  const types = [
    'pointerdown', 'pointermove', 'pointerup', 'pointercancel',
    'gotpointercapture', 'lostpointercapture',
    'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick',
    'dragstart', 'selectstart', 'contextmenu', 'touchstart', 'touchend', 'wheel',
  ];
  for (const type of types) {
    // capture on the window, so an overlay that stops propagation cannot hide
    // the event from the log
    window.addEventListener(type, (e) => log(e, type), { capture: true, passive: true });
  }

  // the app's own decisions, so a move that never reaches the drag shows up
  let lastAnnots = -1;
  window.setInterval(() => {
    const doc = host.doc();
    if (!doc || !doc.pages.length) return;
    const n = doc.pages.reduce((sum, p) => sum + doc.annots(p.id).length, 0);
    if (n === lastAnnots) return;
    lastAnnots = n;
    lines.push(JSON.stringify({ t: 'marks', ts: Math.round(performance.now()), n, drag: live.drag?.kind ?? null, tool: live.tool }));
  }, 100);

  flush();
}
