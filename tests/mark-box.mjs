// SPDX-License-Identifier: GPL-3.0-or-later
// A mark whose box is not a number is refused, not written: a rotated or
// cropped page can hand back an edge nobody expected, and a NaN rect can land
// anywhere or make a reader refuse the page.
//
//   node --experimental-strip-types tests/mark-box.mjs

import { isFiniteBox } from '../src/renderer/mark-box.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

check('a mark with a real box is allowed', isFiniteBox({ x: 10, y: 20, w: 30, h: 40 }));
check('a NaN x is refused', !isFiniteBox({ x: NaN, y: 20, w: 30, h: 40 }));
check('a NaN y is refused', !isFiniteBox({ x: 10, y: NaN, w: 30, h: 40 }));
check('an infinite width is refused', !isFiniteBox({ x: 10, y: 20, w: Infinity, h: 40 }));
check('a mark with no box at all is allowed', isFiniteBox({ id: 'ink_1', type: 'ink' }));
check('a negative box is still a box', isFiniteBox({ x: -5, y: -5, w: 10, h: 10 }));

if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
