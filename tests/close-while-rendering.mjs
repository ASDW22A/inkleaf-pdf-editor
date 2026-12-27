// SPDX-License-Identifier: GPL-3.0-or-later
// Closing a tab while one of its pages is being fetched or drawn.
//
//   node scripts/build.mjs && xvfb-run -a node tests/close-while-rendering.mjs
//
// pdf.js keeps a transport per document and destroys it with the document, so a
// page promise that was waiting on it rejects with "Transport destroyed". That
// is not a failed render - the tab is gone and there is nothing left to draw -
// and it must not be reported as one. The other half matters more: a page in a
// document that is still open must still draw, so the same page is opened again
// and checked.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-close-render-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// 40 pages, so a jump to the last one has to fetch and draw something new
const PAGES = 40;
const file = path.join(out, 'close-while-rendering.pdf');
{
  const src = await PDFDocument.load(fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf')));
  const pdf = await PDFDocument.create();
  const [first] = await pdf.copyPages(src, [0]);
  for (let i = 0; i < PAGES; i++) pdf.addPage(first);
  fs.writeFileSync(file, await pdf.save());
}

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-close-profile-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

const open = async () => {
  await app.evaluate(({ BrowserWindow }, { f, name }) => {
    const fsm = process.mainModule.require('node:fs');
    BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: f, name, data: new Uint8Array(fsm.readFileSync(f)) });
  }, { f: file, name: path.basename(file) });
  await win.waitForFunction(() => window.__inkleaf.getDoc() !== null, null, { timeout: 60000 });
  await win.waitForFunction(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const first = getDoc() && viewer.views.get(getDoc().pages[0].id);
    return !!first?.renderedKey;
  }, null, { timeout: 30000 });
};

console.log('closing a tab while a page is in flight');
await open();
// ask for the last page and tear the tab down in the same turn: the fetch it
// starts has nowhere to land, which is the case being tested
const closed = await win.evaluate(() => {
  const { getDoc, viewer, run } = window.__inkleaf;
  const doc = getDoc();
  viewer.scrollToPage(doc.pages[doc.pages.length - 1].id);
  run('close-tab');
  return true;
});
check('the tab was closed', closed);
await win.waitForTimeout(2000);
check('no document is open', await win.evaluate(() => window.__inkleaf.tabCount() === 0));
const renderErrors = errors.filter((e) => /page render failed|Transport destroyed/i.test(e));
check('closing it reported no render failure', renderErrors.length === 0, renderErrors.join('\n      '));

// and the same page, in a document that is still open, must draw
await open();
const drawn = await win.evaluate(async () => {
  const { getDoc, viewer } = window.__inkleaf;
  const doc = getDoc();
  const last = doc.pages[doc.pages.length - 1];
  viewer.scrollToPage(last.id);
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    const view = viewer.views.get(last.id);
    if (view?.renderedKey) return true;
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
});
check('the same page draws while its document is open', drawn);
check('no error was left behind', errors.length === 0, errors.slice(0, 3).join('\n      '));

await app.evaluate(({ app: electronApp }) => electronApp.exit(0));
if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('\na torn-down tab is quiet, and an open one still draws.');
