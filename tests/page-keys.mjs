// SPDX-License-Identifier: GPL-3.0-or-later
// Ctrl+C and Ctrl+V copy and paste a page when a thumbnail has the focus.
//
// The same keys mean the selected text or object everywhere else, so the
// strip catches them on the thumbnail rather than the window taking them for
// good. This test presses them in both places: in the strip the pages go up,
// on the canvas they do not.
//
//   node scripts/build.mjs && xvfb-run -a node tests/page-keys.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-page-keys-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

// Twelve pages, numbered, with a picture on the first so an object can be
// picked and copied the way a person would.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC', 'base64');
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const png = await pdf.embedPng(PNG);
for (let i = 0; i < 12; i++) {
  const page = pdf.addPage([595, 842]);
  page.drawText(`Page ${i + 1} of the book`, { x: 60, y: 760, size: 20, font, color: rgb(0.1, 0.1, 0.1) });
  if (i === 0) page.drawImage(png, { x: 60, y: 600, width: 120, height: 120 });
}
const onDisk = path.join(work, 'book.pdf');
fs.writeFileSync(onDisk, await pdf.save());

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-page-keys-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, onDisk], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForSelector('.thumb', { timeout: 30000 });
await win.waitForTimeout(800);
const count = () => win.evaluate(() => window.__inkleaf.getDoc().pages.length);
const ids = () => win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => p.id));

note('pages to start', await count());

// --- in the strip: the keys are about pages ------------------------------------------------
await win.click('.thumb:nth-child(2)');
await win.waitForTimeout(400);
const focused = await win.evaluate(() => document.activeElement?.classList?.contains('thumb') ?? false);
note('a thumbnail has the focus', String(focused));
check('clicking a page focuses its thumbnail', focused);

const before = await ids();
await win.keyboard.press('Control+c');
await win.waitForTimeout(600);
for (let i = 0; i < 3; i++) {
  await win.keyboard.press('Control+v');
  await win.waitForTimeout(900);
}
const after = await ids();
note('pages after three pastes', `${before.length} → ${after.length}`);
check('three pastes add three pages', after.length === before.length + 3, `${before.length} → ${after.length}`);
const added = after.filter((id) => !before.includes(id));
check('the copies are new pages, not a re-render', added.length === 3, JSON.stringify(added));
const at = after.indexOf(added[0]);
check('the copies land after the page that was copied', at === 2 && after.slice(2, 5).every((id) => added.includes(id)), JSON.stringify(after.slice(0, 6)));

// --- on the canvas: the keys keep their usual meaning --------------------------------------
const pageBox = await win.evaluate(() => {
  const el = document.querySelector('.page');
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + 40), y: Math.round(r.top + 60) };
});
await win.mouse.click(pageBox.x, pageBox.y);
await win.waitForTimeout(300);
const canvasBefore = await count();
await win.keyboard.press('Control+c');
await win.waitForTimeout(500);
await win.keyboard.press('Control+v');
await win.waitForTimeout(900);
check('on the canvas, Ctrl+C and Ctrl+V add no page', (await count()) === canvasBefore, `${canvasBefore} → ${await count()}`);

// Text still copies with the same keys. A page-text selection is made with a
// triple click on a line, which is a selection the app supports and a drag is
// not needed for; the words are then pasted into a scratch box and read back,
// so the answer is the clipboard's contents, not the app's own report.
const selectTool = await win.$('[data-tool="select"]');
check('the select tool is on the rail', !!selectTool);
const scratchPaste = async () => {
  await win.evaluate(() => {
    document.querySelector('#scratch-paste')?.remove();
    const box = document.createElement('input');
    box.id = 'scratch-paste';
    box.style.cssText = 'position:fixed;left:20px;bottom:20px;width:400px;height:30px;z-index:99999';
    document.body.append(box);
    box.focus();
  });
  await win.keyboard.press('Control+v');
  await win.waitForTimeout(700);
  return win.evaluate(() => document.querySelector('#scratch-paste')?.value ?? '');
};
if (selectTool) {
  await selectTool.click();
  await win.waitForTimeout(400);
  const line = await win.evaluate(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[0].id);
    const [lx, ly] = viewer.toLocal(view, 120, 84);
    const r = view.el.getBoundingClientRect();
    return { x: Math.round(r.left + lx), y: Math.round(r.top + ly) };
  });
  const pagesAtCopy = await count();
  await win.mouse.click(line.x, line.y, { clickCount: 3 });
  await win.waitForTimeout(600);
  await win.keyboard.press('Control+c');
  await win.waitForTimeout(600);
  let pasted = await scratchPaste();
  note('triple click then copy pasted', JSON.stringify(pasted.slice(0, 60)));
  if (!pasted.trim()) {
    // the other way in: the box's own words, selected with the keyboard
    const textTool = await win.$('[data-tool="text"]');
    if (textTool) {
      await textTool.click();
      await win.waitForTimeout(300);
      const spot = await win.evaluate(() => {
        const { viewer, getDoc } = window.__inkleaf;
        const view = viewer.views.get(getDoc().pages[0].id);
        const [lx, ly] = viewer.toLocal(view, 120, 84);
        const r = view.el.getBoundingClientRect();
        return { x: Math.round(r.left + lx), y: Math.round(r.top + ly) };
      });
      await win.mouse.click(spot.x, spot.y);
      await win.waitForSelector('.text-editor', { timeout: 8000 }).catch(() => null);
      await win.keyboard.press('Control+a');
      await win.waitForTimeout(300);
      await win.keyboard.press('Control+c');
      await win.waitForTimeout(500);
      pasted = await scratchPaste();
      note('box select-all then copy pasted', JSON.stringify(pasted.slice(0, 60)));
      await win.keyboard.press('Escape');
      await win.waitForTimeout(500);
    }
  }
  check('text still copies with the same keys', /Page 1/.test(pasted), JSON.stringify(pasted.slice(0, 80)));
  check('copying text adds no page', (await count()) === pagesAtCopy, `${pagesAtCopy} → ${await count()}`);
}

note('page errors', JSON.stringify(errors.slice(0, 3)));
check('no page errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));
// A window with a modal open can keep Playwright's close waiting for ever,
// so the test's exit must not depend on it.
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
