// SPDX-License-Identifier: GPL-3.0-or-later
// The three page windows Foxit keeps in Organize: Rearrange (the pages in a
// new order), Replace (a page swapped for a page out of another file) and
// Interleaving (two documents woven together). Each is pressed in the app and
// the saved file is read back with poppler, page by page, rather than the
// window being asked whether it thinks it worked.
//
//   node scripts/build.mjs && xvfb-run -a node tests/page-arrange.mjs
//
// One window at a time, with its name: `node tests/page-arrange.mjs replace`.
// Each window opens the app of its own, which is slow; with no name they all
// run, which is what CI does.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arrange-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** A PDF whose pages say what they are, so the order can be read back. */
async function fixture(file, labels) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of labels) {
    const page = pdf.addPage([595, 842]);
    page.drawText(text, { x: 60, y: 780, size: 24, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'light' }));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.thumb'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(400);
  return { app, win, errors };
}

/** Saves the open document the way a save would, and says what each page says. */
async function savedPages(win, name) {
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const file = path.join(out, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
    .split('\f').map((page) => page.trim().split('\n')[0].trim()).filter(Boolean).join('|');
}

/**
 * Drops a file on a window the way a person does. The bytes go through the
 * window's own drop handler, which reads them into the document through the
 * same path its Choose a PDF… button takes.
 */
async function dropFile(win, zone, bytes, name, type = 'application/pdf') {
  await win.evaluate(async ({ zone, bytes, name, type }) => {
    const file = new File([new Uint8Array(bytes)], name, { type });
    const data = new DataTransfer();
    data.items.add(file);
    const target = document.querySelector(zone);
    for (const kind of ['dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }));
    }
    await new Promise((r) => setTimeout(r, 80));
  }, { zone, bytes, name, type });
  await win.waitForFunction((wanted) => document.querySelector('.modal .file-name')?.textContent === wanted, name, { timeout: 20000 });
}

/**
 * Closes the window. The document is dirty by then and a dirty window asks
 * before it closes; nobody is here to answer that, so the document is marked
 * as saved first - the close question has a test of its own.
 */
async function close(app, win) {
  await win.evaluate(() => {
    const open = window.__inkleaf.getDoc();
    if (open) open.markSaved(open.name, open.path);
  }).catch(() => {});
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
}

const pressPrimary = async (win) => {
  await win.click('.modal .modal-actions .btn-primary');
  await win.waitForTimeout(600);
};

const other = await fixture(path.join(out, 'other.pdf'), ['Other 1', 'Other 2']);
const otherBytes = Array.from(fs.readFileSync(other));

const only = process.argv[2] ?? '';
const wants = (name) => !only || only === name;

// --- Rearrange ---------------------------------------------------------------
if (wants('rearrange')) {
  console.log('Pages > Arrange > Rearrange');
  const file = await fixture(path.join(out, 'four.pdf'), ['Page 1', 'Page 2', 'Page 3', 'Page 4']);
  const { app, win, errors } = await launch(file);
  // the button is a command now, not the dashed square it used to be; the
  // ribbon draws one tab at a time, so the Pages tab is the one to look at
  const wired = await win.evaluate(async () => {
    if (!document.querySelector('#ribbon')) await window.__inkleaf.run('toggle-ribbon');
    document.querySelector('#ribbon [data-tab="pages"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    const b = document.querySelector('#ribbon [data-command="rearrange-pages"]');
    return !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  });
  check('the ribbon button is a button that presses a command', wired);

  await win.evaluate(() => { void window.__inkleaf.run('rearrange-pages'); });
  await win.waitForSelector('.modal .arrange-tile', { timeout: 20000 });
  const tiles = await win.locator('.modal .arrange-tile').count();
  check('the window shows every page as a picture', tiles === 4, String(tiles));
  const numbers = await win.locator('.modal .arrange-number').allTextContents();
  check('numbered by the place each page is in', numbers.join(',') === '1,2,3,4', numbers.join(','));

  // the first page is picked with the keyboard and sent to the end
  await win.locator('.modal .arrange-tile').first().focus();
  await win.keyboard.press('End');
  await win.waitForTimeout(200);
  const after = await win.locator('.modal .arrange-number').allTextContents();
  check('moving a page renumbers the grid', after.join(',') === '1,2,3,4', after.join(','));
  const said = await win.locator('.modal .arrange-said').textContent();
  check('and says where the page went', /place 4 of 4/.test(said ?? ''), said ?? '');

  await pressPrimary(win);
  const rearranged = await savedPages(win, 'rearranged.pdf');
  check('the saved file has the pages in the new order', rearranged === 'Page 2|Page 3|Page 4|Page 1', rearranged);

  // one undo step, not four
  await win.evaluate(() => window.__inkleaf.run('undo'));
  await win.waitForTimeout(500);
  const undone = await savedPages(win, 'rearranged-undo.pdf');
  check('one undo puts the order back', undone === 'Page 1|Page 2|Page 3|Page 4', undone);
  check('no page errors', errors.length === 0, errors.join(', '));
  await close(app, win);
}

// --- Replace -----------------------------------------------------------------
if (wants('replace')) {
  console.log('Pages > Arrange > Replace');
  const file = await fixture(path.join(out, 'four-replace.pdf'), ['Page 1', 'Page 2', 'Page 3', 'Page 4']);
  const { app, win, errors } = await launch(file);
  const wired = await win.evaluate(async () => {
    if (!document.querySelector('#ribbon')) await window.__inkleaf.run('toggle-ribbon');
    document.querySelector('#ribbon [data-tab="pages"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    return !!document.querySelector('#ribbon [data-command="replace-page"]');
  });
  check('the ribbon button is a button that presses a command', wired);

  // the page picked in the panel is the one the window offers to replace
  await win.click('.thumb:nth-child(2)');
  await win.evaluate(() => { void window.__inkleaf.run('replace-page'); });
  await win.waitForSelector('.modal .file-pick', { timeout: 20000 });
  const pageField = await win.locator('.modal input[type="number"]').first().inputValue();
  check('it starts on the page that was picked', pageField === '2', pageField);
  const greyed = await win.locator('.modal .modal-actions .btn-primary').isDisabled();
  check('the Replace button is greyed out until there is a file', greyed);
  const fromDisabled = await win.locator('.modal input[type="number"]').nth(1).isDisabled();
  check('the page number in that file is greyed out with it', fromDisabled);

  await dropFile(win, '.modal .form-stack', otherBytes, 'other.pdf');
  const hint = await win.locator('.modal .field-hint').last().textContent();
  check('it says what the file holds and what happens to the old page', /2 pages/.test(hint ?? '') && /marks/.test(hint ?? ''), hint ?? '');
  const live = await win.locator('.modal .modal-actions .btn-primary').isDisabled();
  check('and the button is live once there is a file', !live);

  await win.locator('.modal input[type="number"]').nth(1).fill('2');
  await pressPrimary(win);
  const order = await savedPages(win, 'replaced.pdf');
  check('the saved file has that page in that place', order === 'Page 1|Other 2|Page 3|Page 4', order);
  check('no page errors', errors.length === 0, errors.join(', '));
  await close(app, win);
}

// --- Interleaving -------------------------------------------------------------
if (wants('interleave')) {
  console.log('Pages > Arrange > Interleaving');
  const file = await fixture(path.join(out, 'four-interleave.pdf'), ['Page 1', 'Page 2', 'Page 3', 'Page 4']);
  const { app, win, errors } = await launch(file);
  const wired = await win.evaluate(async () => {
    if (!document.querySelector('#ribbon')) await window.__inkleaf.run('toggle-ribbon');
    document.querySelector('#ribbon [data-tab="pages"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    return !!document.querySelector('#ribbon [data-command="interleave"]');
  });
  check('the ribbon button is a button that presses a command', wired);

  await win.evaluate(() => { void window.__inkleaf.run('interleave'); });
  await win.waitForSelector('.modal .file-pick', { timeout: 20000 });
  await dropFile(win, '.modal .form-stack', otherBytes, 'other.pdf');
  const hint = await win.locator('.modal .field-hint').last().textContent();
  check('it counts the pages the two will make', /6 pages/.test(hint ?? ''), hint ?? '');

  await pressPrimary(win);
  const woven = await savedPages(win, 'interleaved.pdf');
  check('the saved file alternates, this page then that one', woven === 'Page 1|Other 1|Page 2|Other 2|Page 3|Page 4', woven);
  check('no page errors', errors.length === 0, errors.join(', '));
  await close(app, win);
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
