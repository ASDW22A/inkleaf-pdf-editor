// SPDX-License-Identifier: GPL-3.0-or-later
// The shared page-range control in a real window: the Print preview, in English
// and in Arabic, with the pages it chooses and the states where it explains
// itself. Not only pictures: each state is read back off the screen.
//
//   node scripts/build.mjs && xvfb-run -a node tests/page-range-shots.mjs
//
// Pictures land in /downloads.

import { _electron as electron } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

// a document with enough pages for odd, even, ranges and a range past the end
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-range-'));
const file = path.join(work, 'twelve.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 12; i++) {
    const page = pdf.addPage([420, 595]);
    page.drawText(`Page ${i}`, { x: 60, y: 520, size: 26, font });
    page.drawText('The hotel keeps a small library in the corner of the lobby.', { x: 60, y: 480, size: 11, font });
  }
  fs.writeFileSync(file, await pdf.save());
}

async function launch(language) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `inkleaf-range-${language}-`));
  if (language !== 'en') fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 25000 });
  return { app, win };
}

/** The control's state, read off the screen. */
const read = (win) => win.evaluate(() => {
  const box = document.querySelector('.print-dialog .page-range');
  const field = box?.querySelector('.page-range-field');
  const labels = [...box.querySelectorAll('.page-range-label')].map((s) => s.textContent);
  const summary = box.querySelector('.page-range-summary');
  return {
    exists: !!box,
    legend: box?.querySelector('.page-range-legend')?.textContent ?? '',
    labels,
    checked: box?.querySelector('input[type="radio"]:checked')?.value ?? '',
    fieldDisabled: field?.disabled ?? null,
    fieldDirection: field ? getComputedStyle(field).direction : '',
    fieldValue: field?.value ?? '',
    summary: summary?.textContent ?? '',
    list: box?.querySelector('.page-range-list')?.textContent ?? '',
    listDirection: box?.querySelector('.page-range-list') ? getComputedStyle(box.querySelector('.page-range-list')).direction : '',
    error: box?.querySelector('.page-range-error')?.textContent ?? '',
    skipped: document.querySelectorAll('.print-sheet.skipped').length,
    shown: document.querySelectorAll('.print-sheet').length,
    dir: document.documentElement.dir,
  };
});

// --- English, in the Print preview ------------------------------------------------

{
  const { app, win } = await launch('en');
  await win.evaluate(() => { void window.__inkleaf.run('print'); });
  await win.waitForSelector('.print-dialog .print-sheet img', { timeout: 30000 });
  let s = await read(win);
  check('the print window carries the shared control', s.exists);
  check('its group is titled Pages', s.legend === 'Pages', s.legend);
  check('all pages is the first choice, with the count', s.checked === 'all' && s.labels.includes('All pages (12)'), JSON.stringify(s.labels));
  check('the range field waits until the range is chosen', s.fieldDisabled === true);
  check('the count is a sentence', s.summary === '12 pages will print.', s.summary);

  await win.click('.page-range input[value="range"]');
  await win.fill('.print-range', '2-5');
  await win.waitForTimeout(250);
  s = await read(win);
  check('a typed range resolves to its pages', s.summary.startsWith('4 pages will print.'), s.summary);
  check('the pages it means are listed', s.list === '2-5', s.list);
  check('the pages left out are dimmed in the preview', s.skipped === 8, `${s.skipped} of ${s.shown}`);
  await win.screenshot({ path: '/downloads/page-range-print-en.png' });

  await win.selectOption('.page-range-subset', 'odd');
  await win.waitForTimeout(200);
  s = await read(win);
  check('odd only keeps the odd pages of the range', s.summary.startsWith('2 pages will print.') && s.list === '3, 5', `${s.summary} / ${s.list}`);

  await win.selectOption('.page-range-subset', 'all');
  await win.check('.page-range-reverse');
  await win.waitForTimeout(200);
  s = await read(win);
  check('reverse turns the order round, and says so', s.list === '5-2', s.list);

  await win.fill('.print-range', '1-99');
  await win.waitForTimeout(250);
  s = await read(win);
  check('a range past the last page is refused, with the document’s size', s.error === 'This document has 12 pages.', s.error);
  check('and it chooses nothing', s.summary.startsWith('0 pages will print.'), s.summary);
  await win.screenshot({ path: '/downloads/page-range-past-end-en.png' });
  await win.click('.modal button:has-text("Print…")');
  await win.waitForTimeout(400);
  check('a refused range keeps the window open', await win.locator('.print-dialog').count() === 1);

  await win.fill('.print-range', '3');
  await win.selectOption('.page-range-subset', 'even');
  await win.waitForTimeout(250);
  s = await read(win);
  check('a range that comes to nothing says why', s.error === 'There are no even pages in that choice.', s.error);

  await win.uncheck('.page-range-reverse');
  await win.fill('.print-range', '٢-٤');
  await win.selectOption('.page-range-subset', 'all');
  await win.waitForTimeout(250);
  s = await read(win);
  check('Arabic-Indic digits typed in English are the same range', s.summary.startsWith('3 pages will print.') && s.list === '2-4', `${s.summary} / ${s.list}`);
  await win.locator('.print-range').blur();
  await win.waitForTimeout(200);
  s = await read(win);
  check('and leaving the field writes them in Latin digits', s.fieldValue === '2-4', s.fieldValue);

  await win.click('.modal-actions button:has-text("Cancel")');
  await win.waitForTimeout(300);
  await closeApp(app);
}

// --- Arabic, in the same window ---------------------------------------------------

{
  const { app, win } = await launch('ar');
  await win.evaluate(() => { void window.__inkleaf.run('print'); });
  await win.waitForSelector('.print-dialog .print-sheet img', { timeout: 30000 });
  await win.click('.page-range input[value="range"]');
  await win.fill('.print-range', '١-٣');
  await win.waitForTimeout(300);
  let s = await read(win);
  check('the window is right to left', s.dir === 'rtl', s.dir);
  check('the labels are Arabic', s.labels.includes('الصفحة الحالية (1)') && s.labels.some((l) => l.startsWith('كل الصفحات')), JSON.stringify(s.labels));
  check('the range field stays a left-to-right run', s.fieldDirection === 'ltr', s.fieldDirection);
  check('what was typed is what is shown', s.fieldValue === '١-٣', s.fieldValue);
  check('the Arabic range resolves to the same pages', s.skipped === 9, `${s.skipped} of ${s.shown}`);
  check('the count is an Arabic sentence', /[؀-ۿ]/.test(s.summary) && !/[A-Za-z]/.test(s.summary), s.summary);
  check('the page list is its own left-to-right run', s.listDirection === 'ltr' && s.list === '1-3', `${s.listDirection} ${s.list}`);
  check('while he types, the field keeps his own digits', s.fieldValue === '١-٣', s.fieldValue);
  await win.screenshot({ path: '/downloads/page-range-typed-ar.png' });
  // leaving the field writes it in the app's digits, so field and count agree on sight
  await win.locator('.print-range').blur();
  await win.waitForTimeout(250);
  const tidied = await read(win);
  check('on blur the field takes the app’s digits', tidied.fieldValue === '1-3', tidied.fieldValue);
  check('and the pages it means are unchanged', tidied.skipped === 9 && tidied.list === '1-3', `${tidied.skipped} ${tidied.list}`);
  check('and the sentence still says three', /[؀-ۿ]/.test(tidied.summary) && tidied.summary.includes('3'), tidied.summary);
  s = tidied;
  // the labels sit on the right: the radio is the rightmost thing in its row
  const sides = await win.evaluate(() => {
    const row = document.querySelector('.print-dialog .page-range-choice');
    const radio = row.querySelector('input').getBoundingClientRect();
    const label = row.querySelector('.page-range-label').getBoundingClientRect();
    const box = document.querySelector('.print-dialog .page-range').getBoundingClientRect();
    return { radio: radio.left, label: label.left, right: box.right };
  });
  check('the radio and its label sit on the right of the row', sides.radio > sides.label && sides.label > sides.right - 260, JSON.stringify(sides));
  await win.screenshot({ path: '/downloads/page-range-print-ar.png' });

  // a range past the end, in Arabic
  await win.fill('.print-range', '١-٤٠');
  await win.waitForTimeout(250);
  const bad = await read(win);
  check('the Arabic error is a sentence, not a code', bad.error === 'يحتوي هذا المستند على 12 صفحة.', bad.error);
  await win.screenshot({ path: '/downloads/page-range-past-end-ar.png' });
  await win.click('.modal-actions button:has-text("إلغاء"), .modal-actions button:has-text("Cancel")');
  await win.waitForTimeout(300);

  // the state a window with no document open shows (header & footer, Bates)
  await win.evaluate(() => {
    const control = window.__inkleaf.pageRange({ pageCount: 0, current: null, idPrefix: 'no-doc' });
    const shell = document.createElement('div');
    shell.className = 'modal-backdrop show';
    shell.innerHTML = '<div class="modal" style="width:min(420px,100%)"><h2 class="modal-title"></h2><div class="modal-body"></div></div>';
    shell.querySelector('.modal-title').textContent = 'ترويسة وتذييل';
    shell.querySelector('.modal-body').append(control.el);
    document.body.append(shell);
    globalThis.__noDoc = control;
  });
  await win.waitForTimeout(400);
  const none = await win.evaluate(() => {
    const box = document.querySelector('.modal-backdrop .page-range');
    return {
      radios: [...box.querySelectorAll('input[type="radio"]')].map((r) => r.disabled),
      field: box.querySelector('.page-range-field').disabled,
      subset: box.querySelector('.page-range-subset').disabled,
      error: box.querySelector('.page-range-error').textContent,
      summary: box.querySelector('.page-range-summary').textContent,
    };
  });
  check('with nothing open every choice is disabled', none.radios.every(Boolean) && none.field && none.subset, JSON.stringify(none));
  check('and the control says why', none.error === 'افتح مستندًا لاختيار الصفحات.', none.error);
  await win.screenshot({ path: '/downloads/page-range-no-document-ar.png' });
  await closeApp(app);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall page-range window checks passed');
process.exit(failures ? 1 : 0);
