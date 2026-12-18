// SPDX-License-Identifier: GPL-3.0-or-later
// The page-range control's reading of what the user typed, and the sentences
// it says back in Arabic and English. The control itself is a window piece,
// but everything that decides *which pages* a choice means is plain code, and
// that is what this checks:
//
//   Latin, Arabic-Indic and Persian digits are the same range
//   "1-5", "9-12", "5-", "-3", "5-1" and "1,3,5" all read
//   a range past the last page, below 1, or unreadable is refused, in words
//   odd and even keep the pages of the range; reverse turns the order round
//   "current page" with nothing on screen says so, and no document says so
//   the count is an Arabic sentence, in the digits the app's one number
//   formatter gives that locale (Latin for "ar", Arabic-Indic for "ar-EG")
//
//   npm run test:pagerange

import fs from 'node:fs';
import path from 'node:path';
import { setLocale } from '../src/shared/i18n.ts';
import {
  chosenSentence, describePages, normalizeDigits, parseRangeText, problemText, resolvePageRange, tidyRangeText,
} from '../src/shared/page-range.ts';

// the bundle runs from node_modules/.test-build, so the repo is the working directory
const root = process.cwd();
let failures = 0;
const check = (label, ok, extra = '') => {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${label}${extra ? `\n       ${extra}` : ''}`);
  } else console.log(`  ok   ${label}`);
};
const same = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`);
const range = (start, end) => {
  const step = start <= end ? 1 : -1;
  const pages = [];
  for (let page = start; page !== end + step; page += step) pages.push(page - 1);
  return pages;
};

// --- reading a typed range -------------------------------------------------------

same('1-5 is the first five pages', parseRangeText('1-5', 31), { groups: [range(1, 5)] });
same('9-12 is four pages', parseRangeText('9-12', 31), { groups: [range(9, 12)] });
same('5- runs to the last page', parseRangeText('5-', 12), { groups: [range(5, 12)] });
same('-3 starts at the first page', parseRangeText('-3', 12), { groups: [range(1, 3)] });
same('5-1 runs backwards', parseRangeText('5-1', 12), { groups: [range(5, 1)] });
same('1,3,5 is three single pages', parseRangeText('1,3,5', 12), { groups: [[0], [2], [4]] });
same('1-2, 7-9 is two runs', parseRangeText('1-2, 7-9', 12), { groups: [range(1, 2), range(7, 9)] });
same('a semicolon separates too', parseRangeText('1-2; 5', 12), { groups: [range(1, 2), [4]] });
same('spaces are forgiven', parseRangeText(' 1 - 3 , 5 ', 12), { groups: [range(1, 3), [4]] });
same('"to" is a range', parseRangeText('2 to 4', 12), { groups: [range(2, 4)] });

// Arabic is not a second pass: the same range, typed on an Arabic keyboard
same('Arabic-Indic digits read the same', parseRangeText('١-٥', 31), parseRangeText('1-5', 31));
same('Arabic-Indic single pages read the same', parseRangeText('١،٣،٥', 12), parseRangeText('1,3,5', 12));
same('the Arabic thousands separator separates', parseRangeText('١٬٣', 12), parseRangeText('1,3', 12));
same('Persian digits read the same', parseRangeText('۱-۵', 31), parseRangeText('1-5', 31));
same('open ends in Arabic digits', parseRangeText('٥-', 12), parseRangeText('5-', 12));
same('digits normalize to Western', normalizeDigits('١٢٣٤٥٦٧٨٩۰۱'), '12345678901');
// what the field shows once the user leaves it: the same range, the app's digits
same('a typed Arabic range is tidied to the app’s digits', tidyRangeText(' ١-٣ '), '1-3');
same('and keeps its meaning', parseRangeText(tidyRangeText('١-٣'), 12), parseRangeText('1-3', 12));
same('the Arabic comma is tidied too', tidyRangeText('١،٣،٥'), '1,3,5');
same('a range already in the app’s digits is left alone', tidyRangeText('2-4'), '2-4');

// refusals, each with its own reason
same('past the last page', parseRangeText('1-99', 31), { problem: { kind: 'past-end', page: 99, last: 31 } });
same('a page below 1', parseRangeText('0', 31), { problem: { kind: 'below-one', page: 0 } });
same('nonsense is named', parseRangeText('2-3-4', 31), { problem: { kind: 'unreadable', part: '2-3-4' } });
same('letters are named', parseRangeText('abc', 31), { problem: { kind: 'unreadable', part: 'abc' } });
same('nothing typed is nothing chosen', parseRangeText('   ', 31), { problem: { kind: 'empty' } });

// --- what the choice resolves to -------------------------------------------------

const all = { mode: 'all', text: '', subset: 'all', reverse: false };
same('all pages', resolvePageRange(all, 4, 0).pages, [0, 1, 2, 3]);
same('all pages, odd only', resolvePageRange({ ...all, subset: 'odd' }, 4, 0).pages, [0, 2]);
same('all pages, even only', resolvePageRange({ ...all, subset: 'even' }, 4, 0).pages, [1, 3]);
same('all pages, reversed', resolvePageRange({ ...all, reverse: true }, 4, 0).pages, [3, 2, 1, 0]);
same('a range, odd only keeps the odd pages of it', resolvePageRange({ ...all, mode: 'range', text: '2-7', subset: 'odd' }, 12, 0).pages, [2, 4, 6]);
same('a range, reversed runs backwards', resolvePageRange({ ...all, mode: 'range', text: '1-3', reverse: true }, 12, 0).pages, [2, 1, 0]);
same('a page typed twice is used once', resolvePageRange({ ...all, mode: 'range', text: '1-3, 2' }, 12, 0).pages, [0, 1, 2]);
same('the page on screen', resolvePageRange({ ...all, mode: 'current' }, 12, 4).pages, [4]);
same('the page on screen ignores the subset', resolvePageRange({ ...all, mode: 'current', subset: 'even' }, 12, 0).pages, [0]);

const nothing = (choice, pages, current = 0) => resolvePageRange(choice, pages, current);
same('no document, no pages', nothing(all, 0, null), { pages: [], problem: { kind: 'no-document' } });
same('current page with nothing on screen', nothing({ ...all, mode: 'current' }, 12, null), { pages: [], problem: { kind: 'no-current' } });
same('an empty range says what to do', nothing({ ...all, mode: 'range', text: '' }, 12), { pages: [], problem: { kind: 'empty' } });
same('a range past the end', nothing({ ...all, mode: 'range', text: '10-40' }, 12), { pages: [], problem: { kind: 'past-end', page: 40, last: 12 } });
same('a range with no odd pages', nothing({ ...all, mode: 'range', text: '2', subset: 'odd' }, 12), { pages: [], problem: { kind: 'no-odd' } });
same('a range with no even pages', nothing({ ...all, mode: 'range', text: '3', subset: 'even' }, 12), { pages: [], problem: { kind: 'no-even' } });

// --- the list of pages, and the sentence ----------------------------------------

setLocale('en', {});
same('runs are written as ranges', describePages([0, 1, 2, 4]), '1-3, 5');
same('a backwards run keeps its direction', describePages([11, 10, 9]), '12-10');
same('singles stay singles', describePages([1, 3, 5]), '2, 4, 6');
check('a long list is cut in the middle', describePages(range(1, 31)).length <= 48, describePages(range(1, 31)));
same('an empty list is an empty line', describePages([]), '');

// the Arabic the user reads: sentence, digits, and no Latin left behind
const arabic = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/i18n/ar.json'), 'utf8')).strings;
setLocale('ar', arabic);
same('two pages, in Arabic', chosenSentence(2), 'صفحتان محددتان');
same('eleven pages, in Arabic, in Arabic-Indic digits, since it is a count in a sentence', chosenSentence(11), '١١ صفحة محددة');
same('one page, in Arabic', chosenSentence(1), 'صفحة واحدة محددة');
same('no pages, in Arabic', chosenSentence(0), 'لم تُحدَّد صفحات');
same('the page list, with the Arabic comma', describePages([0, 1, 2, 4]), '1-3، 5');
same('the document’s size in Arabic', problemText({ kind: 'past-end', page: 40, last: 12 }), 'يحتوي هذا المستند على ١٢ صفحة.');
same('the empty-range hint in Arabic', problemText({ kind: 'empty' }), 'اكتب الصفحات التي تريدها، مثل ١ إلى ٥.');
same('the unreadable part is left as a placeholder', problemText({ kind: 'unreadable', part: '٢-٣-٤' }), '«{part}» ليست صفحة ولا مدى.');
check('no English sentence is shown in Arabic', !/[A-Za-z]/.test([chosenSentence(5), problemText({ kind: 'no-odd' }), problemText({ kind: 'no-current' })].join(' ')));

// A count in a sentence takes the sentence's digits in every Arabic locale; a
// page number is a value, so the list of pages stays in the Western digits the
// page counter, the thumbnails and the page field are in.
setLocale('ar-EG', arabic);
same('Arabic-Indic digits for the count in every Arabic locale', chosenSentence(11), '١١ صفحة محددة');
same('the page list stays in the digits a page number is written in', describePages([0, 1, 2, 4]), '1-3, 5');
same('and the count of pages in a sentence is Arabic-Indic', problemText({ kind: 'past-end', page: 40, last: 12 }), 'يحتوي هذا المستند على ١٢ صفحة.');

// --- the order of the digits never turns round -----------------------------------

setLocale('en', {});
for (const typed of ['1-5', '١-٥', '9-12', '١٢-٩', '5-1']) {
  const parsed = parseRangeText(typed, 31);
  const pages = parsed.groups.flat();
  const first = normalizeDigits(typed).split('-')[0];
  check(`"${typed}" starts at ${first}`, pages[0] === Number(first) - 1, JSON.stringify(pages.slice(0, 3)));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall page-range checks passed');
process.exit(failures ? 1 : 0);
