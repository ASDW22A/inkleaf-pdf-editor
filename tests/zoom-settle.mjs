// SPDX-License-Identifier: GPL-3.0-or-later
// A zoom burst, measured: four steps 100ms apart - how a person zooms with the
// wheel or repeated Ctrl+= - and how many sharp renders of the page it pays
// for on a 300-page file. A single step is not where the cost is; the burst is.
//
//   node scripts/build.mjs && xvfb-run -a node tests/zoom-settle.mjs
//
// The count is taken from the viewer's own paintSharp, not from the page
// canvas: a re-render at a size the canvas happens to match leaves the width
// alone, so watching the canvas reports one render for every burst and cannot
// see the defect this guards. On main before the settle it was 7 and 6 paints
// for the two bursts; with it, 1 and 0.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-zoom-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
for (let i = 0; i < 300; i++) {
  const page = doc.addPage([595, 842]);
  page.drawText(`Page ${i + 1}`, { x: 60, y: 760, size: 18, font, color: rgb(0, 0, 0) });
}
const file = path.join(work, 'doc.pdf');
fs.writeFileSync(file, await doc.save());

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-zoom-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(1500);

// Count the sharp paints themselves: the page canvas keeps its width when the
// render is made for a size it already has, so the canvas is not the evidence.
await win.evaluate(() => {
  const viewer = window.__inkleaf.viewer;
  const paint = viewer.paintSharp.bind(viewer);
  window.__sharpPaints = 0;
  viewer.paintSharp = (...args) => {
    window.__sharpPaints++;
    return paint(...args);
  };
});

console.log('a four-step zoom burst on 300 pages');

const run = () => win.evaluate(async () => {
  const viewer = window.__inkleaf.viewer;
  window.__sharpPaints = 0;
  const frames = [];
  let running = true;
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    frames.push(now - last);
    last = now;
    if (running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  for (const scale of [0.6, 1.0, 1.6, 2.2]) {
    viewer.setScale(scale);
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 600));
  running = false;
  return { frames: frames.length, over32: frames.filter((f) => f > 32).length, sharpPaints: window.__sharpPaints };
});

const first = await run();
note('a burst of four steps, 100ms apart', `${first.frames} frames, ${first.over32} over 32ms, ${first.sharpPaints} sharp paints`);
// and again, so the numbers are not one lucky pass
const second = await run();
note('the same burst again', `${second.frames} frames, ${second.over32} over 32ms, ${second.sharpPaints} sharp paints`);

check('a burst of zoom steps does not pay for a sharp render at every step',
  first.sharpPaints <= 2 && second.sharpPaints <= 2, `${first.sharpPaints} then ${second.sharpPaints} sharp paints`);
check('and the frames hold up through the burst',
  first.over32 <= 3 && second.over32 <= 3, `${first.over32} then ${second.over32} frames over 32ms`);
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
