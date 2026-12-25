// SPDX-License-Identifier: GPL-3.0-or-later
// How solid a mark is, in one place: the number the screen draws it at, the
// number the saved file carries, and the number read back when the file is
// opened again are the same number, taken from here.

import type { Annot } from './types';

/**
 * The opacity a mark is drawn at, 0 to 1. A highlight is half strength unless
 * it says otherwise, so the words under it stay readable; a line under or
 * through them is solid unless it says otherwise; a comment's icon is solid.
 */
export function markAlpha(a: Annot): number {
  if (a.type === 'highlight') return a.opacity ?? 0.5;
  if (a.type === 'markup') return a.opacity ?? (a.kind === 'highlight' ? 0.5 : 1);
  if (a.type === 'note') return a.opacity ?? 1;
  return 1;
}
