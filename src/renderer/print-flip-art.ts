// SPDX-License-Identifier: GPL-3.0-or-later
// The picture under the flip choice: the same sheet twice, folded on one edge or
// the other. The fold is the message, so it is a solid rose line lying on the
// edge itself, and the arrow wraps that edge - which is why the two panels share
// one geometry and still say different things. Each panel is named above itself,
// in the same small type as the rest of the window, so the picture says which
// edge it is showing and not only which row is pressed.
//
// It is drawn at the size it is shown: the print window's column is about 198 px
// wide, so the two panels sit one above the other at 1:1 instead of being scaled
// down until the fold and the word are too small to read.

import { isRtl } from '../shared/i18n';

const NS = 'http://www.w3.org/2000/svg';

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** One panel's name, above the panel and above its ghost. */
function nameOf(kind: 'long' | 'short', text: string): SVGElement {
  const title = svg('text', { x: 82, y: kind === 'long' ? 24 : 118, class: 'print-flip-name' });
  title.textContent = text;
  return title;
}

/** One panel's drawing: the sheet, the ghost of the second side, the fold and its arrow. */
function panel(kind: 'long' | 'short', fold: string): SVGElement {
  const g = svg('g', { class: 'print-flip-draw' });
  const long = kind === 'long';
  // the ghost of the second side: same size as the sheet, same clear of the fold
  // in both panels, only the side it shows on changes
  g.append(svg('rect', { ...(long
    ? { x: 40, y: 34, width: 52, height: 64 }
    : { x: 56, y: 126, width: 52, height: 64 }), rx: 2, class: 'print-flip-ghost' }));
  // the sheet, at the same place in both panels
  g.append(svg('rect', { x: 56, y: long ? 34 : 146, width: 52, height: 64, rx: 2, class: 'print-flip-sheet' }));
  // the fold, on the edge being folded
  g.append(svg('rect', long
    ? { x: 54, y: 34, width: 5, height: 64 }
    : { x: 56, y: 144, width: 52, height: 5 }));
  g.lastElementChild?.setAttribute('class', 'print-flip-hinge');
  // the arrow wraps its own hinge
  g.append(svg('path', { d: long ? 'M92 44 C74 26 36 30 34 62' : 'M96 202 C112 174 110 134 98 130', class: 'print-flip-arrow' }));
  g.append(svg('path', { d: long ? 'M34 62 l-5 -7 M34 62 l6 -6' : 'M98 130 l8 -5 M98 130 l8 5', class: 'print-flip-arrow' }));
  // the word sits inside the sheet, clear of the edge, so the fold stays one line
  const py = long ? 54 : 160;
  g.append(svg('rect', { x: 63, y: py, width: 38, height: 16, rx: 8, class: 'print-flip-pill' }));
  const label = svg('text', { x: 82, y: py + 11.5, class: 'print-flip-label' });
  label.textContent = fold;
  g.append(label);
  return g;
}

export interface FlipWords {
  /** The word in the pill on the sheet: "Fold". */
  fold: string;
  /** The heading over the picture, said once: "Edge folded". */
  head: string;
  /** The name above each panel. */
  long: string;
  short: string;
}

/**
 * The two panels, long edge above short edge. The one that is not the current
 * choice is dimmed rather than removed, so the difference stays visible while
 * the choice is being made - its name stays at full strength, or there would be
 * nothing to compare the chosen one against.
 */
export function flipPicture(words: FlipWords, mode: string): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'print-flip-art';
  const rtl = isRtl();
  const pic = svg('svg', {
    viewBox: '0 0 198 224', role: 'img',
    'aria-label': `${words.head}: ${words.long}, ${words.short}`,
  }) as unknown as SVGSVGElement;
  // the heading starts at the reading edge of the picture: at x=0 in a
  // left-to-right window, at the right edge in an Arabic one, where the text
  // then runs leftwards from where it starts
  const head = svg('text', { x: rtl ? 198 : 0, y: 9, class: 'print-flip-head', 'text-anchor': 'start' });
  head.textContent = words.head;
  const a = svg('g', { class: 'print-flip-panel', 'data-edge': 'long' });
  a.append(nameOf('long', words.long), panel('long', words.fold));
  const b = svg('g', { class: 'print-flip-panel', 'data-edge': 'short' });
  b.append(nameOf('short', words.short), panel('short', words.fold));
  pic.append(head, a, b);
  wrap.append(pic);
  wrap.dataset.mode = mode;
  return wrap;
}

/** Marks which panel is the current choice: long, short, or neither. */
export function setFlipPictureMode(wrap: HTMLElement | null, mode: string): void {
  if (wrap) wrap.dataset.mode = mode;
}
