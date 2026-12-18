// SPDX-License-Identifier: GPL-3.0-or-later
// The run, in the real app, over the seven-file folder: five outputs, the
// damaged file failed by name, the protected one skipped by name, every input
// byte-identical afterwards, no temporary file left behind, and a report.txt
// that names the damaged file.
//
//   node scripts/build.mjs && xvfb-run -a node tests/macros-app.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeFolder } from './macros-folder.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const made = makeFolder();
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const before = new Map(made.files.map((f) => [f, sha(path.join(made.folder, f))]));

const macro = {
  id: 'test-1',
  name: 'Compress and number',
  steps: [
    { kind: 'numbers', settings: { numbers: { style: 'plain', vertical: 'bottom', align: 'center', size: 10, start: 1, skipFirst: false } } },
    { kind: 'compress', settings: { level: 'balanced' } },
  ],
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-macros-profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 25000 });
await win.waitForTimeout(700);

console.log('a macro over seven files');

const result = await win.evaluate(async ({ macro, folder }) => {
  const out = await window.__inkleaf.macros.run(macro, folder);
  return { report: out.report, text: out.reportText, folder: out.folder };
}, { macro, folder: made.folder });

const rows = result.report.rows;
const row = (name) => rows.find((r) => r.input === name);

check('every file has a row', rows.length === 7, `${rows.length}`);
check('the two ordinary files came out', row('a.pdf')?.outcome === 'done' && row('b.pdf')?.outcome === 'done',
  JSON.stringify([row('a.pdf'), row('b.pdf')]));
check('the multi-page file came out', row('multi.pdf')?.outcome === 'done', JSON.stringify(row('multi.pdf')));
check('the scan came out', row('scan.pdf')?.outcome === 'done', JSON.stringify(row('scan.pdf')));
check('the form came out', row('form.pdf')?.outcome === 'done', JSON.stringify(row('form.pdf')));
check('five outputs and no more', result.report.done === 5, `${result.report.done}`);
check('the damaged file failed, by name', row('damaged.pdf')?.outcome === 'failed', JSON.stringify(row('damaged.pdf')));
check('the protected file was skipped, by name',
  row('locked.pdf')?.outcome === 'skipped' && row('locked.pdf')?.note === 'Needs a password',
  JSON.stringify(row('locked.pdf')));

const outDir = result.folder;
check('the outputs went into a new folder beside the source, not inside it',
  outDir.endsWith('Invoices (Compress and number)')
  && path.dirname(outDir) === path.dirname(made.folder)
  && outDir !== made.folder, outDir);
const written = fs.existsSync(outDir) ? fs.readdirSync(outDir).sort() : [];
check('the folder holds five files and the report', written.filter((f) => f.endsWith('.pdf')).length === 5, written.join(','));
check('no output was written for the damaged file', !written.some((f) => f.startsWith('damaged')));
check('no output was written for the locked file', !written.some((f) => f.startsWith('locked')));
check('no temporary file was left behind', !written.some((f) => f.includes('.inkleaf-')), written.join(','));
check('the report file is there and names the damaged file',
  written.includes('report.txt') && fs.readFileSync(path.join(outDir, 'report.txt'), 'utf8').includes('damaged.pdf'));

let identical = true;
for (const [name, hash] of before) {
  if (sha(path.join(made.folder, name)) !== hash) identical = false;
}
check('every input is byte for byte what it was', identical);
check('no page errors', errors.length === 0, errors.join(', '));

await app.close();
console.log(`\nfiles in ${outDir}`);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
