// SPDX-License-Identifier: GPL-3.0-or-later
// Middle-click auto-scroll: the pan Windows and browsers have taught everyone.
//
// Press the middle button and the view starts scrolling on its own towards the
// pointer, faster the further the pointer is from where the press landed, and
// stops on the next click or on Escape. Nothing is dragged: the pointer is only
// read, so the page keeps its own gestures while this is running.

/** How far the pointer has to be from the press before anything moves, in CSS pixels. */
const DEAD_ZONE = 12;
/** The distance at which the scroll reaches its top speed, in CSS pixels. */
const FULL_SPEED = 160;
/** Top speed, in CSS pixels per frame at 60 frames a second. */
const MAX_SPEED = 18;
/** The class on the scroller while the page is actually moving, not only on. */
const MOVING = 'auto-scrolling-moving';

export interface AutoScroll {
  /** Stops it. Safe to call twice. */
  stop(): void;
  /** Where it was started, for the tests. */
  origin(): { x: number; y: number };
  /** How fast it is scrolling now, in CSS pixels per frame. */
  speed(): { x: number; y: number };
}

/**
 * Starts auto-scrolling `scroller` towards the pointer. The press itself has
 * already happened at (x, y); this listens for the pointer and for the click
 * that ends it.
 */
export function startAutoScroll(scroller: HTMLElement, x: number, y: number): AutoScroll {
  let at = { x, y };
  let speed = { x: 0, y: 0 };
  let moving = false;
  let frame = 0;
  let stopped = false;

  const rate = (offset: number) => {
    const size = Math.abs(offset);
    if (size < DEAD_ZONE) return 0;
    const reach = Math.min(1, (size - DEAD_ZONE) / (FULL_SPEED - DEAD_ZONE));
    return Math.sign(offset) * reach * reach * MAX_SPEED;
  };

  // the pointer says which of the two states the page is in: in your hand, or
  // moving under it. Only the change is written, once per change, not per frame.
  const setMoving = (now: boolean) => {
    if (now === moving) return;
    moving = now;
    scroller.classList.toggle(MOVING, now);
  };

  const step = () => {
    if (stopped) return;
    speed = { x: rate(at.x - x), y: rate(at.y - y) };
    setMoving(speed.x !== 0 || speed.y !== 0);
    if (speed.x) scroller.scrollLeft += speed.x;
    if (speed.y) scroller.scrollTop += speed.y;
    frame = requestAnimationFrame(step);
  };

  const onMove = (e: PointerEvent | MouseEvent) => {
    at = { x: e.clientX, y: e.clientY };
  };
  const onDown = (e: Event) => {
    // The click that ends it, and that click is spent on ending it: it does not
    // also select, drag or place anything under the pointer. A middle click
    // ends it too, which is how it is turned off in Windows and in browsers.
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    stop();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') stop();
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
    scroller.classList.remove(MOVING);
    scroller.classList.remove('auto-scrolling');
  };

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('pointermove', onMove, true);
  // capture, so a press on the page does not also start a drag under it
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  scroller.classList.add('auto-scrolling');
  frame = requestAnimationFrame(step);

  return { stop, origin: () => ({ x, y }), speed: () => speed };
}
