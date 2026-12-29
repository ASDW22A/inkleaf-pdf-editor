// SPDX-License-Identifier: GPL-3.0-or-later
// Every road that makes a file asks the same question, and the background
// save says when it could not write.
//
// Some text cannot be written as letters - a script whose font is not on this
// computer, or text the standard PDF fonts cannot encode. The writer stops
// rather than put words on a page that no other program can find. File › Save
// has always asked what to do about it; Share, Send to phone, Copy pages,
// PDF/A, Flatten, Sign, Extract and Combine wrote nothing and said nothing,
// and auto-save failed in silence.
//
// This test takes the Arabic face away, types Arabic, and walks the roads:
//
//   · copy pages  - the question appears, and "Save Anyway" copies the pages
//   · flatten     - the question appears, and "Save Anyway" flattens them
//   · split       - the question appears, and "Wait and Save Later" writes nothing
//   · extract     - the question appears, and "Wait and Save Later" writes nothing
//   · PDF/A       - the question appears, and "Wait and Save Later" writes nothing
//   · auto-save   - a write it cannot make is said in the window, and on the
//                   desktop when the window is not the one being looked at
//
//   node scripts/build.mjs && xvfb-run -a node tests/save-anyway.mjs
//   xvfb-run -a node tests/save-anyway.mjs --keep /tmp/save-anyway

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keepAt = process.argv.includes('--keep') ? process.argv[process.argv.indexOf('--keep') + 1] : null;
const work = keepAt ? (fs.mkdirSync(keepAt, { recursive: true }), keepAt) : fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-save-anyway-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const blank = await PDFDocument.create();
blank.addPage([595, 842]);
// two pages, so Split has something to split
blank.addPage([595, 842]);
const docFile = path.join(work, 'arabic.pdf');
fs.writeFileSync(docFile, await blank.save());
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-save-anyway-profile-'));

// The face this test is about: not in the app, the way a file that is missing
// or unreadable is not. Put back when the test is done.
const face = path.join(root, 'app', 'renderer', 'assets', 'fonts', 'noto', 'NotoSansArabic-Regular.ttf');
const hidden = `${face}.hidden`;
const restoreFace = () => { if (fs.existsSync(hidden)) fs.renameSync(hidden, face); };
// a run that stopped half way leaves the face aside: put it back before taking it again
restoreFace();
fs.renameSync(face, hidden);

const app = await electron.launch({ args: ['--no-sandbox', root, docFile], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(900);

const addArabic = (id, y, words) => win.evaluate(([id, y, words]) => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  doc.addAnnot(page.id, { id, type: 'text', x: 70, y, angle: 0, text: words, size: 18, font: 'sans', bold: false, italic: false, color: '#111111' });
  doc.commit();
}, [id, y, words]);

// Arabic on the page: with its face gone, every export of this document refuses
await addArabic('arabic-1', 740, 'فاتورة');
await win.waitForTimeout(700);

const toasts = () => win.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((el) => el.textContent ?? ''));
const clearToasts = () => win.evaluate(() => document.querySelectorAll('#toasts .toast').forEach((el) => el.remove()));
const REFUSAL = /will not be searchable/i;

/** Waits for the "some text will not be searchable" window. */
async function refusalShown(what, timeout = 12000) {
  try {
    await win.waitForFunction((pattern) => [...document.querySelectorAll('.modal-title')]
      .some((el) => new RegExp(pattern, 'i').test(el.textContent ?? '')), REFUSAL.source, { timeout });
    return true;
  } catch {
    note(`${what}: windows on screen`, JSON.stringify(await win.evaluate(() => [...document.querySelectorAll('.modal-title')].map((el) => el.textContent))));
    return false;
  }
}

/** Answers the refusal window by its button, and waits for it to go. */
async function answer(label) {
  await win.click(`.modal-actions button:has-text("${label}")`);
  await win.waitForTimeout(700);
}

try {
  // --- copy pages ------------------------------------------------------------------
  console.log('\nCopy pages');
  await clearToasts();
  await win.evaluate(() => { void window.__inkleaf.run('copy-pages'); });
  check('copy pages asks before writing words no reader could find', await refusalShown('copy pages'));
  await answer('Save Anyway');
  await win.waitForTimeout(900);
  const copied = (await toasts()).join(' | ');
  note('said afterwards', JSON.stringify(copied));
  check('and the copy is made once the person says to write it', /Copied page/i.test(copied), copied);

  // --- split: several files out of one document, with the same question -----------
  console.log('\nSplit, and choosing to wait');
  await clearToasts();
  await win.evaluate(() => { void window.__inkleaf.run('split'); });
  await win.waitForFunction(() => [...document.querySelectorAll('.modal-title')].some((el) => /Split into several/i.test(el.textContent ?? '')), null, { timeout: 10000 });
  await win.click('.modal-actions button:has-text("Choose folder")');
  check('split asks the same question', await refusalShown('split'));
  await answer('Wait and Save Later');
  await win.waitForTimeout(900);
  const afterSplit = await win.evaluate(() => [...document.querySelectorAll('.modal-title')].map((el) => el.textContent));
  check('waiting closes the question and opens no folder window', afterSplit.length === 0, JSON.stringify(afterSplit));

  // --- extract: the way forward includes saying no ----------------------------------
  console.log('\nExtract, and choosing to wait');
  await clearToasts();
  await win.evaluate(() => { void window.__inkleaf.run('extract'); });
  await win.waitForFunction(() => [...document.querySelectorAll('.modal-title')].some((el) => /Extract pages/i.test(el.textContent ?? '')), null, { timeout: 10000 });
  await win.click('.modal-actions button:has-text("OK")');
  check('extract asks the same question', await refusalShown('extract'));
  await answer('Wait and Save Later');
  await win.waitForTimeout(900);
  const afterExtract = await win.evaluate(() => [...document.querySelectorAll('.modal-title')].map((el) => el.textContent));
  check('waiting closes the question and opens no save window', afterExtract.length === 0, JSON.stringify(afterExtract));

  // --- PDF/A -----------------------------------------------------------------------
  console.log('\nPDF/A, and choosing to wait');
  await clearToasts();
  await win.evaluate(() => { void window.__inkleaf.run('pdf-to-pdfa'); });
  check('PDF/A asks the same question', await refusalShown('pdf-a'));
  await answer('Wait and Save Later');
  await win.waitForTimeout(900);
  const afterPdfa = await win.evaluate(() => [...document.querySelectorAll('.modal-title')].map((el) => el.textContent));
  check('and waiting writes nothing', afterPdfa.length === 0, JSON.stringify(afterPdfa));

  // --- flatten ---------------------------------------------------------------------
  // the document has unsaved changes, so flattening asks about those first
  console.log('\nFlatten');
  await clearToasts();
  await win.evaluate(() => { void window.__inkleaf.run('flatten'); });
  await win.waitForFunction(() => [...document.querySelectorAll('.modal-title')].some((el) => /Flatten this document/i.test(el.textContent ?? '')), null, { timeout: 10000 })
    .catch(() => {});
  await win.click('.modal-actions button:has-text("Flatten")');
  check('flatten asks the same question', await refusalShown('flatten'));
  await answer('Save Anyway');
  await win.waitForTimeout(1500);
  const flattened = (await toasts()).join(' | ');
  note('said afterwards', JSON.stringify(flattened));
  check('and the document is flattened once the person says so', /part of the page/i.test(flattened), flattened);
  // the flattened document has the words in its page now, not as a mark: put
  // Arabic back as text for the paths that come after it
  await addArabic('arabic-2', 700, 'إيصال');
  await win.waitForTimeout(500);

  // --- auto-save says it could not write -------------------------------------------
  console.log('\nAuto-save that cannot write');
  await clearToasts();
  await win.evaluate(() => {
    // the desktop notification, recorded where a test can see it was asked for
    window.__notified = [];
    window.__inkleaf.autosave.setEnabled(true);
  });
  await addArabic('arabic-3', 660, 'طلب');
  await win.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((el) => /auto save/i.test(el.textContent ?? '')), null, { timeout: 20000 })
    .catch(() => {});
  const told = (await toasts()).join(' | ');
  note('said in the window', JSON.stringify(told));
  check('auto-save says it could not write, in the window', /auto save couldn’t write/i.test(told), told);
  check('and says what to do about it', /File › Save/.test(told), told);
  const chip = await win.evaluate(() => {
    const el = document.querySelector('#save-state');
    return { state: el?.getAttribute('data-state'), label: el?.textContent, title: el?.getAttribute('title') };
  });
  note('the status chip', JSON.stringify(chip));
  check('the status chip says the same', chip.state === 'error' && /auto-save failed/i.test(chip.title ?? ''), JSON.stringify(chip));

  // While the window is in front, the window itself is enough: nothing goes to
  // the desktop. With the window in the background it is not, and the desktop
  // is told as well. The focus itself is the system's business; what is being
  // asked here is what the app does when the window is not the one in front.
  console.log('\nThe same, with the window in the background');
  const notifiedWhileFocused = await app.evaluate(() => globalThis.lastNotify ?? null);
  check('nothing is put on the desktop while the window is in front', notifiedWhileFocused === null, JSON.stringify(notifiedWhileFocused));
  await win.evaluate(() => { document.hasFocus = () => false; });
  await clearToasts();
  await addArabic('arabic-4', 620, 'سند');
  await win.waitForTimeout(6000);
  const notified = await app.evaluate(() => globalThis.lastNotify ?? null);
  note('the desktop was told', JSON.stringify(notified));
  check('the desktop is told when the window is not in front', !!notified && /couldn’t save/i.test(notified.title), JSON.stringify(notified));
  check('and the notification names the file', !!notified && /arabic\.pdf/.test(notified.title), JSON.stringify(notified));
  check('and says what to do about it', !!notified && /File › Save/.test(notified.body), JSON.stringify(notified));

  // --- nothing in the File menu is offered that this computer cannot do ---------------
  console.log('\nThe File menu');
  await win.click('[data-menu="app"]');
  await win.waitForSelector('.menu');
  await win.hover('.menu .menu-item.has-sub');
  await win.waitForFunction(() => document.querySelectorAll('.menu').length === 2, null, { timeout: 8000 });
  const fileMenu = await win.evaluate(() => {
    const menus = [...document.querySelectorAll('.menu')];
    const sub = menus[menus.length - 1];
    const unsupported = window.inkleaf.unsupported ?? [];
    return {
      items: [...sub.querySelectorAll('.menu-item')].map((el) => ({ command: el.dataset.command ?? '', label: (el.textContent ?? '').trim() })),
      unsupported,
    };
  });
  note('items', String(fileMenu.items.length));
  note('share is listed as unsupported', JSON.stringify(fileMenu.unsupported));
  check('Share is not offered on a computer that has no share sheet', !fileMenu.items.some((one) => one.command === 'share'), JSON.stringify(fileMenu.items.map((one) => one.command)));
  check('and no other item is one this computer cannot do', fileMenu.items.every((one) => !fileMenu.unsupported.includes(one.command)), JSON.stringify(fileMenu.items.filter((one) => fileMenu.unsupported.includes(one.command))));
  check('the rest of the menu is still there', fileMenu.items.length >= 15, JSON.stringify(fileMenu.items.map((one) => one.label)));
  await win.keyboard.press('Escape');
  await win.waitForTimeout(300);

  check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
} finally {
  restoreFace();
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
