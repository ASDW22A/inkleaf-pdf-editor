// SPDX-License-Identifier: GPL-3.0-or-later
// Identity across a save: a mark that goes through the file and comes back is
// the same mark, with the same id, so the selection, the undo history and the
// panel still point at it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/identity.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-identity-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/photo.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1200);

const at = (ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);
const marks = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.annots(doc.pages[0].id).map((a) => ({ id: a.id, type: a.type, text: (a.text || '').slice(0, 12) }));
});
const save = async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-id-')), 'saved.pdf');
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  fs.writeFileSync(file, Buffer.from(bytes));
  await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), file);
  await win.waitForTimeout(2200);
  return file;
};

console.log('\nA mark through the file and back');
await win.evaluate(() => window.__inkleaf.editor.setTool('text'));
await win.waitForTimeout(300);
const spot = await at(90, 700);
await win.mouse.click(spot.x, spot.y);
await win.waitForTimeout(400);
await win.keyboard.type('Note');
await win.keyboard.press('Escape');
await win.waitForTimeout(500);
await win.evaluate(() => window.__inkleaf.editor.setTool('rect'));
await win.waitForTimeout(300);
const a1 = await at(120, 640), a2 = await at(280, 560);
await win.mouse.move(a1.x, a1.y);
await win.mouse.down();
await win.mouse.move(a2.x, a2.y, { steps: 5 });
await win.mouse.up();
await win.waitForTimeout(600);

const before = await marks();
check('the page has the marks he made', before.length === 2, JSON.stringify(before));
await save();
const after = await marks();
check('every mark comes back with the id it went in with', before.every((b) => after.some((a) => a.id === b.id && a.type === b.type)), JSON.stringify({ before, after }));

// and the id still finds the mark: the panel and the selection work by it
const found = await win.evaluate((id) => {
  const doc = window.__inkleaf.getDoc();
  const mark = doc.annots(doc.pages[0].id).find((a) => a.id === id);
  if (!mark) return null;
  window.__inkleaf.editor.select({ pageId: doc.pages[0].id, id });
  return { selected: window.__inkleaf.editor.selection?.id ?? null, text: (mark.text || '').slice(0, 12) };
}, before[0].id);
check('and selecting that id still finds it', found && found.selected === before[0].id, JSON.stringify(found));

// a second save keeps it too, so the id is not a one-off
await save();
const twice = await marks();
check('a second save keeps the same ids', before.every((b) => twice.some((a) => a.id === b.id)), JSON.stringify({ before, twice }));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
