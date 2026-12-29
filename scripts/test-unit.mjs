// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the unit tests: the small ones that need no display, no window and no
// network of their own. Each is an ordinary script that prints what it checked
// and exits non-zero when something is wrong, so a new one only has to be
// added to the list below.
//
//   npm run test:unit

import { spawnSync } from 'node:child_process';

/** The scripts, in the order they run. */
const suites = [
  ['test:arabic-fold', 'the folding an Arabic search compares with'],
  ['test:formcalc', 'XFA form calculations'],
  ['test:pagerange', 'the page-range control’s reading of pages, in Arabic and English'],
  ['test:keyboard', 'what a key press stands for, on German, French, Arabic and Russian layouts'],
  ['test:doc-properties', 'the document properties window: read, written, and Arabic'],
  ['test:shellmenu', 'the File Explorer menu’s registry, arguments and naming'],
  ['test:debuglog', 'the debug log and a settings write that fails'],
  ['test:updateflow', 'the update path with fake events'],
  ['test:update-policy', 'what the updater may do on its own'],
  ['test:urlguard', 'what printing a web page refuses to reach'],
  ['test:safewrite', 'a save that runs out of room keeps the document'],
  ['test:prepare', 'what prepare-to-send leaves in a copy, and what it takes out'],
  ['test:markup-roundtrip', 'text marks kept through save, reopen and save again'],
  ['test:mark-opacity', 'how solid a mark is, on screen, in the file and after reopening'],
  ['test:note-replies', 'comment threads and review states kept through a save'],
  ['test:comment-threads', 'the comments list matches the file it is drawn from'],
  ['test:macros', 'what a macro is, what it refuses, and what its report says'],
  ['test:macros-run', 'a run over a folder: one failure is a row, not the end'],
];

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
let failed = 0;

for (const [script, what] of suites) {
  const started = Date.now();
  const run = spawnSync(npm, ['run', '--silent', script], { stdio: 'inherit', shell: process.platform === 'win32' });
  const ms = Date.now() - started;
  if (run.status === 0) {
    console.log(`✓ ${what} (${ms} ms)`);
  } else {
    failed++;
    console.log(`✗ ${what} failed (${ms} ms)`);
  }
}

console.log(failed ? `\n${failed} of ${suites.length} failed` : `\nAll ${suites.length} unit suites passed.`);
process.exit(failed ? 1 : 0);
