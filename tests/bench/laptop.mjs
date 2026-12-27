// SPDX-License-Identifier: GPL-3.0-or-later
// The bench, on the machine someone actually uses, with nothing to set up:
//
//   npm run bench:laptop
//
// It builds the 300-page file the bench reads if it is not there (with pdf-lib,
// so no Python is needed), runs the same bench the gate runs, and prints the
// figures as a table. The numbers are this machine's, so they are not the
// runner's and are not comparable with the committed baseline: they are what
// this person feels.

import { PDFDocument } from 'pdf-lib';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const big = path.join(root, 'tests', 'bench', 'big.pdf');

if (!fs.existsSync(big)) {
  console.log('building a 300-page file for the bench…');
  const src = await PDFDocument.load(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'sample.pdf')));
  const pdf = await PDFDocument.create();
  const [first] = await pdf.copyPages(src, [0]);
  for (let i = 0; i < 300; i++) pdf.addPage(first);
  fs.writeFileSync(big, await pdf.save());
}

const label = process.argv[2] ?? 'laptop';
const run = spawnSync(process.execPath, [path.join(root, 'tests', 'bench', 'bench.mjs'), label], { cwd: root, stdio: 'inherit' });
if (run.status !== 0) {
  console.error('\nthe bench did not finish. Its own output is above.');
  process.exit(run.status ?? 1);
}

const resultsFile = path.join(root, 'tests', 'bench', `results-${label}.json`);
if (!fs.existsSync(resultsFile)) {
  console.error(`\n${path.relative(root, resultsFile)} was not written, so there is nothing to report.`);
  process.exit(1);
}
const results = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
const numbers = Object.entries(results).filter(([, v]) => typeof v === 'number');
if (!numbers.length) {
  console.error('\nthe bench wrote no numbers. Nothing is reported.');
  process.exit(1);
}

console.log('\nthis machine, this build:');
for (const [name, value] of numbers) {
  const shown = /long task/i.test(name) ? String(value) : `${value} ms`;
  console.log(`  ${name.padEnd(38)} ${shown.padStart(10)}`);
}
console.log('\nThese are this machine\'s numbers, not the build machine\'s: compare them with the same command on another build, not with the committed baseline.');
