// SPDX-License-Identifier: GPL-3.0-or-later
// The folder a macro run is tested on: seven files, each there for a reason.
// Two ordinary text PDFs (the ones that must come out), one multi-page (the
// page range and numbering case), one damaged (truncated at 60%: must fail
// alone, by name), one password-protected (must be skipped, by name), one scan
// with no text (must still come out) and one with a form (must come out with
// the form flattened).
//
// Built from the fixtures the repo already has, so nothing new is invented.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = (name) => fs.readFileSync(path.join(root, 'tests/fixtures', name));

/** A fresh folder of the seven files, and the paths in it. */
export function makeFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-macros-'));
  const folder = path.join(dir, 'Invoices');
  fs.mkdirSync(folder, { recursive: true });

  fs.copyFileSync(path.join(root, 'tests/fixtures/sample.pdf'), path.join(folder, 'a.pdf'));
  fs.copyFileSync(path.join(root, 'tests/fixtures/paragraph.pdf'), path.join(folder, 'b.pdf'));
  fs.copyFileSync(path.join(root, 'tests/fixtures/split.pdf'), path.join(folder, 'multi.pdf'));
  fs.copyFileSync(path.join(root, 'tests/fixtures/password.pdf'), path.join(folder, 'locked.pdf'));
  fs.copyFileSync(path.join(root, 'tests/fixtures/scan.pdf'), path.join(folder, 'scan.pdf'));
  fs.copyFileSync(path.join(root, 'tests/fixtures/form.pdf'), path.join(folder, 'form.pdf'));

  // damaged: the first 60% of a file that is otherwise fine
  const whole = fixture('sample.pdf');
  fs.writeFileSync(path.join(folder, 'damaged.pdf'), whole.subarray(0, Math.floor(whole.length * 0.6)));

  return { dir, folder, files: fs.readdirSync(folder).filter((f) => f.endsWith('.pdf')).sort() };
}

if (process.argv[1] && process.argv[1].endsWith('macros-folder.mjs')) {
  const made = makeFolder();
  console.log(made.folder);
  console.log(made.files.join(' '));
}
