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
}

export function matching(objects: readonly PageObject[], filter: ObjectFilter): PageObject[] {
  return filter === 'all' ? [...objects] : objects.filter((o) => o.kind === filter);
}

/**
 * The object under a point, in PDF user space. The smallest box wins, so a
 * small image on top of a large shaded background picks the image.
 */
export function objectAt(objects: readonly PageObject[], x: number, y: number, filter: ObjectFilter, tolerance = 2): PageObject | null {
  let best: PageObject | null = null;
  for (const o of matching(objects, filter)) {
    const b = o.box;
    if (x < b.x - tolerance || x > b.x + b.w + tolerance) continue;
    if (y < b.y - tolerance || y > b.y + b.h + tolerance) continue;
    if (!best || b.w * b.h <= best.box.w * best.box.h) best = o;
  }
  return best;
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
