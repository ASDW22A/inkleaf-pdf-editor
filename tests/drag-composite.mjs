// SPDX-License-Identifier: GPL-3.0-or-later
// The composite render path: the picture itself under the pointer while a page
// picture is moved, and the frame it leaves agreeing with the frame the page
// draws once the picture has really moved.
//
//   node scripts/build.mjs && xvfb-run -a node tests/drag-composite.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-composite-'));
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

const aim = (fx = 0.5, fy = 0.5) => win.evaluate(([fx, fy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  const view = viewer.views.get(doc.pages[0].id);
  const annot = doc.annots(doc.pages[0].id).find((a) => a.type === 'image');
  return { x: 0, y: 0, view: view.ref.id, has: !!annot };
}, [fx, fy]);

// where the picture the page draws is: photo.pdf puts it at 72,300, 450 x 305.36
const pictureBox = () => win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  const view = viewer.views.get(doc.pages[0].id);
  const box = { x: 72, y: 300, w: 450, h: 305.3571 };
  const [lx, ly] = viewer.toLocal(view, box.x + box.w / 2, box.y + box.h / 2);
  const r = view.el.getBoundingClientRect();
  return { box, screen: { x: r.left + lx, y: r.top + ly } };
});

const annotBox = () => win.evaluate(() => {
  const { getDoc } = window.__inkleaf;
  const doc = getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'image');
  return a ? { x: a.x, y: a.y, w: a.w, h: a.h } : null;
});

for (const zoom of [1, 3]) {
  // start each zoom from the page as it came: undo whatever the last one did
  for (let i = 0; i < 5; i++) {
    const left = await win.evaluate(() => {
      const doc = window.__inkleaf.getDoc();
      return doc.annots(doc.pages[0].id).length;
    });
    if (!left) break;
    await win.keyboard.press('Control+z');
    await win.waitForTimeout(250);
  }
  await win.evaluate((z) => window.__inkleaf.viewer.setScale(z), zoom);
  await win.waitForTimeout(900);
  // and with the picture's own place in the middle of the window
  await win.evaluate(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[0].id);
    const [lx, ly] = viewer.toLocal(view, 297, 452);
    const el = view.el.getBoundingClientRect();
    const c = document.getElementById('viewport');
    const r = c.getBoundingClientRect();
    c.scrollLeft += el.left + lx - (r.left + r.width / 2);
    c.scrollTop += el.top + ly - (r.top + r.height / 2);
  });
  await win.waitForTimeout(400);
  await win.evaluate(() => window.__inkleaf.editor.setTool('object'));
  await win.waitForTimeout(400);
  const actual = await win.evaluate(() => window.__inkleaf.viewer.scale);
  console.log(`\n${Math.round(actual * 100)}% zoom`);

  // lift the picture with a drag, the way he does it
  const at = await pictureBox();
  if (!at) { check('the page has a picture to move', false); continue; }
  // the same move in document terms at every zoom: 40 x 30 points
  const stepX = Math.round(40 * actual), stepY = Math.round(30 * actual);
  await win.mouse.move(at.screen.x, at.screen.y);
  await win.mouse.down();
  await win.mouse.move(at.screen.x + stepX, at.screen.y + stepY, { steps: 4 });

  const during = await win.evaluate(() => {
    const state = window.__inkleaf.dragComposite.state();
    const canvas = window.__inkleaf.dragComposite.canvas();
    const { viewer, getDoc } = window.__inkleaf;
    const doc = getDoc();
    const view = viewer.views.get(doc.pages[0].id);
    if (!canvas || !state.up) return { up: false };
    const ratio = view.pixelRatio || 1;
    const t = view.deviceTransform;
    const at = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
    const rect = (b) => {
      const [ax, ay] = at(b.x, b.y + b.h);
      const [bx, by] = at(b.x + b.w, b.y);
      return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
    };
    const annot = doc.annots(doc.pages[0].id).find((a) => a.type === 'image');
    const now = rect(annot);
    const was = rect(annot.native);
    const cctx = canvas.getContext('2d');
    const pctx = view.base.getContext('2d');
    // the same nine places inside the picture: the composite at its new place,
    // the page's own drawing of it at the old one
    let diff = 0;
    for (let i = 0; i < 9; i++) {
      const fx = 0.15 + (i % 3) * 0.35, fy = 0.15 + Math.floor(i / 3) * 0.35;
      const a = cctx.getImageData(Math.round(now.x + now.w * fx), Math.round(now.y + now.h * fy), 1, 1).data;
      const b = pctx.getImageData(Math.round(was.x + was.w * fx), Math.round(was.y + was.h * fy), 1, 1).data;
      diff += (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;
    }
    // the old place, away from the picture's new one, is page again
    const px = Math.round(was.x + was.w * 0.03), py = Math.round(was.y + was.h * 0.5);
    const bg = cctx.getImageData(px, py, 1, 1).data;
    return { up: true, ratio, diff: diff / 9, bg: [bg[0], bg[1], bg[2]], now, was, model: annot, native: annot.native };
  });

  check('the composite is up while the picture is dragged', during.up, JSON.stringify(during));
  if (!during.up) { await win.mouse.up(); continue; }
  check('the picture itself is drawn at the new place, not a rectangle', during.diff < 8, `mean channel difference ${during.diff.toFixed(1)} of 255`);
  check('the place it came from is page again', during.bg[0] > 200 && during.bg[1] > 200 && during.bg[2] > 200, JSON.stringify(during.bg));
  const edge = Math.abs(during.now.x - (during.was.x + stepX * during.ratio));
  check('it sits where the pointer put it, to half a pixel', edge < 0.5, `left edge off by ${edge.toFixed(2)} device px`);

  // the frame before the swap: read the composite the moment the button comes up
  await win.mouse.up();
  const before = await win.evaluate(() => {
    const canvas = window.__inkleaf.dragComposite.canvas();
    const state = window.__inkleaf.dragComposite.state();
    const { viewer, getDoc } = window.__inkleaf;
    const doc = getDoc();
    const view = viewer.views.get(doc.pages[0].id);
    if (!canvas || !state.up) return { up: false };
    const t = view.deviceTransform;
    const at = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
    const annot = doc.annots(doc.pages[0].id).find((a) => a.type === 'image');
    const [ax, ay] = at(annot.x, annot.y + annot.h);
    const [bx, by] = at(annot.x + annot.w, annot.y);
    const r = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
    const d = canvas.getContext('2d').getImageData(Math.round(r.x + r.w * 0.2), Math.round(r.y + r.h * 0.2), Math.round(r.w * 0.6), Math.round(r.h * 0.6)).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return { up: true, rect: r, mean: sum / (d.length / 4), box: { x: annot.x, y: annot.y, w: annot.w, h: annot.h } };
  });
  check('the composite is still up at the drop, so nothing flashes', before.up, JSON.stringify(before));

  // let the page draw the picture in its new place, then compare the two frames
  await win.waitForTimeout(2500);
  const after = await win.evaluate(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const doc = getDoc();
    const view = viewer.views.get(doc.pages[0].id);
    const annot = doc.annots(doc.pages[0].id).find((a) => a.type === 'image');
    const t = view.deviceTransform;
    const at = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
    const [ax, ay] = at(annot.x, annot.y + annot.h);
    const [bx, by] = at(annot.x + annot.w, annot.y);
    const r = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
    const d = view.base.getContext('2d').getImageData(Math.round(r.x + r.w * 0.2), Math.round(r.y + r.h * 0.2), Math.round(r.w * 0.6), Math.round(r.h * 0.6)).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return { up: window.__inkleaf.dragComposite.state().up, rect: r, mean: sum / (d.length / 4), box: { x: annot.x, y: annot.y, w: annot.w, h: annot.h } };
  });
  check('the composite takes itself down once the page has drawn the picture', !after.up, JSON.stringify({ up: after.up }));
  const contrast = Math.abs(before.mean - after.mean) / Math.max(1, after.mean);
  check('the frame before the swap and the frame after it agree within 5% contrast', contrast < 0.05, `${before.mean.toFixed(1)} vs ${after.mean.toFixed(1)} (${(contrast * 100).toFixed(2)}%)`);
  const shifted = Math.abs(before.rect.x - after.rect.x) + Math.abs(before.rect.y - after.rect.y);
  check('and in the same place, to half a pixel', shifted <= 1, JSON.stringify({ before: before.rect, after: after.rect }));
}

// --- the number that decides whether a flat fill can stand in for the old place
// A page with one background colour measures flat; a page with something drawn
// behind the picture measures far from flat, and those drags keep the old path.
console.log('\nThe colour around the picture decides the path');
// back to the page as it came, so the picture is where the fixture puts it
for (let i = 0; i < 5; i++) {
  const left = await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.annots(doc.pages[0].id).length;
  });
  if (!left) break;
  await win.keyboard.press('Control+z');
  await win.waitForTimeout(250);
}
await win.waitForTimeout(600);
const flat = await win.evaluate(() => {
  const { editor, viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  const view = viewer.views.get(doc.pages[0].id);
  const t = view.deviceTransform;
  const at = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
  const [ax, ay] = at(72, 605.36);
  const [bx, by] = at(522, 300);
  const rect = [Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)];
  const ctx = view.base.getContext('2d');
  const under = editor.dragComposite.measure(ctx, view.base.width, view.base.height, rect);
  const started = editor.dragComposite.start(view, { x: 72, y: 300, w: 450, h: 305.3571 });
  if (started) editor.dragComposite.stop();
  return { under, started };
});
check('a picture on a plain page measures flat, and gets the composite', flat.under && flat.under.spread <= 24 && flat.started, JSON.stringify(flat));

await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), path.join(root, 'tests/fixtures/stripes.pdf'));
await win.waitForTimeout(1500);
const busy = await win.evaluate(() => {
  const { editor, viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  const view = viewer.views.get(doc.pages[0].id);
  const t = view.deviceTransform;
  const at = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
  const [ax, ay] = at(100, 560);
  const [bx, by] = at(400, 340);
  const rect = [Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)];
  const ctx = view.base.getContext('2d');
  const under = editor.dragComposite.measure(ctx, view.base.width, view.base.height, rect);
  const started = editor.dragComposite.start(view, { x: 100, y: 340, w: 300, h: 220 });
  if (started) editor.dragComposite.stop();
  return { under, started };
});
check('a page with artwork behind the picture measures far from flat and keeps the old path', busy.under && busy.under.spread > 24 && !busy.started, JSON.stringify(busy));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
