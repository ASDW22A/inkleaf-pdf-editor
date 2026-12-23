// SPDX-License-Identifier: GPL-3.0-or-later
// The two right-click actions, in the app: what File Explorer hands over is
// turned into one PDF, saved where the dialog says, and nothing else happens.
//
//   npm run test:shellmenu-app
//
// The Save dialog cannot be answered from here, so the build writes into a
// folder it is given instead (INKLEAF_SAVE_COPY_TO, the same hook Compress
// uses). What is checked:
//
//   a Combine of two PDFs and a picture makes one PDF, named after the first
//   file in name order, with every page of every file in it
//   a .zip in the selection does not lose the rest of the job, and is named
//   a Convert of a Word file makes that file's own name as a PDF

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = (name) => path.join(root, 'tests/fixtures', name);
const pageCount = async (file) => (await PDFDocument.load(fs.readFileSync(file))).getPageCount();

const saves = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-shell-'));
const zip = path.join(saves, 'notes.zip');
fs.writeFileSync(zip, 'this is not a pdf');

async function launch(args) {
  const app = await electron.launch({
    args: ['--no-sandbox', root, ...args],
    cwd: root,
    env: {
      ...process.env,
      INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-shell-profile-')),
      INKLEAF_SAVE_COPY_TO: saves,
    },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  return { app, win, errors };
}

/** Waits for the file the job was supposed to write. */
async function saved(name, ms = 60000) {
  const file = path.join(saves, name);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
    await sleep(250);
  }
  throw new Error(`no ${name} in ${saves}: ${fs.readdirSync(saves).join(', ')}`);
}

// --- Combine: two PDFs and a picture, plus a file it cannot use -------------------------------
{
  const { app, win, errors } = await launch(['--combine', fixture('photo.pdf'), fixture('scan.pdf'), fixture('ocr-arabic-line.png'), zip]);
  // the list is where the job is defined now: the files in merge order, with a
  // Combine button that starts it
  await win.waitForSelector('.modal', { timeout: 30000 });
  const listed = await win.locator('.modal').innerText();
  check('the combine list opens with the files in it', /photo\.pdf/.test(listed) && /scan\.pdf/.test(listed), listed.slice(0, 200));
  await win.click('.modal button:has-text("Combine")');
  // in name order the picture comes first, so the PDF is named after it
  const expected = 'ocr-arabic-line+2.pdf';
  let file = null;
  try {
    file = await saved(expected);
  } catch (err) {
    check('a Combine writes one PDF', false, String(err));
  }
  if (file) {
    const wanted = (await pageCount(fixture('photo.pdf'))) + (await pageCount(fixture('scan.pdf'))) + 1;
    check('the PDF is named after the first file in name order', true, file);
    check('and holds every page of every file', (await pageCount(file)) === wanted, `${await pageCount(file)} pages, wanted ${wanted}`);
    // the file it could not use is named, not dropped in silence
    const toasts = await win.locator('.toast').allInnerTexts().catch(() => []);
    check('the file it could not turn into a PDF is named', toasts.some((t) => t.includes('notes.zip')), toasts.join(' | '));
    check('and no tab was opened for it', await win.locator('.tab').count() === 0);
  }
  check('nothing went wrong in the page', errors.length === 0, errors.join(' | '));
  await closeApp(app);
}

// --- Convert: one Word file becomes its own name as a PDF --------------------------------------
{
  const { app, win, errors } = await launch(['--convert', fixture('letter.docx')]);
  try {
    const file = await saved('letter.pdf');
    check('a Convert writes a PDF of that file', true, file);
    check('with the pages in it', (await pageCount(file)) > 0);
  } catch (err) {
    check('a Convert writes a PDF of that file', false, String(err));
  }
  check('and opens no tab', await win.locator('.tab').count() === 0);
  check('nothing went wrong in the page', errors.length === 0, errors.join(' | '));
  await closeApp(app);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll right-click checks passed.');
process.exit(failures ? 1 : 0);
