// SPDX-License-Identifier: GPL-3.0-or-later
// A print a form refuses ends in a stated result, and nothing reaches a
// printer or the print preview. The IMM 1344 form checks its own fields from
// inside the scripts a print runs: a year of birth of letters makes it say
// "Validation Error", and that used to hold the print behind a box nobody sees.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-refused.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/xfa-imm1344e.pdf');
const YEAR = 'Question 5 Person you are sponsoring Date of Birth Year in format YYYY';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, fixture],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => (window.__inkleaf.xfaScripts()?.states?.size ?? 0) > 0, null, { timeout: 60000 });
await win.waitForTimeout(1200);

console.log('a print the form refuses');

// a year of letters: the form's own check says so when a print runs
const box = await win.evaluate((label) => {
  const el = [...document.querySelectorAll('.page .xfaLayer input, .page .xfaLayer textarea')].find((e) => e.getAttribute('aria-label') === label);
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, YEAR);
check('the form has the field the check reads', !!box);
if (box) {
  await win.mouse.click(box.x, box.y);
  await win.waitForTimeout(250);
  await win.keyboard.press('Control+A');
  await win.keyboard.type('abcd');
  await win.waitForTimeout(500);
}

// the form says so as soon as it is typed; that box is closed, and the print
// is what has to end in a stated result of its own
await win.waitForTimeout(1200);
const firstBox = await win.evaluate(() => document.querySelector('#modal-root .modal .modal-title')?.textContent?.trim() ?? null);
if (firstBox) {
  await win.click('#modal-root .modal footer button');
  await win.waitForTimeout(500);
}

void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
let state = null;
for (let i = 0; i < 60; i++) {
  await win.waitForTimeout(250);
  state = await win.evaluate(() => ({
    title: document.querySelector('#modal-root .modal .modal-title')?.textContent?.trim() ?? null,
    body: document.querySelector('#modal-root .modal .modal-text')?.textContent?.trim() ?? null,
    preview: !!document.querySelector('#print-root'),
    busy: !(document.querySelector('#busy')?.hidden ?? true),
  }));
  if (state.title || state.preview) break;
}

check('the print ends in a stated window', state?.title === 'The form stopped the print', JSON.stringify(state));
check('and the words say nothing was sent to the printer',
  /nothing was sent to the printer/i.test(state?.body ?? ''), state?.body ?? '');
check('and the form\'s own words are in it', /Validation Error|error/i.test(state?.body ?? ''), state?.body ?? '');
check('no print preview was built', state?.preview === false, JSON.stringify(state));
// the print is still held while the window is up, by design: it is the print
// that ends, and it ends when the person closes the window
await win.click('#modal-root .modal footer button');
let spinning = true;
for (let i = 0; i < 20 && spinning; i++) {
  await win.waitForTimeout(250);
  spinning = await win.evaluate(() => !(document.querySelector('#busy')?.hidden ?? true));
}
check('and closing it leaves nothing spinning', spinning === false, `busy ${spinning}`);
check('no page errors', errors.length === 0, errors.join(', '));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
