// SPDX-License-Identifier: GPL-3.0-or-later
// Drop-to-settled: how long after releasing a dragged picture the page stops
// changing. That is what a drop feels like: the picture is either where it was
// put straight away, or it is still arriving.
//
// Also saves the file after the drag, so two builds can be compared byte for
// byte: the drop is only allowed to get faster, not to write a different file.
//
//   xvfb-run -a node tests/bench/drop.mjs [label]

import { _electron as electron } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const file = process.env.COVER_PDF ?? path.join(root, 'tests', 'fixtures', 'photo.pdf');
const box = (process.env.COVER_BOX ?? '72,300,522,605.4').split(',').map(Number);
const label = process.argv[2] ?? 'run';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-drop-'));

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-drop-prof-')) },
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
await win.waitForFunction(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const first = getDoc() && viewer.views.get(getDoc().pages[0].id);
  return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
}, null, { timeout: 30000 });
await win.waitForTimeout(600);

const result = await win.evaluate(async ([box]) => {
  const { viewer, getDoc, editor } = window.__inkleaf;
  const doc = getDoc();
  const page = doc.pages[0];
  const view = viewer.views.get(page.id);
  const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const rect = view.el.getBoundingClientRect();
  const fire = (type, x, y, buttons = 1) => view.el.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse',
    isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons, clientX: x, clientY: y,
  }));
  const at = (ux, uy) => {
    const [lx, ly] = viewer.toLocal(view, ux, uy);
    return [rect.left + lx, rect.top + ly];
  };

  // press on the picture and drag it 60 pt right and 80 pt up, a frame at a time
  const [px, py] = at(cx, cy);
  fire('pointermove', px - 30, py - 30, 0);
  await new Promise((r) => setTimeout(r, 150));
  fire('pointerdown', px, py);
  for (let i = 1; i <= 8; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    const [mx, my] = at(cx + i * 7.5, cy + i * 10);
    fire('pointermove', mx, my);
  }
  await new Promise((r) => requestAnimationFrame(r));

  // what is on screen where the pointer is, and where the picture used to be
  const [plx, ply] = viewer.toLocal(view, cx + 60, cy + 80);
  const [olx, oly] = viewer.toLocal(view, cx, cy);
  const read = (canvas, lx, ly) => {
    const vp = view.viewport;
    const r = canvas.width / (vp.width || canvas.width || 1);
    const ctx = canvas.getContext('2d');
    const d = ctx.getImageData(Math.round(lx * r), Math.round(ly * r), 1, 1).data;
    return [d[0], d[1], d[2]];
  };
  const layer = view.live ?? view.base;
  const underPointer = read(layer, plx, ply);
  const oldSpot = read(layer, olx, oly);
  const paper = read(view.base, 4, 4);

  // where the mark now is, and the device pixels it covers
  const mark = doc.annots(page.id).find((a) => a.type === 'image');
  const t = view.deviceTransform;
  const corners = [[mark.x, mark.y], [mark.x + mark.w, mark.y], [mark.x + mark.w, mark.y + mark.h], [mark.x, mark.y + mark.h]]
    .map(([ux, uy]) => [t[0] * ux + t[2] * uy + t[4], t[1] * ux + t[3] * uy + t[5]]);
  const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
  const mid = [Math.round((Math.min(...xs) + Math.max(...xs)) / 2), Math.round((Math.min(...ys) + Math.max(...ys)) / 2)];

  // the drop, and then watch the pixels where the picture now is
  const released = performance.now();
  const [ux, uy] = at(cx + 60, cy + 80);
  fire('pointerup', ux, uy, 0);
  const sample = () => {
    const c = view.base.getContext('2d', { alpha: false });
    const d = c.getImageData(mid[0] - 8, mid[1] - 8, 16, 16).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 1] * 7 + d[i + 2] * 13) | 0;
    return h;
  };
  let last = sample(), steady = 0, settled = null, changes = 0;
  let projectionAt = null, clearedAt = null, cutOutAt = null;
  for (let i = 0; i < 240 && settled === null; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = performance.now();
    const h = sample();
    if (h !== last) { changes++; last = h; steady = 0; } else steady++;
    if (projectionAt === null && doc.projectionFor(page.src)) projectionAt = Math.round(now - released);
    if (clearedAt === null && !view.hidden) clearedAt = Math.round(now - released);
    if (cutOutAt === null && !doc.images.has(mark.asset)) cutOutAt = Math.round(now - released);
    // settled: the picture's pixels have not moved for six frames
    if (steady >= 6) settled = Math.round(now - released);
  }
  return {
    underPointer, oldSpot, paper, settled, changes, projectionAt, clearedAt, cutOutAt,
    hidden: !!view.hidden, cutOut: doc.images.has(mark.asset),
    box: { x: mark.x, y: mark.y, w: mark.w, h: mark.h },
  };
}, [box]);

const bytes = await win.evaluate(async () => {
  const { exportPdf, getDoc } = window.__inkleaf;
  const { bytes } = await exportPdf(getDoc());
  return Array.from(bytes);
});
const saved = path.join(out, `drop-${label}.pdf`);
fs.writeFileSync(saved, Buffer.from(bytes));
const sha = crypto.createHash('sha256').update(fs.readFileSync(saved)).digest('hex');

console.log(`  during the drag: under the pointer ${JSON.stringify(result.underPointer)}, old spot ${JSON.stringify(result.oldSpot)}, paper ${JSON.stringify(result.paper)}`);
console.log(`drop-to-settled ${String(result.settled).padStart(4)} ms  |  ${result.changes} visible change(s)  |  page redrawn with it at ${result.projectionAt} ms, cover cleared ${result.clearedAt}, cut-out gone ${result.cutOutAt}`);
console.log(`  saved ${saved}  sha256 ${sha}  ${fs.statSync(saved).size} bytes`);
if (errors.length) console.log('  errors:', errors.join(' | '));
await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
await win.waitForTimeout(200);
await app.close();
