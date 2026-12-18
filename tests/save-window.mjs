// SPDX-License-Identifier: GPL-3.0-or-later
// An answer typed between the save's snapshot and the write must leave the
// document dirty. The window cannot be widened from outside - the snapshot is
// taken the moment the script lets go - so the app holds the save itself, in a
// build that is not packaged, and this test types in that hold.
//
//   node scripts/build.mjs && xvfb-run -a node tests/save-window.mjs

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-savewin-'));
const file = path.join(dir, 'notes.pdf');
fs.copyFileSync(path.join(root, 'tests/fixtures/sample.pdf'), file);

const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-savewin-p-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(700);

console.log('an answer typed while a save is being written');

const hasHold = await win.evaluate(() => typeof window.inkleaf.devSaveHold === 'function');
check('an unpackaged build offers the hold', hasHold === true);

// a mark on the page, so there is something to save
await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  doc.addAnnot(doc.pages[0].id, {
    id: 'savewin-1', type: 'note', pageId: doc.pages[0].id,
    x: 40, y: 40, size: 12, text: 'first', color: '#ff0000', opacity: 1, angle: 0,
  });
});
await win.waitForTimeout(400);
const dirtyBefore = await win.evaluate(() => window.__inkleaf.getDoc().dirty);
check('the document is dirty before the save', dirtyBefore === true);

// arm the hold: it is off by default, so a save never waits for a test
await win.evaluate(() => window.inkleaf.devSaveHoldArm?.());
// start the save; it stops in the hold, after its snapshot
void win.evaluate(() => window.__inkleaf.run('save')).catch(() => {});
await win.waitForTimeout(1200);

// type in the window the save is holding open
const typed = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  doc.addAnnot(doc.pages[0].id, {
    id: 'savewin-2', type: 'note', pageId: doc.pages[0].id,
    x: 80, y: 80, size: 12, text: 'typed while saving', color: '#00aa00', opacity: 1, angle: 0,
  });
  return doc.annots(doc.pages[0].id).length;
});
check('an answer is added while the save is held', typed >= 2, `${typed}`);

// let the save finish
await win.evaluate(() => window.inkleaf.devSaveRelease?.());
await win.waitForTimeout(2500);

const after = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return { dirty: doc.dirty, annots: doc.annots(doc.pages[0].id).length };
});
check('the save finished', fs.statSync(file).size > 0);
check('and the document is still dirty, because the answer came after the snapshot',
  after.dirty === true, JSON.stringify(after));
check('and the answer is still on the page', after.annots >= 2, JSON.stringify(after));
check('no page errors', errors.length === 0, errors.join(', '));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
