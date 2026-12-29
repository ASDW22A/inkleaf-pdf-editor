// SPDX-License-Identifier: GPL-3.0-or-later
// A fresh id for a mark, a page or a field. Its own module so that reading a
// file's marks (other-marks.ts) doesn't have to pull in geometry.ts.

export function newId(prefix = 'a'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-3)}`;
}
