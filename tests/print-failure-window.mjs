// SPDX-License-Identifier: GPL-3.0-or-later
// A print that fails says so in the window that asked, and the window opens the
// way it was last left.
//
// Two faults, one shape: the window forgot things it should keep and kept
// nothing when a job failed. A job that did not print closed the window and
// dropped an error box somewhere else, so the paper, the copies and the printer
// a person had chosen were gone and had to be chosen again; and the printer and
// the preview zoom were not remembered between sessions at all, so the choice
// was made again for every job.
//
// What is measured here:
//  - a job that fails leaves the window open, with the printer's reason in it,
//    and every setting still where it was;
//  - pressing Print again after the failure is possible (the window is live);
//  - the printer chosen and the zoom set are still there after the app is
//    closed and opened again;
//  - the Arabic window says the failure in Arabic.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-failure-window.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder), or in a
// temporary one where that folder cannot be made, which is what CI is.
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-failure-window-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-failure-window-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 4; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

/** Launches on a profile, so a second launch can be the same app again. */
async function launch(file, profile, { language = 'en', failWith } = {}) {
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: {
      ...process.env,
      INKLEAF_USER_DATA: profile,
      INKLEAF_FAKE_PRINTER: path.join(profile, 'printed.jsonl'),
      ...(failWith ? { INKLEAF_FAKE_PRINTER_FAIL: failWith } : {}),
    },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(500);
  return { app, win, errors };
}

async function openPrint(win) {
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.waitForFunction(() => {
    const s = document.querySelector('.print-printer');
    return s && s.options.length > 0 && !s.disabled;
  }, null, { timeout: 20000 });
  await win.waitForTimeout(400);
}

const state = (win) => win.evaluate(() => ({
  open: !!document.querySelector('.print-dialog'),
  error: document.querySelector('.print-dialog .print-error')?.textContent.trim() ?? '',
  printer: document.querySelector('.print-printer')?.value ?? '',
  copies: document.querySelector('.print-copies')?.value ?? '',
  zoom: document.querySelector('.print-zoom')?.value ?? '',
  paper: document.querySelector('.print-paper')?.value ?? '',
  printDisabled: document.querySelector('.modal-actions .btn-primary')?.disabled ?? null,
}));

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

const file = await fixture(path.join(out, 'four.pdf'));
const profile = path.join(out, 'profile');
fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'dark' }));

await section('A job that fails keeps the window open and says why', async () => {
  // the printer refuses the job, which is what an offline or jammed printer does
  const { app, win, errors } = await launch(file, profile, { failWith: 'The printer is offline.' });
  try {
    await openPrint(win);
    await win.fill('.print-copies', '3');
    await win.waitForTimeout(200);
    await win.click('.modal-actions .btn-primary');
    await win.waitForTimeout(4000);
    const after = await state(win);
    note('the window is', after.open ? 'still open' : 'gone');
    note('it says', after.error);
    check('the window is still open', after.open === true, JSON.stringify(after));
    check('it says the job did not print', after.error.length > 0, after.error);
    check('with the reason in it', /offline/i.test(after.error), after.error);
    check('the copies are still 3', after.copies === '3', after.copies);
    check('the printer is still chosen', after.printer.length > 0, after.printer);
    check('Print can be pressed again', after.printDisabled === false, String(after.printDisabled));
    check('no page errors', errors.length === 0, errors.join(', '));
    await win.screenshot({ path: path.join(shots, 'print-failure-window.png') });
  } finally {
    await closeApp(app);
  }
});

await section('The printer and the zoom are there after a restart', async () => {
  const first = await launch(file, profile);
  try {
    await openPrint(first.win);
    await first.win.selectOption('.print-printer', 'Inkleaf Fake Printer 2');
    await first.win.selectOption('.print-zoom', '150');
    await first.win.waitForTimeout(600);
    const set = await state(first.win);
    note('chosen', `${set.printer} at ${set.zoom}%`);
    check('the other printer is chosen', set.printer === 'Inkleaf Fake Printer 2', set.printer);
    check('the zoom is 150', set.zoom === '150', set.zoom);
    // close the window, then the app: a new session begins
    await first.win.keyboard.press('Escape');
    await first.win.waitForTimeout(400);
  } finally {
    await closeApp(first.app);
  }

  const second = await launch(file, profile);
  try {
    await openPrint(second.win);
    const kept = await state(second.win);
    note('after the restart', `${kept.printer} at ${kept.zoom}%`);
    check('the printer is the one last printed to', kept.printer === 'Inkleaf Fake Printer 2', kept.printer);
    check('the zoom is where it was left', kept.zoom === '150', kept.zoom);
  } finally {
    await closeApp(second.app);
  }
});

await section('The Arabic window says the failure in Arabic', async () => {
  const arabic = path.join(out, 'profile-ar');
  fs.mkdirSync(arabic);
  fs.writeFileSync(path.join(arabic, 'settings.json'), JSON.stringify({ language: 'ar', theme: 'dark' }));
  const { app, win, errors } = await launch(file, arabic, { failWith: 'The printer is offline.' });
  try {
    await openPrint(win);
    await win.click('.modal-actions .btn-primary');
    await win.waitForTimeout(4000);
    const after = await state(win);
    note('it says', after.error);
    check('the window is still open', after.open === true, JSON.stringify(after));
    check('the failure is said in Arabic', /[\u0600-\u06FF]/.test(after.error), after.error);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
