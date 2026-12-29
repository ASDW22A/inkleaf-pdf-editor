// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 2 (E1): helpers for the Edit object tool. It picks native PDF objects
// from object-scan.ts. A pick is a kind plus a box plus the page it is on;
// the scan's opIndex is deliberately dropped here, because it is only valid
// for one scan of one page and must never be stored or reused (see
// object-scan.ts). Actions turn a pick into an ordinary annotation or an
// exporter job straight away.

import type { PageObject } from './object-scan';
import type { Box } from './types';

/** Which kinds the Edit object tool can pick. */
export type ObjectFilter = 'all' | 'text' | 'image' | 'shape' | 'shading';

export const OBJECT_FILTERS: { value: ObjectFilter; label: string; icon: string }[] = [
  { value: 'all', label: 'All', icon: 'layers' },
  { value: 'text', label: 'Text', icon: 'type' },
  { value: 'image', label: 'Images', icon: 'image' },
  { value: 'shape', label: 'Shapes', icon: 'shapes' },
  { value: 'shading', label: 'Shading', icon: 'paint-bucket' },
];

/** What the Edit object tool has picked: no opIndex, so it is safe to keep. */
export interface ObjectSelection {
  pageId: string;
  kind: PageObject['kind'];
  box: Box;
  /** Picked inside a Form XObject: shown, but E1 cannot change it. */
  unavailable: boolean;
  /** Images only: the picture's own pixel size, read from the page's operators. */
  image?: { widthPx?: number; heightPx?: number };
}

export function matching(objects: readonly PageObject[], filter: ObjectFilter): PageObject[] {
  return filter === 'all' ? [...objects] : objects.filter((o) => o.kind === filter);
}

/**
 * The object under a point, in PDF user space.
 *
 * Words win over whatever they are printed on. Otherwise the tightest box
 * wins, so a picture is picked out of the panel behind it; when two objects
 * cover very nearly the same place — a picture and the frame or clipping
 * shape drawn around it — the one drawn last wins, because that is the one
 * the reader can see.
 */
export function objectAt(objects: readonly PageObject[], x: number, y: number, filter: ObjectFilter, tolerance = 2): PageObject | null {
  let inside = matching(objects, filter).filter((o) => {
    const b = o.box;
    return x >= b.x - tolerance && x <= b.x + b.w + tolerance
      && y >= b.y - tolerance && y <= b.y + b.h + tolerance;
  });
  if (!inside.length) return null;
  // An object that a later object covers completely is not what he clicked:
  // the band above "Reconnect" is two paths, and the small one drawn first is
  // not the one on screen. What is drawn last and holds the point wins.
  const covers = (a: PageObject, b: PageObject): boolean =>
    a.box.x <= b.box.x + 0.01 && a.box.y <= b.box.y + 0.01
    && a.box.x + a.box.w >= b.box.x + b.box.w - 0.01 && a.box.y + a.box.h >= b.box.y + b.box.h - 0.01;
  // only a covering object of a similar size hides it: a page-sized backdrop
  // drawn later covers everything and is not what a click on a band means
  const hides = (p: PageObject, o: PageObject): boolean => p !== o && p.opIndex > o.opIndex && covers(p, o) && area(p) <= area(o) * 2 + 1;
  const visible = inside.filter((o) => !inside.some((p) => hides(p, o)));
  if (visible.length) inside = visible;
  // A page-sized backdrop - the white rectangle a page is often painted on -
  // is under everything and is never what a click means. Picking it made
  // Delete wipe the whole page, so on a page with anything else on it a
  // page-sized object is not a candidate at all.
  const biggest = Math.max(...objects.map(area));
  if (biggest >= 250000 && objects.length > 1) {
    inside = inside.filter((o) => area(o) < biggest * 0.85);
    if (!inside.length) return null;
  }
  const words = inside.filter((o) => o.kind === 'text');
  if (words.length) return tightest(words);
  const byArea = [...inside].sort((a, b) => area(a) - area(b));
  // opIndex is the drawing order within one scan of one page (object-scan.ts),
  // so the highest of the near-equal boxes is the object on top
  const near = byArea.filter((o) => area(o) <= area(byArea[0]) * 1.2 + 1);
  return near.reduce((top, o) => (o.opIndex >= top.opIndex ? o : top));
}

const area = (o: PageObject): number => o.box.w * o.box.h;

/** The tightest of a set of boxes, for the words under one point. */
function tightest(list: PageObject[]): PageObject {
  return list.reduce((best, o) => (area(o) <= area(best) ? o : best));
}

function sameBox(a: Box, b: Box): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01
    && Math.abs(a.w - b.w) < 0.01 && Math.abs(a.h - b.h) < 0.01;
}

/** Tab / Shift+Tab: the next object of the shown kinds, wrapping at the ends. */
export function stepObject(objects: readonly PageObject[], filter: ObjectFilter, from: ObjectSelection | null, delta: 1 | -1): PageObject | null {
  const list = matching(objects, filter);
  if (!list.length) return null;
  if (!from) return delta > 0 ? list[0] : list[list.length - 1];
  const at = list.findIndex((o) => o.kind === from.kind && sameBox(o.box, from.box));
  const next = at < 0 ? 0 : (at + delta + list.length) % list.length;
  return list[next];
}
