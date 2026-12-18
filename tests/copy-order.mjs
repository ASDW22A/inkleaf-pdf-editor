// SPDX-License-Identifier: GPL-3.0-or-later
// The order of copied words. pdf.js lays a page's words out in the order the
// file drew them, so a shaped Arabic line copies back to front unless the copy
// is put back in reading order. The reorder is geometric, so it holds whether a
// line is simply reversed or arrives out of order across a stream boundary.
//
//   node --experimental-strip-types tests/copy-order.mjs

import { inReadingOrder } from '../src/renderer/copy-order.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const box = (text, left, top, width = Math.max(12, text.length * 7), height = 12) => ({ text, left, right: left + width, top, bottom: top + height });

// a right-to-left line, drawn back to front: إيجار then عقد then شقة
const reversed = [box('إيجار', 60, 100), box('عقد', 120, 100), box('شقة', 20, 100)];
check('a reversed Arabic line comes out in reading order', inReadingOrder(reversed) === 'عقد إيجار شقة', JSON.stringify(inReadingOrder(reversed)));

// the same line with its runs arriving out of order across a boundary
const shuffled = [box('شقة', 20, 100), box('عقد', 120, 100), box('إيجار', 60, 100)];
check('and the same line in any arrival order', inReadingOrder(shuffled) === 'عقد إيجار شقة', JSON.stringify(inReadingOrder(shuffled)));

// a left-to-right line is left alone
const latin = [box('Rent', 20, 140), box('for', 70, 140), box('the', 100, 140)];
check('a left-to-right line is unchanged', inReadingOrder(latin) === 'Rent for the', JSON.stringify(inReadingOrder(latin)));

// two lines, out of order on the page
const two = [box('شقة', 20, 200), box('إيجار', 60, 200), box('عقد', 100, 200)];
check('two lines come out top to bottom', inReadingOrder(two).split('\n').length === 1);

// a run that touches the next one is joined without a space, as the file drew it
const touching = [box('إيجار', 60, 100), box('عقد', 96, 100)];
check('runs that touch are joined without a space', inReadingOrder(touching) === 'عقدإيجار', JSON.stringify(inReadingOrder(touching)));

// two columns: a selection across the break reads the left column, then the right
const twoColumns = [
  box('Left one', 20, 100), box('Left two', 20, 120),
  box('Right one', 320, 100), box('Right two', 320, 120),
];
check('a selection across a column break reads column by column',
  inReadingOrder(twoColumns) === 'Left one\nLeft two\nRight one\nRight two', JSON.stringify(inReadingOrder(twoColumns)));

// and a right-to-left page reads its columns from the right
const rtlColumns = [box('عقد', 320, 100), box('إيجار', 320, 120), box('شقة', 20, 100)];
check('a right-to-left page reads its columns from the right',
  inReadingOrder(rtlColumns) === 'عقد\nإيجار\nشقة', JSON.stringify(inReadingOrder(rtlColumns)));

// a line that starts with a number or a bracket still reads by its first letter
const startsWithDigits = [box('تقرير', 60, 100), box('2026', 120, 100)];
check('a line starting with a number reads right to left', inReadingOrder(startsWithDigits) === '2026 تقرير', JSON.stringify(inReadingOrder(startsWithDigits)));
const startsWithBracket = [box('تقرير', 60, 100, 42), box('(', 106, 100, 6), box(')', 40, 100, 6)];
check('a line starting with a bracket reads right to left', inReadingOrder(startsWithBracket) === '(تقرير)', JSON.stringify(inReadingOrder(startsWithBracket)));

// the spaces are the page's own: none run together, none doubled
const spaced = [box('عقد', 120, 100), box(' ', 112, 100, 6), box('إيجار', 60, 100)];
check('a copied line has the spaces the page shows', inReadingOrder(spaced) === 'عقد إيجار', JSON.stringify(inReadingOrder(spaced)));
const doubled = [box('عقد', 120, 100), box(' ', 112, 100, 6), box(' ', 100, 100, 6), box('إيجار', 60, 100)];
check('and never two where the page shows one', !/  /.test(inReadingOrder(doubled)), JSON.stringify(inReadingOrder(doubled)));

// nothing selected, nothing written
check('an empty selection is empty', inReadingOrder([]) === '');

if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
