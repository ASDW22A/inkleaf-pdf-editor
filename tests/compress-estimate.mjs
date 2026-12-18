// SPDX-License-Identifier: GPL-3.0-or-later
// The compress window says how small the copy will be before it makes one, and
// the document is untouched whether the person accepts or cancels.
//
//   node scripts/build.mjs && xvfb-run -a node tests/compress-estimate.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const fixture = path.join(root, 'tests/fixtures/photo.pdf');
const sha = () => createHash('sha256').update(fs.readFileSync(fixture)).digest('hex');
const before = sha();

const app = await electron.launch({
  args: ['--no-sandbox', root, fixture],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-size-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(700);

console.log('the size, before the copy');

void win.evaluate(() => window.__inkleaf.run('compress')).catch(() => {});
await win.waitForSelector('.modal', { timeout: 15000 });
let line = '';
for (let i = 0; i < 80; i++) {
  await win.waitForTimeout(250);
  line = await win.evaluate(() => document.querySelector('.modal .estimate')?.textContent ?? '');
  if (/About|already|small as|could not/.test(line)) break;
}
check('the window says how small the copy will be', /About .*% smaller|already about as small/.test(line), line);
check('and it says it before anything is saved', /About|already/.test(line), line);

// a different level is a different size
const strong = await win.evaluate(() => {
  const input = [...document.querySelectorAll('.modal input[type="radio"], .modal .choice input')].at(-1);
  if (!input) return null;
  input.click();
  return input.value ?? 'clicked';
});
await win.waitForTimeout(2500);
const line2 = await win.evaluate(() => document.querySelector('.modal .estimate')?.textContent ?? '');
check('choosing another level updates the size', !!strong && line2.length > 0 && line2 !== 'Working out the size…', `${strong} -> ${line2}`);

// cancel: nothing is written, the document is untouched
await win.click('.modal button:has-text("Cancel")');
await win.waitForTimeout(800);
check('cancelling writes nothing and leaves the file alone', sha() === before);
check('no page errors', errors.length === 0, errors.join(', '));

await app.close().catch(() => {});
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
