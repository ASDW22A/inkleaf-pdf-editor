// SPDX-License-Identifier: GPL-3.0-or-later
// The folding a search compares Arabic with: the same word written with a
// hamza, a bare alef, a Persian yeh, a teh marbuta or a doubled alef has to
// come out the same, and a hit has to keep its place in the page's own text.
//
//   npm run test:arabic-fold

import { fold, foldWithMap, findRanges, preserve } from '../src/renderer/text-search.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- one word, several ways of writing it ------------------------------------
const same = (a, b) => fold(a) === fold(b);
check('alef with a hamza below reads as a bare alef', same('إيجار', 'ايجار'));
check('alef with a madda reads as a bare alef', same('آخر', 'اخر'));
check('alef with a hamza above reads as a bare alef', same('أول', 'اول'));
check('alef maqsura reads as a yeh', same('مصطفى', 'مصطفي'));
check('a Persian yeh reads as an Arabic yeh', same('ایجار', 'ايجار'));
check('a heh doachashmee reads as a heh', same('تمھید', 'تمهيد'));
check('a keheh reads as a kaf', same('کتاب', 'كتاب'));
check('teh marbuta reads as a heh', same('شقة', 'شقه'));
check('harakat and tatweel are ignored', same('حُرِّر', 'حرر') && same('عـــقد', 'عقد'));
check('presentation forms read as the letters', same('ﻋﻘﺪ', 'عقد') && fold('ﻻ') === 'لا', `${fold('ﻋﻘﺪ')} / ${fold('ﻻ')}`);
check('Arabic-Indic digits read as the digits', same('١٢٥٠٠', '12500'));

// --- what must stay different ------------------------------------------------
check('two different words stay different', !same('عقد', 'عقدة'));
check('a Latin word is only lowercased', fold('Invoice') === 'invoice' && fold('Invoice') !== fold('invoicе'));

// --- a hit keeps its place in the original text ------------------------------
const page = 'القيمة الإيجارية هي مبلغ قدره ١٢٥٠٠ جنيه';
const folded = foldWithMap(page);
const at = folded.text.indexOf(fold('الإيجارية'));
check('the folded page contains the folded word', at >= 0);
const from = folded.map[at], to = folded.map[at + fold('الإيجارية').length - 1] + 1;
check('the hit maps back to the word on the page', page.slice(from, to) === 'الإيجارية', page.slice(from, to));

// --- replacing keeps the page's own characters --------------------------------
check('replacing a word with itself changes nothing', preserve('الإيجار', 'الإيجار') === 'الإيجار');
check('a Persian yeh stays a Persian yeh when the typed word uses an Arabic one',
  preserve('ایجار', 'ايجار') === 'ایجار', preserve('ایجار', 'ايجار'));
check('a letter added to a folded word keeps the word it was added to',
  preserve('ایجار', 'ايجارات') === 'ایجارات', preserve('ایجار', 'ايجارات'));
check('only the letters that differ are written',
  preserve('القيمة الإيجارية', 'القيمة العقارية') === 'القيمة العقارية',
  preserve('القيمة الإيجارية', 'القيمة العقارية'));
check('a whole different word replaces the old one',
  preserve('شقة', 'عقار') === 'عقار', preserve('شقة', 'عقار'));

// --- every hit, no overlap ---------------------------------------------------
const ranges = findRanges(fold('باب بابا باب'), fold('باب'));
check('overlapping candidates are stepped past', ranges.length === 3, JSON.stringify(ranges));
check('no needle means no hits', findRanges('abc', '').length === 0);

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
