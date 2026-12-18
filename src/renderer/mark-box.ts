// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Whether a mark's box can be written: every number it has must be finite.
 * A rotated or cropped page can hand back an edge nobody expected, and a rect
 * with NaN in it can land anywhere or make a reader refuse the page.
 */
export function isFiniteBox(annot: object): boolean {
  const box = annot as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  const nums = [box.x, box.y, box.w, box.h].filter((n): n is number => typeof n === 'number');
  return nums.every((n) => Number.isFinite(n));
}
