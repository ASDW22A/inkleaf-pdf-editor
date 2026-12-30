// SPDX-License-Identifier: GPL-3.0-or-later
// A box drawn on the page with Edit object: what it catches, what it must not
// catch (the page's own background), and what Delete does with all of it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/marquee-select.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-marquee-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/objects.pdf')],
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

const picked = () => win.evaluate(() => window.__inkleaf.editor.objectSelections.map((s) => s.kind));
const objects = () => win.evaluate(async () => {
  const e = window.__inkleaf.editor;
  const view = window.__inkleaf.viewer.views.get(window.__inkleaf.getDoc().pages[0].id);
  return (await e.scanObjects(view)).map((o) => ({ kind: o.kind, box: o.box }));
});

// Both corners are read without moving the page: at() scrolls a point to the
// middle, and scrolling between the two corners drew the box somewhere else.
async function box(x0, y0, x1, y1) {
  // the page is put back at the top first: a corner that is off the screen
  // would be a press on nothing, and the box would never be drawn
  await win.evaluate(() => {
    const view = window.__inkleaf.viewer.views.get(window.__inkleaf.getDoc().pages[0].id);
    view.el.scrollIntoView({ block: 'start' });
  });
  await win.waitForTimeout(400);
  const [a, b] = await win.evaluate(([x0, y0, x1, y1]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[0].id);
    const r = view.el.getBoundingClientRect();
    const p = (x, y) => { const [lx, ly] = viewer.toLocal(view, x, y); return { x: r.left + lx, y: r.top + ly }; };
    return [p(x0, y0), p(x1, y1)];
  }, [x0, y0, x1, y1]);
  await win.mouse.move(a.x, a.y);
  await win.mouse.down();
  await win.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
  await win.mouse.move(b.x, b.y, { steps: 6 });
  await win.waitForTimeout(150);
  await win.mouse.up();
  await win.waitForTimeout(900);
}

await win.click('#rail [data-tool="object"]');
await win.waitForTimeout(400);
// warm the scan the way a first click does, then measure what is on the page
await win.mouse.click((await at(400, 700)).x, (await at(400, 700)).y);
await win.waitForTimeout(800);
const all = await objects();
check('the fixture has objects to catch', all.length > 3, `count ${all.length}`);

// a box round the words: this fixture draws one text run at 72,777
await box(60, 760, 240, 800);
const caught = await picked();
check('a box over the words catches the text run inside it', caught.length === 1 && caught[0] === 'text', JSON.stringify(caught));

// a box over empty paper catches nothing - and never the page's background
await box(400, 280, 520, 360);
const empty = await picked();
check('an empty box catches nothing', empty.length === 0, JSON.stringify(empty));

// Delete takes everything the box caught, in one undo step
// a box round the whole fixture: a shape, a picture, a shading and the words
await box(60, 400, 520, 800);
const before = await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return { marks: d.annots(d.pages[0].id).length, picked: window.__inkleaf.editor.objectSelections.length };
});
const deleted = await win.evaluate(() => window.__inkleaf.editor.deleteObjects());
const after = await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return { marks: d.annots(d.pages[0].id).length, picked: window.__inkleaf.editor.objectSelections.length };
});
check('a box round the whole page catches every object kind', before.picked === 4, `picked ${before.picked}`);
check('Delete marks one box per caught object', deleted && after.marks === before.marks + before.picked, JSON.stringify({ before, after }));
check('and lets go of the selection', after.picked === 0);
await win.evaluate(() => void window.__inkleaf.run('undo'));
const undone = await win.evaluate(() => window.__inkleaf.getDoc().annots(window.__inkleaf.getDoc().pages[0].id).length);
check('one undo takes all of it back', undone === before.marks, `marks ${undone} vs ${before.marks}`);

// Select draws the same box, and it catches his own marks
await win.click('#rail [data-tool="select"]');
await win.waitForTimeout(300);
await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0].id;
  doc.addAnnot(page, { id: 'marq-note', type: 'note', x: 60, y: 620, w: 20, h: 20, text: 'one', color: '#ffd54a', opacity: 1, author: '', created: Date.now() });
  doc.addAnnot(page, { id: 'marq-note-2', type: 'note', x: 120, y: 600, w: 20, h: 20, text: 'two', color: '#ffd54a', opacity: 1, author: '', created: Date.now() });
  doc.commit();
});
await win.waitForTimeout(600);
await box(30, 570, 200, 680);
const marks = await win.evaluate(() => window.__inkleaf.editor.selections.length);
check('with Select the box catches his own marks', marks === 2, `selected ${marks}`);
check('no errors in the renderer', errors.length === 0, errors.join('\n      '));

await app.close().catch(() => {});
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
