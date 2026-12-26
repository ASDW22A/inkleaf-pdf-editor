// SPDX-License-Identifier: GPL-3.0-or-later
// Pages per sheet is a grid: so many across, so many down, and their product is
// what lands on the paper. 2 across x 1 down is two pages side by side; 1 across
// x 2 down is two pages stacked. Both are 2 pages on the sheet, and only the
// grid tells them apart - which is the whole reason the combo box went away.
//
//   esbuild tests/print-grid.mjs --bundle --platform=node --format=esm --log-level=error --outfile=node_modules/.test-build/print-grid.mjs && node node_modules/.test-build/print-grid.mjs

import './print-grid-dom.mjs';
import {
  DEFAULT_SETTINGS, MAX_ACROSS, MAX_DOWN, MAX_PAGES_PER_SHEET,
  clampGrid, gridFromPerSheet, planSheets,
} from '../src/renderer/print-layout.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const upright = Array.from({ length: 9 }, () => ({ w: 595, h: 842 }));
const settings = (across, down, more = {}) => ({
  ...DEFAULT_SETTINGS, across, down, ...more,
});
const pages = [0, 1, 2, 3, 4, 5, 6, 7, 8];

// --- the grid is the two numbers, and nothing else ---------------------------
console.log('Each pair lays the pages out in its own grid');
const cases = [
  // across, down, cols, rows, pages on a full sheet
  [1, 1, 1, 1, 1],
  [2, 1, 2, 1, 2],
  [1, 2, 1, 2, 2],
  [2, 2, 2, 2, 4],
  [3, 2, 3, 2, 6],
  [3, 3, 3, 3, 9],
  [4, 4, 4, 4, 16],
];
for (const [across, down, cols, rows, per] of cases) {
  const plan = planSheets(pages, settings(across, down), upright);
  const first = plan.sheets[0].filter((p) => p !== null).length;
  check(`${across} × ${down} is ${cols} across and ${rows} down`, plan.cols === cols && plan.rows === rows, `${plan.cols}×${plan.rows}`);
  const wanted = Math.min(per, pages.length);
  check(`  and puts ${wanted} page${wanted > 1 ? 's' : ''} on a full sheet`, first === wanted && plan.sheets[0].length === per, `${first} of ${plan.sheets[0].length}`);
}

// --- the case that did not exist before --------------------------------------
console.log('Two across is side by side, two down is stacked');
{
  const wide = planSheets([0, 1], settings(2, 1), upright);
  const tall = planSheets([0, 1], settings(1, 2), upright);
  check('2 × 1 turns the paper sideways', wide.paper.landscape === true, String(wide.paper.landscape));
  check('1 × 2 keeps the paper upright', tall.paper.landscape === false, String(tall.paper.landscape));
  check('both are two pages on one sheet', wide.sheets.length === 1 && tall.sheets.length === 1, `${wide.sheets.length}/${tall.sheets.length}`);
  check('2 × 1 reads across first', wide.sheets[0][0] === 0 && wide.sheets[0][1] === 1, JSON.stringify(wide.sheets[0]));
  check('1 × 2 reads down first', tall.sheets[0][0] === 0 && tall.sheets[0][1] === 1, JSON.stringify(tall.sheets[0]));
}

// --- order still works inside the grid ---------------------------------------
{
  const rows = planSheets([0, 1, 2, 3], settings(2, 2), upright);
  const cols = planSheets([0, 1, 2, 3], settings(2, 2, { order: 'columns' }), upright);
  check('across then down: 1 2 / 3 4', JSON.stringify(rows.sheets[0]) === '[0,1,2,3]', JSON.stringify(rows.sheets[0]));
  check('down then across: 1 3 / 2 4', JSON.stringify(cols.sheets[0]) === '[0,2,1,3]', JSON.stringify(cols.sheets[0]));
}

// --- a sheet is never asked for more places than the code can lay out --------
console.log('The grid stays inside what can be laid out');
{
  const big = clampGrid(9, 9);
  check(`nothing is wider than ${MAX_ACROSS} across`, big.across === MAX_ACROSS, JSON.stringify(big));
  check(`nothing is longer than ${MAX_DOWN} down`, big.down === MAX_DOWN, JSON.stringify(big));
  check(`and no sheet holds more than ${MAX_PAGES_PER_SHEET} pages`, big.across * big.down <= MAX_PAGES_PER_SHEET, JSON.stringify(big));
  check('a zero or a word becomes one place', JSON.stringify(clampGrid(0, Number('x'))) === JSON.stringify({ across: 1, down: 1 }), JSON.stringify(clampGrid(0, Number('x'))));
  check('3 × 7 is cut down to 3 × 4', JSON.stringify(clampGrid(3, 7)) === JSON.stringify({ across: 3, down: 4 }), JSON.stringify(clampGrid(3, 7)));
  check('5 × 5 becomes 4 × 4, not 5 × 3', JSON.stringify(clampGrid(5, 5)) === JSON.stringify({ across: 4, down: 4 }), JSON.stringify(clampGrid(5, 5)));
  const plan = planSheets(pages, settings(4, 4), upright);
  check('the biggest sheet draws 16 places and 9 pages', plan.sheets[0].length === 16 && plan.sheets[0].filter((p) => p !== null).length === 9, JSON.stringify(plan.sheets[0]));
}

// --- what an older setting means now -----------------------------------------
console.log('A setting written before the steppers keeps its shape');
for (const [perSheet, across, down] of [[1, 1, 1], [2, 2, 1], [4, 2, 2], [6, 3, 2], [9, 3, 3], [16, 4, 4]]) {
  const grid = gridFromPerSheet(perSheet);
  check(`${perSheet} pages per sheet becomes ${across} × ${down}`, grid.across === across && grid.down === down, JSON.stringify(grid));
  check(`  and still holds ${perSheet} page${perSheet > 1 ? 's' : ''}`, grid.across * grid.down === perSheet, String(grid.across * grid.down));
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
