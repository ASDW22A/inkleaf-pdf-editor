// SPDX-License-Identifier: GPL-3.0-or-later
// The question asked when a window closes with unsaved work.
//
// It used to be an Electron message box: drawn by the system, in the system's
// style, with the system's buttons - it did not look like it came from this
// app, and it could not follow the app's language. Now the window draws its own
// dialog and main waits for the answer.
//
//   node scripts/build.mjs && xvfb-run -a node tests/close-dialog.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-close-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 780 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
await win.waitForTimeout(1500);

// a mark on the page, so the document has something to save
await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  doc.addAnnot(doc.pages[0].id, {
    id: 'close-1', type: 'note', pageId: doc.pages[0].id,
    x: 40, y: 40, size: 12, text: 'first', color: '#ff0000', opacity: 1, angle: 0,
  });
});
// a change the window notices: the title's dot is how main knows there is work
await win.evaluate(() => window.__inkleaf.run('toggle-ribbon')).catch(() => {});
await win.waitForTimeout(300);
await win.evaluate(() => window.__inkleaf.run('toggle-ribbon')).catch(() => {});
let titled = '';
for (let i = 0; i < 20; i++) {
  titled = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle() ?? '');
  if (titled.includes('•')) break;
  await win.waitForTimeout(250);
}
check('the document is dirty before the close', await win.evaluate(() => window.__inkleaf.getDoc().dirty) === true);
check('and the window knows it', titled.includes('•'), titled);

// ask the window to close, the way the title bar's X does
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
await win.waitForSelector('.modal', { timeout: 15000 });
await win.waitForTimeout(400);
const asked = await win.evaluate(() => {
  const m = [...document.querySelectorAll('.modal')].pop();
  return {
    title: m?.querySelector('.modal-title, h2, header')?.textContent ?? '',
    body: m?.textContent ?? '',
    buttons: [...(m?.querySelectorAll('button') ?? [])].map((b) => b.textContent?.trim()).filter(Boolean),
    ours: !!m?.classList.contains('modal'),
  };
});
check('the window asks in its own dialog', asked.ours, JSON.stringify(asked.title));
check('the question names the document', /save the changes you made to/i.test(asked.body), asked.body.slice(0, 140));
check('the buttons are the app\'s three', ['Save', 'Don’t save', 'Cancel'].every((b) => asked.buttons.includes(b)), JSON.stringify(asked.buttons));

// Cancel keeps the window open
await win.locator('.modal button', { hasText: 'Cancel' }).first().click();
await win.waitForTimeout(600);
check('Cancel leaves the window open', !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 0)), 'window closed on Cancel');

// Don't save closes it
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
await win.waitForSelector('.modal', { timeout: 15000 });
await win.waitForTimeout(300);
await win.locator('.modal button', { hasText: 'Don’t save' }).first().click();
// the window goes away under the test, so wait on this side of the wire
await new Promise((r) => setTimeout(r, 1800));
const gone = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length).catch(() => 0);
check('Don’t save closes the window', gone === 0, String(gone));

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);

// --- the same dialog with the app in Arabic -----------------------------------
// He reads the app in Arabic, so the question has to be Arabic too: the words,
// the buttons, and the direction it reads in.
const arabic = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-close-ar-'));
fs.writeFileSync(path.join(arabic, 'settings.json'), JSON.stringify({ language: 'ar', theme: 'light' }));
const arApp = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: arabic },
});
const arWin = await arApp.firstWindow();
const arErrors = [];
arWin.on('pageerror', (e) => arErrors.push(e.message));
await arWin.setViewportSize({ width: 1180, height: 780 });
await arWin.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
await arWin.waitForTimeout(1800);
check('the Arabic window is right to left', await arWin.evaluate(() => document.documentElement.dir) === 'rtl');
await arWin.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  doc.addAnnot(doc.pages[0].id, {
    id: 'close-ar-1', type: 'note', pageId: doc.pages[0].id,
    x: 40, y: 40, size: 12, text: 'first', color: '#ff0000', opacity: 1, angle: 0,
  });
});
await arWin.evaluate(() => { void window.__inkleaf.run('toggle-ribbon'); });
await new Promise((r) => setTimeout(r, 900));
void arApp.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); }).catch(() => {});
await arWin.waitForSelector('.modal', { timeout: 15000 });
await new Promise((r) => setTimeout(r, 500));
const askedAr = await arWin.evaluate(() => {
  const m = [...document.querySelectorAll('.modal')].pop();
  return {
    title: m?.querySelector('.modal-title, h2, header')?.textContent ?? '',
    body: m?.textContent ?? '',
    buttons: [...(m?.querySelectorAll('button') ?? [])].map((b) => b.textContent?.trim()).filter(Boolean),
    dir: m ? getComputedStyle(m).direction : '',
  };
});
check('the Arabic question is Arabic', /حفظ/.test(askedAr.title) && /sample\.pdf/.test(askedAr.body), askedAr.title + ' | ' + askedAr.body.slice(0, 80));
check('its buttons are Arabic', ['حفظ', 'عدم الحفظ', 'إلغاء'].every((b) => askedAr.buttons.includes(b)), JSON.stringify(askedAr.buttons));
check('and it reads right to left', askedAr.dir === 'rtl', askedAr.dir);
check('no page errors in Arabic', arErrors.length === 0, arErrors.join(' | ').slice(0, 200));
await arWin.locator('.modal button', { hasText: 'إلغاء' }).first().click();
await new Promise((r) => setTimeout(r, 800));
await arWin.screenshot({ path: process.env.INKLEAF_SHOTS ? path.join(process.env.INKLEAF_SHOTS, 'close-dialog-ar.png') : path.join(os.tmpdir(), 'close-dialog-ar.png') });
// the document is still dirty, and closing it would rightly ask again - mark it
// saved first, or the app never exits and the step hangs on the runner
await arWin.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); }).catch(() => {});
await new Promise((r) => setTimeout(r, 400));
await Promise.race([arApp.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
// exit here: a window left open would keep the runner's step alive
process.exit(0);
