import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'jump-prof-'));
const PAGES = 520;
const file = path.join(out, 'long.pdf');
{
  const src = await PDFDocument.load(fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf')));
  const pdf = await PDFDocument.create();
  const [first] = await pdf.copyPages(src, [0]);
  for (let i = 0; i < PAGES; i++) pdf.addPage(first);
  fs.writeFileSync(file, await pdf.save());
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jump-prof-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.waitForTimeout(1500);
const got = await win.evaluate(async () => {
  const { getDoc, viewer } = window.__inkleaf;
  const doc = getDoc();
  const id = doc.pages[259].id;
  const t = {};
  const marks = () => ({ views: viewer.views.size, pages: document.querySelectorAll('.page').length, canvases: document.querySelectorAll('.page canvas').length });
  t.before = marks();
  const log = [];
  const ps = viewer.paintSharp.bind(viewer);
  viewer.paintSharp = async (v) => { const a = performance.now(); const r = await ps(v); log.push({ what: 'sharp', index: v.ref.index, ms: Math.round(performance.now() - a) }); return r; };
  const t0 = performance.now();
  viewer.scrollToPage(id);
  t.scrollSync = Math.round(performance.now() - t0);
  await new Promise((r) => requestAnimationFrame(r));
  t.afterOneFrame = Math.round(performance.now() - t0);
  t.afterOneFrameMarks = marks();
  // until the page is sharp
  const gaps = [];
  let last = performance.now();
  const sharp = await new Promise((done) => {
    const tick = () => {
      const now = performance.now();
      gaps.push(Math.round(now - last));
      last = now;
      const v = viewer.views.get(id);
      const r = v?.el?.getBoundingClientRect();
      if (v && v.renderedKey && r && r.bottom > 0 && r.top < innerHeight) return done(Math.round(now - t0));
      if (now - t0 > 8000) return done(-1);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  t.sharp = sharp;
  t.log = log.slice(0, 12);
  t.logCount = log.length;
  t.logTotal = log.reduce((a, b) => a + b.ms, 0);
  t.frames = gaps.length;
  t.maxGap = Math.max(...gaps);
  t.bigGaps = gaps.filter((g) => g > 40).slice(0, 8);
  // what a forced layout costs right after the jump
  const tl = performance.now();
  void document.body.offsetHeight;
  t.layout = Math.round(performance.now() - tl);
  t.after = marks();
  // a second jump back to the first page, for the fixed cost
  const id0 = doc.pages[0].id;
  const t1 = performance.now();
  viewer.scrollToPage(id0);
  t.backSync = Math.round(performance.now() - t1);
  const back = await new Promise((done) => {
    const tick = () => {
      const v = viewer.views.get(id0);
      const r = v?.el?.getBoundingClientRect();
      if (v && v.renderedKey && r && r.bottom > 0 && r.top < innerHeight) return done(Math.round(performance.now() - t1));
      if (performance.now() - t1 > 8000) return done(-1);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  t.back = back;
  t.final = marks();
  return t;
});
console.log(JSON.stringify(got, null, 2));
await app.close().catch(() => {});
process.exit(0);
