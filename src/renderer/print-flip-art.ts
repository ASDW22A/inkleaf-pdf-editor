// SPDX-License-Identifier: GPL-3.0-or-later
// The picture under the flip choice: the same sheet twice, folded on one edge or
// the other. The fold is the message, so it is a solid rose line lying on the
// edge itself, and the arrow wraps that edge - which is why the two panels share
// one geometry and still say different things.
//
// It is drawn at the size it is shown: the print window's column is about 198 px
// wide, so the two panels sit one above the other at 1:1 instead of being scaled
// down until the fold and the word are too small to read.

const NS = 'http://www.w3.org/2000/svg';

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** One panel: the sheet, the ghost of the second side, the fold and its arrow. */
function panel(kind: 'long' | 'short', fold: string): SVGElement {
  const g = svg('g', {});
  const long = kind === 'long';
  // the ghost of the second side: same size as the sheet, same clear of the fold
  // in both panels, only the side it shows on changes
  g.append(svg('rect', { ...(long
    ? { x: 40, y: 14, width: 52, height: 64 }
    : { x: 56, y: 104, width: 52, height: 64 }), rx: 2, class: 'print-flip-ghost' }));
  // the sheet, at the same place in both panels
  g.append(svg('rect', { x: 56, y: long ? 14 : 124, width: 52, height: 64, rx: 2, class: 'print-flip-sheet' }));
  // the fold, on the edge being folded
  g.append(svg('rect', long
    ? { x: 54, y: 14, width: 5, height: 64 }
    : { x: 56, y: 122, width: 52, height: 5 }));
  g.lastElementChild?.setAttribute('class', 'print-flip-hinge');
  // the arrow wraps its own hinge
  g.append(svg('path', { d: long ? 'M92 22 C74 2 34 8 33 42' : 'M96 180 C112 152 110 112 98 108', class: 'print-flip-arrow' }));
  g.append(svg('path', { d: long ? 'M33 42 l-5 -7 M33 42 l6 -6' : 'M98 108 l8 -5 M98 108 l8 5', class: 'print-flip-arrow' }));
  // the word sits inside the sheet, clear of the edge, so the fold stays one line
  const py = long ? 34 : 136;
  g.append(svg('rect', { x: 63, y: py, width: 38, height: 16, rx: 8, class: 'print-flip-pill' }));
  const label = svg('text', { x: 82, y: py + 11.5, class: 'print-flip-label' });
  label.textContent = fold;
  g.append(label);
  return g;
}

/**
 * The two panels, long edge above short edge. The one that is not the current
 * choice is dimmed rather than removed, so the difference stays visible while
 * the choice is being made.
 */
export function flipPicture(fold: string, mode: string): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'print-flip-art';
  const pic = svg('svg', { viewBox: '0 0 198 196', role: 'img', 'aria-label': fold }) as unknown as SVGSVGElement;
  const a = svg('g', { class: 'print-flip-panel', 'data-edge': 'long' });
  a.append(panel('long', fold));
  const b = svg('g', { class: 'print-flip-panel', 'data-edge': 'short' });
  b.append(panel('short', fold));
  pic.append(a, b);
  wrap.append(pic);
  wrap.dataset.mode = mode;
  return wrap;
}

/** Marks which panel is the current choice: long, short, or neither. */
export function setFlipPictureMode(wrap: HTMLElement | null, mode: string): void {
  if (wrap) wrap.dataset.mode = mode;
}
