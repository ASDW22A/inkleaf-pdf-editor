// SPDX-License-Identifier: GPL-3.0-or-later
// The builder window, pressed the way a person presses it: type a name, add a
// step, Save, and then Run. The suites were green while Save and Run did
// nothing at all, because nothing ever pressed them - so this test exists to
// press them, and it fails if either one leaves the window sitting there.
//
//   node scripts/build.mjs && xvfb-run -a node tests/macros-builder.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFolder } from './macros-folder.mjs';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const made = makeFolder();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-builder-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
// the folder picker is a native dialog: answered here, in the main process
await app.evaluate(({ dialog }, folder) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
}, made.folder);

const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 25000 });
await win.waitForTimeout(700);

const top = () => win.locator('.modal').last();
const openBuilder = async () => {
  void win.evaluate(() => window.__inkleaf.run('macros')).catch(() => {});
  await win.waitForSelector('.modal', { timeout: 15000 });
  await win.waitForTimeout(250);
};
const addStep = async (label, answer) => {
  await top().locator('button', { hasText: label }).click();
  await win.waitForTimeout(450);
  await answer(top());
  await win.waitForTimeout(450);
};

console.log('the builder, pressed');

// --- Save ------------------------------------------------------------------
await openBuilder();
await top().locator('input[type="text"]').fill('Compress and number');
await top().locator('button', { hasText: 'Choose a folder' }).click();
await win.waitForTimeout(800);
check('the folder is taken', /files/.test((await top().textContent()) ?? ''), 'no file count shown');

await addStep('Rotate…', async (m) => { await m.locator('button', { hasText: 'Use it' }).click(); });
const listed = await win.evaluate(() => [...document.querySelectorAll('.macro-step-name')].map((e) => e.textContent));
check('a step is added and shows in the list', listed.length === 1 && listed[0] === 'Rotate', JSON.stringify(listed));

await top().locator('footer button:has-text("Save")').click();
await win.waitForTimeout(1200);
const savedText = await win.evaluate(() => [...document.querySelectorAll('.modal')].map((m) => m.textContent.slice(0, 40)));
check('Save closes the builder', !savedText.some((t) => t.startsWith('Run a macro')), JSON.stringify(savedText));
check('and says the macro is saved', savedText.some((t) => t.includes('Macro saved')), JSON.stringify(savedText));

const written = await win.evaluate(() => window.inkleaf.listMacros());
check('the macro is on disk with its name', written.some((m) => m.name === 'Compress and number'), JSON.stringify(written));
const one = written.find((m) => m.name === 'Compress and number');
const text = one ? await win.evaluate((file) => window.inkleaf.readMacro(file), one.file) : null;
check('and it carries the step', !!text && JSON.parse(text).steps?.[0]?.kind === 'rotate', String(text).slice(0, 120));

// --- Run -------------------------------------------------------------------
// dismiss the "Macro saved" window: Escape is what its own dismiss value answers to
await win.keyboard.press('Escape');
await win.waitForTimeout(600);
await openBuilder();
await top().locator('input[type="text"]').fill('Compress and number');
await top().locator('button', { hasText: 'Choose a folder' }).click();
await win.waitForTimeout(800);
await addStep('Rotate…', async (m) => { await m.locator('button', { hasText: 'Use it' }).click(); });

await top().locator('footer .btn-primary').click();
let rows = 0;
let panel = '';
for (let i = 0; i < 80; i++) {
  await win.waitForTimeout(250);
  panel = await win.evaluate(() => [...document.querySelectorAll('.modal')].map((m) => m.textContent.slice(0, 40)).join(' | '));
  rows = await win.evaluate(() => document.querySelectorAll('.macro-row').length);
  if (rows > 0 || /Finished/.test(panel)) break;
}
check('Run starts the run: the panel appears', /of \d+|Finished|Compress and number/.test(panel), panel);
check('and files are worked through', rows > 0 || /Finished/.test(panel), `rows ${rows}, ${panel}`);

let finished = false;
for (let i = 0; i < 80 && !finished; i++) {
  await win.waitForTimeout(250);
  finished = await win.evaluate(() => [...document.querySelectorAll('.modal')].some((m) => m.textContent.startsWith('Finished')));
}
check('and it ends with the report', finished);
const outDir = path.join(path.dirname(made.folder), 'Invoices (Compress and number)');
check('the outputs are beside the source', fs.existsSync(outDir) && fs.readdirSync(outDir).some((f) => f.endsWith('.pdf')), outDir);
check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
console.log(`\nprofile ${profile}`);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
