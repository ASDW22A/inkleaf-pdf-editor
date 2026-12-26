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

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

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
  if (/The copy would be|comes out at|could not/.test(line)) break;
}
check('the window says how big the copy would be', /The copy would be .*% smaller than/.test(line), line);
check('and says the number was measured, not guessed', /Measured by compressing it now/.test(line), line);
check('and says nothing is written yet', /nothing is written until you press Compress/.test(line), line);

// three methods, each saying what it does to pictures and that fonts are safe
const methods = await win.evaluate(() => [...document.querySelectorAll('.modal .choice')].map((el) => el.textContent.replace(/\s+/g, ' ').trim()));
console.log('  methods:', JSON.stringify(methods));
check('three methods are offered', methods.length === 3, JSON.stringify(methods));
check('the first leaves the photos alone and says so', /Photos are left exactly as they are/.test(methods[0] ?? ''), methods[0] ?? '');
// the numbers are the ones the core uses (Level::settings in
// core/src/compress.rs): 200 dpi at quality 80, then 150 at 70. They were
// asserted as 150 and 96, which is what the rows used to claim and what the
// code had stopped doing.
check('the second says what it does to photos', /caps photos at 200 dpi/.test(methods[1] ?? '') && /JPEG quality 80/.test(methods[1] ?? ''), methods[1] ?? '');
check('the third says what it does to photos', /caps photos at 150 dpi/.test(methods[2] ?? '') && /JPEG quality 70/.test(methods[2] ?? ''), methods[2] ?? '');
check('every one of them says fonts are not touched', methods.every((m) => /fonts are not touched/.test(m)), JSON.stringify(methods));
check('and none of them claims the result cannot look worse', methods.every((m) => !/without losing quality|perfectly sharp|Best quality|looks the same on screen/i.test(m)), JSON.stringify(methods));

// a different level is a different size
const strong = await win.evaluate(() => {
  const input = [...document.querySelectorAll('.modal input[type="radio"], .modal .choice input')].at(-1);
  if (!input) return null;
  input.click();
  return input.value ?? 'clicked';
});
await win.waitForTimeout(2500);
const line2 = await win.evaluate(() => document.querySelector('.modal .estimate')?.textContent ?? '');
check('choosing another level updates the size', !!strong && line2.length > 0 && line2 !== 'Working out the size…' && line2 !== line, `${strong} -> ${line2}`);
check('and the other level promises a different size', (line2.match(/([\d.]+) MB|([\d.]+) KB/) ?? [])[0] !== (line.match(/([\d.]+) MB|([\d.]+) KB/) ?? [])[0], `${line} -> ${line2}`);

// cancel: nothing is written, the document is untouched
await win.click('.modal button:has-text("Cancel")');
await win.waitForTimeout(800);
check('cancelling writes nothing and leaves the file alone', sha() === before);
check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
