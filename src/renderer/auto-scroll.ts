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
const SVG_NS = 'http://www.w3.org/2000/svg';
/** The four arrows round the marker, pointing out of its hub. */
const ARROWS: Record<string, string> = {
  up: '22,9 18.4,14.5 25.6,14.5',
  down: '22,35 18.4,29.5 25.6,29.5',
  left: '9,22 14.5,18.4 14.5,25.6',
  right: '35,22 29.5,18.4 29.5,25.6',
};

/**
 * The marker that sits where the middle click landed, the way Foxit's does: a
 * ring, a hub, and four arrows pointing out of it. The arrows carry the true
 * part: the ones pointing the way the page is travelling are lit, the rest stay
 * faint, so the marker says which way the view is going and not only that the
 * mode is on. It is drawn over the pages and belongs to no page: it is never a
 * mark, so it cannot be saved, exported or printed with the document.
 */
function buildMarker(): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'auto-scroll-marker';
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('role', 'presentation');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 44 44');
  const ring = document.createElementNS(SVG_NS, 'circle');
  ring.setAttribute('class', 'ring');
  ring.setAttribute('cx', '22');
  ring.setAttribute('cy', '22');
  ring.setAttribute('r', '20');
  svg.append(ring);
  const hub = document.createElementNS(SVG_NS, 'rect');
  hub.setAttribute('class', 'hub');
  hub.setAttribute('x', '19');
  hub.setAttribute('y', '19');
  hub.setAttribute('width', '6');
  hub.setAttribute('height', '6');
  hub.setAttribute('rx', '1.5');
  svg.append(hub);
  for (const [dir, points] of Object.entries(ARROWS)) {
    const arrow = document.createElementNS(SVG_NS, 'polygon');
    arrow.setAttribute('class', 'arrow');
    arrow.setAttribute('data-arrow', dir);
    arrow.setAttribute('points', points);
    svg.append(arrow);
  }
  el.append(svg);
  return el;
}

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

  // the pointer says which of the two states the page is in, in your hand or
  // moving under it, and the marker says which way it is moving. Only a change
  // is written, once per change, never per frame.
  const setTravel = (dx: number, dy: number) => {
    const dirs: string[] = [];
    if (dy < 0) dirs.push('up');
    if (dy > 0) dirs.push('down');
    if (dx < 0) dirs.push('left');
    if (dx > 0) dirs.push('right');
    const travel = dirs.length > 0;
    if (travel !== moving) {
      moving = travel;
      scroller.classList.toggle(MOVING, travel);
    }
    const now = dirs.join(' ');
    if (marker.dataset.dir !== now) marker.dataset.dir = now;
  };

  const step = () => {
    if (stopped) return;
    speed = { x: rate(at.x - x), y: rate(at.y - y) };
    setTravel(speed.x, speed.y);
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
    marker.remove();
  };

  // one marker at a time, at the point the click landed: it marks the anchor the
  // scroll measures from, and that anchor is a place on the screen, not on the page
  document.querySelector('.auto-scroll-marker')?.remove();
  const marker = buildMarker();
  marker.style.left = `${x}px`;
  marker.style.top = `${y}px`;
  document.body.append(marker);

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
