// SPDX-License-Identifier: GPL-3.0-or-later
// Jumping to a far page, measured: how long from asking for page 260 of 520
// (and page 520) until that page is on screen sharp. The row this answers is
// "jump to a far page": the number is what says whether it is done.
//
//   node scripts/build.mjs && xvfb-run -a node tests/far-jump.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-farjump-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

// 520 pages, each with a line on it so the page is not blank to draw
const PAGES = 520;
const file = path.join(out, 'long.pdf');
{
  const src = await PDFDocument.load(fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf')));
  const pdf = await PDFDocument.create();
  const [first] = await pdf.copyPages(src, [0]);
  for (let i = 0; i < PAGES; i++) pdf.addPage(first);
  fs.writeFileSync(file, await pdf.save());
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-farjump-profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.waitForTimeout(1200);

console.log(`jumping to a far page, on ${PAGES} pages`);

/** The time from asking for a page to that page being sharp on screen. */
const jump = (index) => win.evaluate(async (index) => {
  const { getDoc, viewer } = window.__inkleaf;
  const doc = getDoc();
  const id = doc.pages[index].id;
  const t0 = performance.now();
  viewer.scrollToPage(id);
  // the page is there when it is on screen and sharp: a page drawn before the
  // jump counts as sharp, which is the point of a page that is put back
  const until = (ms) => new Promise((done) => {
    const tick = () => {
      const v = viewer.views.get(id);
      const r = v?.el?.getBoundingClientRect();
      const onScreen = !!r && r.bottom > 0 && r.top < window.innerHeight;
      if (v && v.renderedKey && onScreen) return done(Math.round(performance.now() - t0));
      if (performance.now() - t0 > ms) return done(-1);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const sharp = await until(8000);
  // and how long the pages beside it take to be sharp as well
  const around = await new Promise((done) => {
    const t = performance.now();
    const tick = () => {
      const ids = doc.pages.slice(Math.max(0, index - 1), index + 2).map((p) => p.id);
      const ready = ids.every((pid) => { const v = viewer.views.get(pid); return v && v.renderedKey; });
      if (ready || performance.now() - t > 8000) return done(Math.round(performance.now() - t));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return { sharp, around: sharp + around };
}, index);

const mid = await jump(259);
note('page 260 of 520', `${mid.sharp}ms to that page sharp, ${mid.around}ms to the pages beside it`);
// 600ms is a bound the runner can hold: measured 55-153ms here after the far
// jump was made to arrive instead of glide, and 1446-1570ms before it
check('a jump to the middle of a long file lands sharp', mid.sharp > 0 && mid.sharp < 600, `${mid.sharp}ms`);

const far = await jump(PAGES - 1);
note('page 520 of 520', `${far.sharp}ms to that page sharp, ${far.around}ms to the pages beside it`);
check('a jump to the last page lands sharp', far.sharp > 0 && far.sharp < 600, `${far.sharp}ms`);

const back = await jump(0);
note('and back to page 1', `${back.sharp}ms to that page sharp, ${back.around}ms to the pages beside it`);
check('and a jump back to the first page lands sharp', back.sharp > 0 && back.sharp < 600, `${back.sharp}ms`);

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
await app.close().catch(() => {});
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
