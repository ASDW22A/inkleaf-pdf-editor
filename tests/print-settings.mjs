// SPDX-License-Identifier: GPL-3.0-or-later
// A printer keeps its own settings. The print window opens on the values last
// used with that printer - copies, the duplex edge, the paper - writes every
// change back, and has them again after the app is closed and opened. Two
// printers keep two sets: choosing the other one brings its own values back.
//
// The job itself goes to a fake printer that records what reached it, so the
// values can be read back without paper.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-settings.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-settings-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-settings-'));
const record = path.join(out, 'printed.jsonl');
const profile = path.join(out, 'profile');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

async function fixture(file, pages = 4) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

/** The app with the fake printer, on one profile, so a restart can be tested. */
async function launch(file) {
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'light' }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_FAKE_PRINTER: record },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(600);
  return { app, win, errors };
}

/** Opens the print window and waits for its printer list to settle. */
async function openPrint(win) {
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.waitForFunction(() => {
    const select = document.querySelector('.print-printer');
    return select && select.options.length > 0 && !select.disabled;
  }, null, { timeout: 20000 });
  await win.waitForTimeout(300);
}

const shown = (win) => win.evaluate(() => ({
  printer: document.querySelector('.print-printer')?.value,
  printers: [...document.querySelectorAll('.print-printer option')].map((o) => o.value),
  copies: document.querySelector('.print-copies')?.value,
  duplex: document.querySelector('.print-duplex')?.value,
  paper: document.querySelector('.print-paper')?.value,
  orientation: document.querySelector('.print-orientation')?.value,
}));

const file = await fixture(path.join(out, 'four-pages.pdf'));

// --- the printer's own settings, written back and kept ------------------------
{
  console.log('A printer keeps the settings it was last used with');
  const { app, win, errors } = await launch(file);
  await openPrint(win);
  const first = await shown(win);
  check('the fake printers are listed', first.printers.length === 2, first.printers.join(', '));
  check('and the first one is chosen', first.printer === 'Inkleaf Fake Printer', first.printer);
  check('it starts on one copy', first.copies === '1', first.copies);

  await win.fill('.print-copies', '3');
  await win.selectOption('.print-duplex', 'short');
  await win.selectOption('.print-orientation', 'landscape');
  await win.waitForTimeout(400);
  await win.screenshot({ path: path.join(shots, 'print-settings-set.png') });

  await win.click('.modal button:has-text("Print…")');
  let job = null;
  for (let waited = 0; waited < 60000 && !job; waited += 250) {
    if (fs.existsSync(record)) {
      const lines = fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean);
      if (lines.length) job = JSON.parse(lines[lines.length - 1]);
    }
    if (!job) await win.waitForTimeout(250);
  }
  check('the job reached the printer', !!job, record);
  check('with three copies', job?.copies === 3, String(job?.copies));
  check('flipping on the short edge', job?.duplexMode === 'shortEdge', String(job?.duplexMode));
  check('as a landscape sheet', job?.landscape === true, String(job?.landscape));
  check('without the system dialog', job?.silent === true, String(job?.silent));
  check('and four pages of it', job?.sheets === 4, String(job?.sheets));
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

// --- the same printer, after a restart ----------------------------------------
{
  console.log('The same printer, after the app is closed and opened again');
  const { app, win, errors } = await launch(file);
  await openPrint(win);
  const again = await shown(win);
  check('the printer is still the one that was chosen', again.printer === 'Inkleaf Fake Printer', again.printer);
  check('with its three copies', again.copies === '3', again.copies);
  check('and its short-edge flip', again.duplex === 'short', again.duplex);
  check('and its landscape orientation', again.orientation === 'landscape', again.orientation);
  await win.screenshot({ path: path.join(shots, 'print-settings-after-restart.png') });

  // the other printer has its own settings, not this one's
  await win.selectOption('.print-printer', 'Inkleaf Fake Printer 2');
  await win.waitForTimeout(600);
  const other = await shown(win);
  check('the second printer starts on its own values', other.copies === '1' && other.duplex === 'auto', JSON.stringify(other));
  await win.screenshot({ path: path.join(shots, 'print-settings-other-printer.png') });
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

// --- Subset and Reverse act on the pages that reach the printer --------------
{
  console.log('Subset and Reverse change the pages that reach the printer');
  const { app, win, errors } = await launch(file);
  await openPrint(win);
  await win.selectOption('.print-subset', 'odd');
  await win.check('.print-reverse');
  await win.waitForTimeout(400);
  await win.screenshot({ path: path.join(shots, 'print-subset-reverse.png') });
  const before = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  await win.click('.modal button:has-text("Print…")');
  let job = null;
  for (let waited = 0; waited < 60000 && !job; waited += 250) {
    const lines = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean) : [];
    if (lines.length > before) job = JSON.parse(lines[lines.length - 1]);
    if (!job) await win.waitForTimeout(250);
  }
  check('only the odd pages are sent', job?.sheets === 2, `${job?.sheets} sheets`);
  check('in the reverse of their order', (job?.pages ?? []).join('|') === '3|1', (job?.pages ?? []).join('|'));
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
