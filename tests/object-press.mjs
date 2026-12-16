// SPDX-License-Identifier: GPL-3.0-or-later
// What a press with the Edit object tool picks up, and what it must never pick
// up: a drag on a mark of his own must not move the page picture under it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/object-press.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-press-'));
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
const state = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return {
    tool: window.__inkleaf.editor.tool,
    drag: window.__inkleaf.editor.drag?.kind ?? null,
    sel: window.__inkleaf.editor.selection?.id ?? null,
    annots: doc.annots(doc.pages[0].id).map((a) => ({ id: a.id, type: a.type, x: Math.round(a.x), y: Math.round(a.y), w: Math.round(a.w ?? 0), h: Math.round(a.h ?? 0) })),
  };
});

// a rectangle of his own, drawn over the picture the page itself draws
await win.evaluate(() => window.__inkleaf.editor.setTool('rect'));
await win.waitForTimeout(300);
const a1 = await at(150, 450), a2 = await at(300, 350);
await win.mouse.move(a1.x, a1.y);
await win.mouse.down();
await win.mouse.move(a2.x, a2.y, { steps: 6 });
await win.mouse.up();
await win.waitForTimeout(500);
const drawn = await state();
const rect = drawn.annots.find((a) => a.type === 'rect');
console.log('\nA shape of his own over a picture the page draws');
check('the shape is there', !!rect, JSON.stringify(drawn.annots));

await win.evaluate(() => window.__inkleaf.editor.setTool('object'));
await win.waitForTimeout(500);

// --- a press well inside the shape, which is also inside the picture
const inside = await at(rect.x + 60, rect.y + 50);
await win.mouse.move(inside.x, inside.y);
await win.mouse.down();
await win.waitForTimeout(120);
const pressed = await state();
check('the press picks the shape, not the page', pressed.drag === 'move' && pressed.sel === rect.id, JSON.stringify({ drag: pressed.drag, sel: pressed.sel, rect: rect.id }));
await win.mouse.move(inside.x + 40, inside.y - 30, { steps: 6 });
await win.mouse.up();
await win.waitForTimeout(300);
const moved = await state();
const after = moved.annots.find((a) => a.type === 'rect');
const pictures = moved.annots.filter((a) => a.type === 'image');
check('the drag moves the shape', after && after.x !== rect.x && after.y !== rect.y, JSON.stringify({ was: rect, now: after }));
check('and the picture under it does not move at all', pictures.length === 0, JSON.stringify(pictures));

// --- and it resizes: the corner handle belongs to the Edit object tool
const was = (await state()).annots.find((a) => a.type === 'rect');
const corner = await at(was.x + was.w, was.y);
await win.mouse.move(corner.x, corner.y);
await win.mouse.down();
await win.mouse.move(corner.x + 30, corner.y - 20, { steps: 6 });
await win.mouse.up();
await win.waitForTimeout(300);
const grown = (await state()).annots.find((a) => a.type === 'rect');
// the corner follows the pointer and the far corner holds still
check('a corner of the shape resizes it, the far corner held', grown && grown.w > was.w + 10 && Math.abs(grown.x - was.x) < 1 && Math.abs(grown.y + grown.h - (was.y + was.h)) < 1, JSON.stringify({ was, now: grown }));

// --- a press a few points off a thin mark still belongs to the mark
const near = await at(rect.x + rect.w - 1, rect.y + rect.h / 2);
await win.mouse.move(near.x + 3, near.y);
await win.mouse.down();
await win.waitForTimeout(120);
const thin = await state();
check('a press beside the shape\'s edge still belongs to the shape', thin.sel === rect.id || thin.sel === after?.id, JSON.stringify({ sel: thin.sel }));
await win.mouse.up();
await win.waitForTimeout(200);

// --- a press on the picture where the shape is not: the picture is what moves
const clear = await at(rect.x + rect.w + 90, rect.y + 40);
await win.mouse.move(clear.x, clear.y);
await win.mouse.down();
await win.mouse.move(clear.x + 30, clear.y - 20, { steps: 6 });
await win.mouse.up();
await win.waitForTimeout(400);
const lifted = await state();
const liftedPicture = lifted.annots.find((a) => a.type === 'image');
check('a press with no mark over it still picks the page picture up', !!liftedPicture, JSON.stringify(lifted.annots.map((a) => a.type)));
check('and that picture moved', liftedPicture && Math.abs(liftedPicture.x - 72) > 5, JSON.stringify(liftedPicture));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
