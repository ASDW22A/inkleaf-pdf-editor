// SPDX-License-Identifier: GPL-3.0-or-later
// Press-to-clean: how long from pressing on a picture the PDF itself draws
// until the page on screen no longer shows it in its old place. That is the
// moment a drag starts to feel live: until the page is drawn without the
// picture, the one following the pointer sits over the old one.
//
// Also checks the redraw is the page and nothing else: every pixel that
// changed has to be inside the picture's box, and the box has to have changed.
//
//   xvfb-run -a node tests/bench/cover.mjs [zero|pause|all]
//
// COVER_PDF and COVER_BOX (x0,y0,x1,y1 in PDF points) point it at another
// file; the default is the photo page in the fixtures.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const file = process.env.COVER_PDF ?? path.join(root, 'tests', 'fixtures', 'photo.pdf');
const box = (process.env.COVER_BOX ?? '72,300,522,605.4').split(',').map(Number);
const which = process.argv[2] ?? 'all';
// where the page is blank paper, for telling "the picture is gone" from "the
// picture is still there"
const blank = (process.env.COVER_BLANK ?? '40,800').split(',').map(Number);

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-cover-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf);
await app.evaluate(({ BrowserWindow }, f) => {
  const fsm = process.mainModule.require('node:fs');
  BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: f.path, name: f.name, data: new Uint8Array(fsm.readFileSync(f.path)) });
}, { path: file, name: file.split(/[\\/]/).pop() });
await win.waitForFunction(() => window.__inkleaf.tabCount() === 1, null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
// the app settles on a zoom level after opening: wait for the page to be drawn
// at that zoom, then for the window to go quiet
await win.waitForFunction(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const first = getDoc() && viewer.views.get(getDoc().pages[0].id);
  return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
}, null, { timeout: 30000 });
await win.waitForTimeout(600);

/**
 * Presses on the picture, starts dragging `pause` ms later, and reports how
 * long the page took to stop showing the picture where it was.
 */
const press = (pageIndex, pause, hoverMs = 120) => win.evaluate(async ([pageIndex, pause, box, blank, hoverMs]) => {
  const { viewer, getDoc, editor } = window.__inkleaf;
  const doc = getDoc();
  const page = doc.pages[pageIndex];
  viewer.scrollToPage(page.id, false);
  // wait until the page is drawn at the zoom on screen, so it has a viewport
  for (let i = 0; i < 300; i++) {
    const v = viewer.views.get(page.id);
    if (v?.renderedKey && v.renderedKey.startsWith(viewer.scale.toFixed(4))) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  // the app holds sharp renders back for a moment after a scroll; a press a
  // person makes lands after that, so measure it that way
  await new Promise((r) => setTimeout(r, 150));
  const view = viewer.views.get(page.id);
  const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const [lx, ly] = viewer.toLocal(view, cx, cy);
  const [bx, by] = viewer.toLocal(view, blank[0], blank[1]);
  const rect = view.el.getBoundingClientRect();
  const target = view.el;
  const at = (dx, dy) => [rect.left + lx + dx, rect.top + ly + dy];
  const fire = (type, x, y, buttons = 1) => target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse',
    isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons, clientX: x, clientY: y,
  }));

  // the page as it is now, to compare the redrawn one against
  const before = view.base.getContext('2d', { alpha: false }).getImageData(0, 0, view.base.width, view.base.height);
  const paper = view.sample(bx, by);
  const shows = view.sample(lx, ly);
  const clean = () => {
    const p = view.sample(lx, ly);
    return Math.abs(p[0] - paper[0]) <= 6 && Math.abs(p[1] - paper[1]) <= 6 && Math.abs(p[2] - paper[2]) <= 6;
  };

  // a hand reaches the picture before it presses: a few moves onto it, then
  // the button. With no hover at all the press is the first thing the page
  // hears about, which is the worst case.
  for (let i = hoverMs > 0 ? 4 : 0; i > 0; i--) {
    const [hx, hy] = at(-40 * i, -30 * i);
    fire('pointermove', hx, hy, 0);
    await new Promise((r) => requestAnimationFrame(r));
  }
  if (hoverMs > 0) await new Promise((r) => setTimeout(r, hoverMs));
  const warmed = !!editor.imageCache?.get(page.id);
  const started = performance.now();
  const [x0, y0] = at(0, 0);
  fire('pointerdown', x0, y0);
  let pickAt = null;
  const watchPick = () => {
    if (pickAt === null && editor.drag?.kind === 'move') pickAt = Math.round(performance.now() - started);
    if (pickAt === null) requestAnimationFrame(watchPick);
  };
  requestAnimationFrame(watchPick);
  if (pause) await new Promise((r) => setTimeout(r, pause));

  // one move per frame, the way a hand drags
  let cleanAt = null;
  let hiddenAt = null;
  const frames = [];
  let last = performance.now();
  for (let i = 0; i < 90 && cleanAt === null; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    const [x, y] = at(4 + i * 3, 4 + i * 3);
    fire('pointermove', x, y);
    const now = performance.now();
    frames.push(now - last);
    last = now;
    if (hiddenAt === null && view.hidden) hiddenAt = Math.round(now - started);
    if (clean()) cleanAt = now - started;
  }
  // let the drag finish so the app ends up where it would anyway
  const [x, y] = at(4 + 12 * 3, 4 + 12 * 3);
  fire('pointerup', x, y, 0);

  // what changed on the page, in device pixels
  const after = view.base.getContext('2d', { alpha: false }).getImageData(0, 0, view.base.width, view.base.height);
  const t = view.deviceTransform;
  const corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]]
    .map(([ux, uy]) => [t[0] * ux + t[2] * uy + t[4], t[1] * ux + t[3] * uy + t[5]]);
  const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
  const pad = 3 * view.pixelRatio;
  const inside = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
  let changed = 0, outside = 0, outsideAt = null;
  for (let y2 = 0; y2 < after.height; y2++) {
    for (let x2 = 0; x2 < after.width; x2++) {
      const i = (y2 * after.width + x2) * 4;
      if (Math.abs(after.data[i] - before.data[i]) <= 3 && Math.abs(after.data[i + 1] - before.data[i + 1]) <= 3 && Math.abs(after.data[i + 2] - before.data[i + 2]) <= 3) continue;
      changed++;
      if (x2 < inside[0] || x2 > inside[2] || y2 < inside[1] || y2 > inside[3]) {
        outside++;
        if (!outsideAt) outsideAt = [x2, y2];
      }
    }
  }
  const debug = { tool: editor.tool, drag: editor.drag?.kind ?? null, moved: !!editor.drag?.moved, hidden: view.hidden, renderedKey: view.renderedKey, live: !!view.live };
  frames.sort((a, b) => a - b);
  return {
    cleanMs: cleanAt === null ? null : Math.round(cleanAt),
    pickMs: pickAt, hiddenMs: hiddenAt, warmed,
    paper, shows, now: view.sample(lx, ly),
    changed, outside, outsideAt,
    boxDevice: inside.map(Math.round),
    frames: frames.length,
    worstFrame: frames.length ? Math.round(frames[frames.length - 1]) : null,
    marks: doc.annots(page.id).length,
    debug,
  };
}, [pageIndex, pause, box, blank, hoverMs]);

const label = (r) => `clean in ${String(r.cleanMs).padStart(4)} ms (pick ${String(r.pickMs).padStart(4)}, cover set ${String(r.hiddenMs).padStart(4)}, scan cached ${r.warmed})  |  changed px ${String(r.changed).padStart(6)}  outside the box ${String(r.outside).padStart(5)}${r.outsideAt ? ` at ${r.outsideAt}` : ''}  |  worst frame ${String(r.worstFrame).padStart(3)} ms`;
const results = {};

if (which === 'all' || which === 'zero') {
  results.zero = await press(0, 0, Number(process.env.COVER_HOVER ?? 120));
  console.log(`zero pause   ${label(results.zero)}   [picture ${results.zero.shows} -> ${results.zero.now}, paper ${results.zero.paper}]`);
  console.log('  debug', JSON.stringify(results.zero.debug));
  await win.waitForTimeout(1500);
}
if (which === 'all' || which === 'pause') {
  // what the pick's own scan costs on this page: the press cannot start until
  // the page's drawing commands have been read, and that is the other half of
  // press-to-clean. Measured here, then the press below reuses it.
  const scanMs = await win.evaluate(async () => {
    const { viewer, getDoc } = window.__inkleaf;
    const page = getDoc().pages[1];
    viewer.scrollToPage(page.id, false);
    for (let i = 0; i < 300; i++) {
      const v = viewer.views.get(page.id);
      if (v?.renderedKey && v.renderedKey.startsWith(viewer.scale.toFixed(4))) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const view = viewer.views.get(page.id);
    const t = performance.now();
    await view.pdfPage.getOperatorList();
    return Math.round(performance.now() - t);
  });
  const hold = Number(process.env.COVER_PAUSE ?? 200);
  results.pause = await press(1, hold);
  results.pause.scanMs = scanMs;
  console.log(`${hold} ms pause ${label(results.pause)}   [picture ${results.pause.shows} -> ${results.pause.now}, paper ${results.pause.paper}]`);
  console.log(`  the pick's scan on this page, on its own: ${scanMs} ms (the press above reuses it)`);
  await win.waitForTimeout(1500);
}

if (errors.length) console.log('errors:', errors.join(' | '));
fs.writeFileSync(path.join(os.tmpdir(), 'inkleaf-cover.json'), JSON.stringify(results, null, 1));
await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
await win.waitForTimeout(200);
await app.close();
