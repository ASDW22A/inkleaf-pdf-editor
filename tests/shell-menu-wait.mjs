// SPDX-License-Identifier: GPL-3.0-or-later
// A right-click job waits for the app's own dialog to close, instead of the
// Save dialog opening on top of it. This is the part that would rot without a
// test: stop waiting, and nothing looks wrong until someone combines files
// with a dialog open and gets two dialogs stacked on each other.
//
//   npm run test:shellmenu-wait
//
// What is checked:
//   a dialog is open in the window
//   a second copy of Inkleaf, started with --combine, hands the files over
//   nothing is written while that dialog is open
//   a toast names the dialog that is in the way
//   closing it lets the job finish, and the PDF appears

import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = createRequire(import.meta.url)('electron');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = (name) => path.join(root, 'tests/fixtures', name);
const pageCount = async (file) => (await PDFDocument.load(fs.readFileSync(file))).getPageCount();

const saves = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-wait-'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-wait-profile-'));
const env = { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_SAVE_COPY_TO: saves };

const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.run, null, { timeout: 30000 });

// a dialog of the app's own, open and waiting for an answer
await win.evaluate(() => { void window.__inkleaf.run('about').catch(() => {}); });
await win.waitForSelector('.modal', { timeout: 8000 });
const title = (await win.locator('.modal .modal-title').first().innerText()).trim();
check('a dialog is open in the window', title.length > 0, title);

// a second copy, exactly as File Explorer starts one per selected file
const second = spawn(electronPath, ['--no-sandbox', root, '--combine', fixture('photo.pdf'), fixture('scan.pdf')], { env, stdio: 'ignore' });
const exited = await new Promise((resolve) => {
  const timer = setTimeout(() => resolve(false), 30000);
  second.on('exit', () => { clearTimeout(timer); resolve(true); });
});
check('the second copy handed its files over and left', exited);

// long enough for the batch to be gathered and the job to reach the window
await sleep(5000);
check('nothing is written while the dialog is open', fs.readdirSync(saves).length === 0, fs.readdirSync(saves).join(', '));

// and it says why nothing has happened, naming the dialog rather than "something"
let toast = '';
const told = Date.now() + 20000;
while (Date.now() < told && !toast) {
  const toasts = await win.locator('.toast').allInnerTexts().catch(() => []);
  toast = toasts.find((t) => t.includes(title)) ?? '';
  if (!toast) await sleep(500);
}
check('a toast names the dialog that is in the way', !!toast, toast || 'no toast named the dialog');

// closing it lets the job finish: the combine list comes up next, and the file
// is written when that is answered
await win.keyboard.press('Escape');
await win.waitForSelector('.modal', { state: 'detached', timeout: 8000 }).catch(() => {});
const listed = await win.waitForSelector('.modal', { timeout: 20000 }).then(() => true, () => false);
check('the combine list comes up once the dialog is out of the way', listed);
if (listed) await win.click('.modal button:has-text("Combine")');
const file = path.join(saves, 'photo+1.pdf');
const end = Date.now() + 60000;
while (Date.now() < end && !(fs.existsSync(file) && fs.statSync(file).size > 0)) await sleep(250);
check('closing the dialog lets the PDF be made', fs.existsSync(file), fs.readdirSync(saves).join(', '));
if (fs.existsSync(file)) {
  const wanted = (await pageCount(fixture('photo.pdf'))) + (await pageCount(fixture('scan.pdf')));
  check('and it holds every page', (await pageCount(file)) === wanted, `${await pageCount(file)} pages, wanted ${wanted}`);
}
check('nothing went wrong in the page', errors.length === 0, errors.join(' | '));

await closeApp(app);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll waiting checks passed.');
process.exit(failures ? 1 : 0);
