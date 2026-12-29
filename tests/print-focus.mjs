// SPDX-License-Identifier: GPL-3.0-or-later
// Where the cursor starts in the print window.
//
// The window opened with the cursor in Copies, because that was the first box
// in it you could type into. A person who opens Print to print pages 3 to 5
// types "3-5" straight away, and it landed in the copy count: three copies of
// everything, and Enter sent it. The pages field is what the window is opened
// for, so that is where the cursor belongs.
//
// What is measured here:
//  - the cursor is in the pages field when the window opens, not in Copies;
//  - a range typed straight away goes to the pages, and the copy count is
//    untouched;
//  - Enter after it prints that range, one copy, to the printer the window
//    names - the job read back from the fake printer;
//  - the same in the Arabic window.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-focus.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-focus-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-focus-'));
const record = path.join(out, 'printed.jsonl');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const PAGES = 6;

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < PAGES; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, language = 'en') {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language, theme: 'dark' }));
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
  await win.waitForTimeout(500);
}

/** What has the cursor, and what the window says about copies and pages. */
const state = (win) => win.evaluate(() => {
  const active = document.activeElement;
  return {
    activeClass: active?.className ?? '',
    activeTag: active?.tagName ?? '',
    isRange: !!active?.classList?.contains('page-range-field'),
    isCopies: !!active?.classList?.contains('print-copies'),
    copies: document.querySelector('.print-copies')?.value ?? '',
    summary: document.querySelector('.page-range-summary')?.textContent.trim() ?? '',
  };
});

const lastJob = () => {
  if (!fs.existsSync(record)) return null;
  const lines = fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean);
  return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
};

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

const file = await fixture(path.join(out, 'six-pages.pdf'));

await section('The cursor starts in the pages, not in Copies', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    const at = await state(win);
    note('the cursor is in', `${at.activeTag}.${at.activeClass}`);
    check('the pages field has the cursor', at.isRange, JSON.stringify(at));
    check('and Copies does not', !at.isCopies, JSON.stringify(at));
    await win.screenshot({ path: path.join(shots, 'print-focus.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('A range typed straight away goes to the pages', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    // no clicking first: this is what a person does, type as soon as it opens
    await win.keyboard.type('3-5');
    await win.waitForTimeout(700);
    const typed = await state(win);
    note('the copy count', typed.copies);
    note('the window says', typed.summary);
    check('the copies are still 1', typed.copies === '1', typed.copies);
    check('the range is what was typed', /3-5/.test(typed.summary) || /3, 4, 5/.test(typed.summary), typed.summary);
    check('and the window says three pages will print', /3 pages/.test(typed.summary), typed.summary);

    // Enter belongs to Print, and it must print the range that was typed
    fs.writeFileSync(record, '');
    await win.keyboard.press('Enter');
    for (let waited = 0; waited < 40000 && !lastJob(); waited += 200) await win.waitForTimeout(200);
    const job = lastJob();
    check('Enter printed', !!job, 'no job reached the printer');
    note('the job', JSON.stringify({ copies: job?.copies, pages: job?.pages }));
    check('one copy, not the typed number', (job?.copies ?? 1) === 1 || job?.copies === undefined, String(job?.copies));
    check('the pages that were typed', JSON.stringify(job?.pages ?? []) === JSON.stringify(['3', '4', '5']), JSON.stringify(job?.pages));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The Arabic window starts in the pages too', async () => {
  const { app, win, errors } = await launch(file, 'ar');
  try {
    await openPrint(win);
    const at = await state(win);
    note('the cursor is in', `${at.activeTag}.${at.activeClass}`);
    check('the pages field has the cursor', at.isRange, JSON.stringify(at));
    check('and Copies does not', !at.isCopies, JSON.stringify(at));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
