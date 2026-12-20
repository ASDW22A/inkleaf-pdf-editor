// SPDX-License-Identifier: GPL-3.0-or-later
// The part of a macro that has no DOM in it: what may be added to one, the
// order the run applies its steps in, how a taken name becomes the next free
// one, what the report says, and the macro as a file.
//
//   node --experimental-strip-types tests/macros.mjs

import {
  addStep, buildReport, canAddStep, freeName, moveStep, orderedSteps,
  outputFolderName, parseMacro, reportText, rowNote, serialiseMacro,
} from '../src/renderer/macros.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const macro = (steps = []) => ({ id: 'm1', name: 'Compress and number', steps });
const step = (kind, extra = {}) => ({ kind, settings: {}, ...extra });

console.log('what a macro is');

// --- 1. what may be added ------------------------------------------------
check('a document step is allowed on an empty macro', canAddStep(macro(), step('numbers')).ok);
check('a finish step is allowed too', canAddStep(macro([step('numbers')]), step('compress')).ok);
check('a conversion is allowed as the last step', canAddStep(macro([step('numbers')]), step('word')).ok);
check('nothing may follow a conversion',
  !canAddStep(macro([step('numbers'), step('word')]), step('compress')).ok);
check('a second conversion is refused',
  !canAddStep(macro([step('word')]), step('html')).ok);
check('a "current page" range is refused',
  !canAddStep(macro(), step('watermark', { pages: { mode: 'current', text: '', subset: 'all' } })).ok);
check('a "selected pages" range is refused',
  !canAddStep(macro(), step('watermark', { pages: { mode: 'selected', text: '', subset: 'all' } })).ok);
check('a typed range is allowed',
  canAddStep(macro(), step('watermark', { pages: { mode: 'range', text: '1-3', subset: 'all' } })).ok);
check('a refused step leaves the macro alone', addStep(macro([step('word')]), step('html')).refused !== null);

// --- 2. the order the run applies ---------------------------------------
{
  const m = macro([step('compress'), step('numbers'), step('word'), step('watermark')]);
  const kinds = orderedSteps(m).map((s) => s.kind);
  check('the run applies document steps, then finish, then output',
    kinds.join(',') === 'numbers,watermark,compress,word', kinds.join(','));
}

// --- 3. moving a step stays inside its group -----------------------------
{
  const m = macro([step('numbers'), step('watermark'), step('compress')]);
  check('a document step can move within its group',
    moveStep(m, 0, 1).steps.map((s) => s.kind).join(',') === 'watermark,numbers,compress');
  check('and cannot cross the export',
    moveStep(m, 0, 2).steps.map((s) => s.kind).join(',') === 'numbers,watermark,compress');
}

// --- 4. where the results go, and what they are called -------------------
check('the output folder is beside the source and named after both',
  outputFolderName('/home/me/Invoices', 'Compress and number') === 'Invoices (Compress and number)',
  outputFolderName('/home/me/Invoices', 'Compress and number'));
check('a trailing slash does not change it',
  outputFolderName('/home/me/Invoices/', 'Compress and number') === 'Invoices (Compress and number)');
{
  const taken = new Set(['a.pdf']);
  check('a free name is kept as it is', freeName(taken, 'b.pdf') === 'b.pdf');
  check('a taken name counts up', freeName(taken, 'a.pdf') === 'a (2).pdf', freeName(taken, 'a.pdf'));
  taken.add('a (2).pdf');
  check('and counts up again', freeName(taken, 'a.pdf') === 'a (3).pdf', freeName(taken, 'a.pdf'));
}

// --- 5. the report ------------------------------------------------------
{
  const rows = buildReport([
    { input: 'a.pdf', outcome: 'done', output: 'a.pdf', sizeBefore: 100, sizeAfter: 60 },
    { input: 'b.pdf', outcome: 'skipped', note: 'password' },
    { input: 'c.pdf', outcome: 'failed', note: 'The page range does not fit' },
  ]);
  check('three outcomes are counted apart', rows.done === 1 && rows.skipped === 1 && rows.failed === 1);
  check('a skipped file says why in the app\'s own words', rows.rows[1].note === 'Needs a password', rows.rows[1].note);
  check('a failed file names the failure', rows.rows[2].note.startsWith('Failed:'), rows.rows[2].note);
  check('a done file with no note says so', rows.rows[0].note === 'Done');
  const text = reportText(rows, 'Compress and number');
  check('the report text names the macro', text.includes('Compress and number'));
  check('and names every file', text.includes('a.pdf') && text.includes('b.pdf') && text.includes('c.pdf'));
  check('and counts the outcomes', /Done: 1\s+Skipped: 1\s+Failed: 1/.test(text), text.split('\n')[1]);
  const sized = reportText(buildReport([
    { input: 'big.pdf', outcome: 'done', output: 'big.pdf', sizeBefore: 1_500_000, sizeAfter: 840_000 },
  ]), 'Compress and number');
  check('a done row says what the file weighed before and after', sized.includes('1.5 MB -> 840 KB'), sized);
}

// --- 6. the macro as a file ---------------------------------------------
{
  const m = { id: 'm1', name: 'Compress and number', steps: [step('numbers'), step('compress')] };
  const back = parseMacro(serialiseMacro(m));
  check('a macro round-trips through its file', 'macro' in back && back.macro.steps.length === 2);
  check('and keeps its name', 'macro' in back && back.macro.name === 'Compress and number');
  check('a file that is not JSON is refused', 'error' in parseMacro('{oops'));
  check('a macro with no name is refused', 'error' in parseMacro(JSON.stringify({ steps: [] })));
  check('a macro with no steps is refused', 'error' in parseMacro(JSON.stringify({ name: 'x' })));
  check('a step this version does not know is refused',
    'error' in parseMacro(JSON.stringify({ name: 'x', steps: [{ kind: 'teleport' }] })),
    JSON.stringify(parseMacro(JSON.stringify({ name: 'x', steps: [{ kind: 'teleport' }] }))));
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nAll macros checks passed.');
