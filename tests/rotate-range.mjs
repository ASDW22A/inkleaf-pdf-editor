// SPDX-License-Identifier: GPL-3.0-or-later
// The Rotate PDF window turns the pages it says it will turn: a typed range
// like 1-3, 7 turns exactly those four pages, and odd pages turn the odd ones.
//
//   node scripts/build.mjs && xvfb-run -a node tests/rotate-range.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-rotate-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const PAGES = 10;
const file = path.join(out, 'ten.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < PAGES; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 760, size: 16, font, color: rgb(0, 0, 0) });
  }
  fs.writeFileSync(file, await pdf.save());
}

const profile = fs.mkdtempSync(path.join(out, 'profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
await win.waitForTimeout(1200);

const rotations = () => win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => p.rotation ?? 0));

/** Opens the window, picks a mode (and a range), and presses Rotate. */
const rotate = async ({ mode, text, subset }) => {
  await win.evaluate(() => { void window.__inkleaf.run('rotate-pages'); });
  await win.waitForSelector('.page-range-field', { timeout: 5000 });
  await win.click(`input[type="radio"][value="${mode}"]`);
  if (text !== undefined) {
    await win.fill('.page-range-field', text);
    await win.waitForTimeout(250);
  }
  if (subset) await win.selectOption('.page-range-subset', subset);
  await win.waitForTimeout(200);
  await win.click('.modal button:has-text("Rotate")');
  await win.waitForTimeout(600);
};

const before = await rotations();
await rotate({ mode: 'range', text: '1-3, 7' });
const afterRange = await rotations();
const turned = afterRange.map((r, i) => (r !== before[i] ? i + 1 : 0)).filter(Boolean);
check('a typed range turns exactly the pages it names', turned.join(',') === '1,2,3,7', turned.join(','));

await rotate({ mode: 'all', subset: 'odd' });
const afterOdd = await rotations();
const turnedOdd = afterOdd.map((r, i) => (r !== afterRange[i] ? i + 1 : 0)).filter(Boolean);
check('odd pages only turns the odd pages', turnedOdd.join(',') === '1,3,5,7,9', turnedOdd.join(','));
check('and the even pages are where they were', afterOdd[1] === afterRange[1] && afterOdd[9] === afterRange[9], JSON.stringify(afterOdd));
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
