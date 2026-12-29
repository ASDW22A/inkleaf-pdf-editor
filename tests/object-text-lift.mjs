// SPDX-License-Identifier: GPL-3.0-or-later
// Lifting a line of the page's own words with the Edit object tool: it moves,
// it resizes, the original does not stay behind, and the saved file has the
// words in their new place.
//
//   node scripts/build.mjs && xvfb-run -a node tests/object-text-lift.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-lift-'));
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
    sel: window.__inkleaf.editor.selection?.id ?? null,
    annots: doc.annots(doc.pages[0].id).map((a) => ({ id: a.id, type: a.type, x: Math.round(a.x), y: Math.round(a.y), w: Math.round(a.w ?? 0), h: Math.round(a.h ?? 0), wrap: a.wrap && Math.round(a.wrap), text: (a.text || '').slice(0, 24) })),
    dirty: doc.dirty,
  };
});
const pixel = (ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.marks.getBoundingClientRect();
  const d = view.marks.getContext('2d').getImageData(Math.round(lx * (view.marks.width / r.width)), Math.round(ly * (view.marks.height / r.height)), 1, 1).data;
  return [d[0], d[1], d[2], d[3]];
}, [ux, uy]);

console.log('\nLifting a line of the page\'s own words');
await win.evaluate(() => window.__inkleaf.editor.setTool('object'));
await win.waitForTimeout(800);

// the words "Holiday photo" sit near the top of the page, at y 780, size 18
const words = await at(90, 785);
await win.mouse.move(words.x, words.y);
await win.mouse.down();
await win.mouse.move(words.x + 70, words.y + 60, { steps: 8 });
await win.mouse.up();
await win.waitForTimeout(900);
const lifted = await state();
const replace = lifted.annots.find((a) => a.type === 'replace');
const cover = lifted.annots.find((a) => a.type === 'redact');
check('the words are lifted into a mark of their own', !!replace, JSON.stringify(lifted.annots.map((a) => a.type)));
check('the drag moves them', replace && replace.x > 100 && replace.y < 780, JSON.stringify(replace));
check('the original words are taken out of the page with them', !!cover && cover.y > 770, JSON.stringify(cover));
// the cover has to sit over the words they came from, or the page keeps
// drawing them where they were and they read twice
// the run's own box is the glyphs' ink plus a hair for the descender, 16.5
// points for 18-point type, so the cover is 17 tall. It was asserted at 18,
// which no cover of this line could ever be: the check was measuring a round
// number, not the words.
const holds = cover && cover.x <= 73 && cover.y <= 781 && cover.w > 60 && cover.h >= 16;
check('and the box that removes them covers the place they came from', holds, JSON.stringify(cover));

// --- and it resizes: the end of the line sets how wide it is
const before = await state();
// where the end of the line is on screen, read from the app itself
const wideBefore = await win.evaluate((id) => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.id === id);
  const ends = window.__inkleaf.debug.textEnds(a);
  return { width: Math.round(Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1])), size: a.size };
}, replace.id);
const right = await win.evaluate((id) => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.id === id);
  return window.__inkleaf.debug.textEnds(a).end;
}, replace.id);
await win.mouse.move(right[0], right[1]);
await win.mouse.down();
await win.mouse.move(right[0] + 40, right[1], { steps: 6 });
await win.mouse.up();
await win.waitForTimeout(500);
const resized = await state();
const after = resized.annots.find((a) => a.type === 'replace');
const widthOf = (id) => win.evaluate((id) => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.id === id);
  const ends = window.__inkleaf.debug.textEnds(a);
  return { width: Math.round(Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1])), size: a.size };
}, id);
const wideAfter = await widthOf(replace.id);
check('a drag on its end makes it wider, and the letters keep their size', wideAfter.width > wideBefore.width + 20 && wideAfter.size === wideBefore.size, JSON.stringify({ wideBefore, wideAfter, now: after }));

await win.screenshot({ path: '/downloads/text-lifted.png' });

// --- the saved file has the words where they were put, and not where they were
const saved = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-saved-')), 'lifted.pdf');
const bytes = await win.evaluate(async () => {
  const { bytes } = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc());
  return Array.from(bytes);
});
fs.writeFileSync(saved, Buffer.from(bytes));
console.log(`  (saved ${bytes.length} bytes)`);
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), saved);
await win.waitForTimeout(2000);
const reread = await win.evaluate(async () => {
  const doc = window.__inkleaf.getDoc();
  const view = window.__inkleaf.viewer.views.get(doc.pages[0].id);
  await new Promise((r) => setTimeout(r, 300));
  const page = view.pdfPage ?? window.__inkleaf.viewer.views.get(doc.pages[0].id).pdfPage;
  const text = await page.getTextContent();
  const items = text.items.filter((i) => i.str && i.str.includes('Holiday')).map((i) => ({ str: i.str, x: Math.round(i.transform[4]), y: Math.round(i.transform[5]) }));
  return { items, annots: doc.annots(doc.pages[0].id).map((a) => a.type) };
});
check('the saved file has the words once, in their new place', reread.items.length === 1 && reread.items[0].x > 100, JSON.stringify(reread));
check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
