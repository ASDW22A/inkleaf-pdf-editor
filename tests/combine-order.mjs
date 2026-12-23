// SPDX-License-Identifier: GPL-3.0-or-later
// The list a combine is built from: what order it starts in, what adding,
// removing and moving do, where each row starts in the merged file, and what
// the file is called. No window and no files: this is the rule, not the drawing.
//
//   npm run test:combineorder

import {
  addFiles, combineName, defaultOrder, itemKey, move, moveDown, moveUp, pageStarts, removeAt, totals,
} from '../src/shared/combine-order.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${label}${extra ? `\n       ${extra}` : ''}`);
  } else {
    console.log(`  ok ${label}`);
  }
};
const names = (list) => list.map((i) => i.name).join(', ');
const file = (name, pages, extra = {}) => ({ name, pages, ...extra });

// --- the order it starts in -------------------------------------------------------------------
const start = defaultOrder([file('page 10.pdf', 2), file('page 2.pdf', 3), file('scan.pdf', 1)]);
check('name order, numbers counted as numbers', names(start) === 'page 2.pdf, page 10.pdf, scan.pdf', names(start));

// --- moving -----------------------------------------------------------------------------------
const moved = moveUp(start, 2);
check('a row moves up one place', names(moved) === 'page 2.pdf, scan.pdf, page 10.pdf', names(moved));
check('and back down', names(moveDown(moved, 1)) === names(start), names(moveDown(moved, 1)));
check('the top row does not move up', names(moveUp(start, 0)) === names(start));
check('the bottom row does not move down', names(moveDown(start, 2)) === names(start));
check('a row can go straight to the end', names(move(start, 0, 3)) === 'page 10.pdf, scan.pdf, page 2.pdf', names(move(start, 0, 3)));
check('moving to where it already is changes nothing', names(move(start, 1, 1)) === names(start));
check('a move past the end lands at the end', names(move(start, 0, 99)) === 'page 10.pdf, scan.pdf, page 2.pdf', names(move(start, 0, 99)));
check('the list handed in is not touched', names(start) === 'page 2.pdf, page 10.pdf, scan.pdf', names(start));

// --- adding -----------------------------------------------------------------------------------
const added = addFiles(start, [file('zz.pdf', 1), file('aa.pdf', 4), file('page 2.pdf', 3)]);
check('new files go on the end', names(added.list) === 'page 2.pdf, page 10.pdf, scan.pdf, aa.pdf, zz.pdf', names(added.list));
check('a file already in the list is not added twice', added.added === 2 && added.already.length === 1, JSON.stringify(added.already));
check('and it is named in the note', added.already[0] === 'page 2.pdf', added.already.join(', '));
const byPath = addFiles([{ path: 'C:\\a\\one.pdf', name: 'one.pdf' }], [{ path: 'c:\\A\\ONE.pdf', name: 'one.pdf' }]);
check('the same path in another case is the same file', byPath.added === 0, JSON.stringify(byPath.already));
check('two files with one name in different folders are two rows',
  addFiles([{ path: 'C:\\a\\scan.pdf', name: 'scan.pdf' }], [{ path: 'C:\\b\\scan.pdf', name: 'scan.pdf' }]).added === 1);

// --- removing ---------------------------------------------------------------------------------
check('a row can be removed', names(removeAt(start, 1)) === 'page 2.pdf, scan.pdf');
check('removing one that is not there changes nothing', names(removeAt(start, 9)) === names(start));

// --- where each row starts in the merged file --------------------------------------------------
check('the first row starts on page 1', pageStarts(start)[0] === 1);
check('each row starts after the pages before it', JSON.stringify(pageStarts(start)) === '[1,4,6]', JSON.stringify(pageStarts(start)));
check('an uncounted row leaves the ones after it unknown', JSON.stringify(pageStarts([file('a.pdf', 2), { name: 'b.docx' }, file('c.pdf', 1)])) === '[1,3,null]',
  JSON.stringify(pageStarts([file('a.pdf', 2), { name: 'b.docx' }, file('c.pdf', 1)])));
check('a row that will be skipped does not add pages', JSON.stringify(pageStarts([file('a.pdf', 2), { name: 'b.pdf', pages: 9, problem: 'damaged' }])) === '[1,3]',
  JSON.stringify(pageStarts([file('a.pdf', 2), { name: 'b.pdf', pages: 9, problem: 'damaged' }])));

// --- what it comes to -------------------------------------------------------------------------
check('the total is every counted page', totals(start).pages === 6, JSON.stringify(totals(start)));
check('uncounted rows are counted as unknown, not as zero', totals([file('a.pdf', 2), { name: 'b.docx' }]).unknown === 1);
check('skipped rows are their own number', totals([file('a.pdf', 2), { name: 'b.zip', problem: 'not a PDF' }]).skipped === 1);

// --- what the file is called ------------------------------------------------------------------
check('named after the first row, counting the others', combineName(start) === 'page 2+2.pdf', combineName(start));
check('one file keeps its own name', combineName([file('scan.pdf', 1)]) === 'scan.pdf');
check('a reorder renames the file', combineName(move(start, 2, 0)) === 'scan+2.pdf', combineName(move(start, 2, 0)));
check('moving one place keeps the first row', combineName(moveUp(start, 2)) === 'page 2+2.pdf', combineName(moveUp(start, 2)));
check('a skipped row is not counted in the name', combineName([file('a.pdf', 1), { name: 'b.zip', problem: 'not a PDF' }]) === 'a.pdf', combineName([file('a.pdf', 1), { name: 'b.zip', problem: 'not a PDF' }]));
check('nothing usable still has a name', combineName([{ name: 'b.zip', problem: 'not a PDF' }]) === 'Combined.pdf');
check('a key is the path when there is one', itemKey({ path: 'C:\\x\\a.pdf', name: 'a.pdf' }) !== itemKey({ path: 'C:\\y\\a.pdf', name: 'a.pdf' }));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll combine-order checks passed.');
process.exit(failures ? 1 : 0);
