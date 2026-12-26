// SPDX-License-Identifier: GPL-3.0-or-later
// Converting a PDF that has a page with no words on it, and one that draws
// itself (XFA).
//
// Excel's export sizes each sheet's columns from its rows. A page with no
// words on it - a scan, a photo, a cover that is one picture - has no rows,
// so ExcelJS had no columns to give back, and asking that sheet to size them
// threw "Cannot read properties of null (reading 'forEach')". The workbook
// was never written: one picture page anywhere in a file lost the whole
// export, with a bare TypeError in the dialog.
//
// An XFA form's words live in the form's own packet, not on the page, so
// pdf.js hands them over without a place on the page. Reading that place
// threw "undefined is not iterable" for every export of every XFA file, and
// once that is guarded the page still reads as blank - a blank Word file is
// worse than a sentence, so converting an XFA form now says what to do.
//
//   node scripts/build.mjs && xvfb-run -a node tests/export-pages-without-text.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

/** Opens the app on a fixture and gives back the window and the folder its copies land in. */
async function open(fixture) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-notext-out-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, path.join(root, 'tests/fixtures', fixture)],
    cwd: root,
    env: {
      ...process.env,
      INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-notext-')),
      INKLEAF_SAVE_COPY_TO: out,
    },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  return { app, win, out, errors };
}

/** Picks a format in the Convert window and presses Convert; gives back the file, or null. */
async function convert(win, out, label, extension) {
  void win.evaluate(() => window.__inkleaf.run('convert-from-pdf')).catch(() => {});
  await win.waitForSelector('.modal', { timeout: 15000 });
  await win.click(`.format-card:has-text("${label}")`);
  await win.click('.modal button:has-text("Convert")');
  for (let i = 0; i < 80; i++) {
    await win.waitForTimeout(250);
    const made = fs.readdirSync(out).find((f) => f.endsWith(`.${extension}`));
    if (made) return path.join(out, made);
    // a dialog that is still up after Convert is an error, not a save
    if (await win.$('.modal .modal-text')) return null;
  }
  return null;
}

console.log('a PDF whose page has no words on it, converted');
{
  // scan.pdf is one scanned page: a picture, and not one word of text on it
  const { app, win, out, errors } = await open('scan.pdf');
  const xlsx = await convert(win, out, 'Excel', 'xlsx');
  check('the Excel file is written', !!xlsx, out);
  if (xlsx) {
    const book = await JSZip.loadAsync(fs.readFileSync(xlsx));
    check('it is a workbook Excel can open', !!book.file('xl/workbook.xml') && !!book.file('xl/worksheets/sheet1.xml'), Object.keys(book.files).slice(0, 6).join(', '));
    const sheet = await book.file('xl/worksheets/sheet1.xml').async('string');
    check('the page still has its own sheet', sheet.includes('<worksheet'), sheet.slice(0, 120));
    const workbook = await book.file('xl/workbook.xml').async('string');
    check('named after the page', workbook.includes('name="Page 1"'), workbook.slice(0, 200));
  }
  check('no page errors', errors.length === 0, errors.join(', '));
  await closeApp(app);
}

console.log('an XFA form, converted');
{
  const { app, win, out, errors } = await open('xfa-flow.pdf');
  // nothing to choose: the command answers with a sentence, not a window
  void win.evaluate(() => window.__inkleaf.run('convert-from-pdf')).catch(() => {});
  await win.waitForTimeout(1500);
  check('no file is written', fs.readdirSync(out).length === 0, fs.readdirSync(out).join(', '));
  check('and no format window is opened', !(await win.$('.modal')), '');
  check('the person is told what to do instead', await win.evaluate(() => {
    const toast = document.querySelector('.toast');
    return !!toast && /XFA form/.test(toast.textContent ?? '') && /regular PDF/i.test(toast.textContent ?? '');
  }), await win.evaluate(() => document.querySelector('.toast')?.textContent ?? 'no toast'));
  check('no page errors', errors.length === 0, errors.join(', '));
  await closeApp(app);
}

console.log('an XFA form in a batch conversion');
{
  // a macro that turns a folder of PDFs into Word files, run over the form
  const { app, win, errors } = await open('xfa-flow.pdf');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-batch-'));
  fs.copyFileSync(path.join(root, 'tests/fixtures/xfa-flow.pdf'), path.join(folder, 'xfa-flow.pdf'));
  const run = await win.evaluate(async (folder) => {
    const macro = { id: 'm-xfa', name: 'To Word', steps: [{ kind: 'word', settings: {} }] };
    const result = await window.__inkleaf.macros.run(macro, folder);
    return { rows: result.report.rows.map((row) => ({ outcome: row.outcome, note: row.note })), folder: result.folder };
  }, folder);
  check('the row is a failure, not a silent success', run.rows.length === 1 && run.rows[0].outcome === 'failed', JSON.stringify(run.rows));
  check('and it says what to do instead', /XFA form/.test(run.rows[0]?.note ?? '') && /regular PDF/i.test(run.rows[0]?.note ?? ''), run.rows[0]?.note ?? '');
  const written = fs.existsSync(run.folder) ? fs.readdirSync(run.folder).filter((f) => /\.(docx|xlsx|pptx)$/i.test(f)) : [];
  check('no blank document is written', written.length === 0, written.join(', '));
  check('no page errors', errors.length === 0, errors.join(', '));
  await closeApp(app);
}

if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
