// SPDX-License-Identifier: GPL-3.0-or-later
// The Add text box grows with the words as they are typed: away from the edge
// the click put it on - English to the right, Arabic to the left - and past the
// page's edge it wraps there rather than carrying the words off the page. The
// words that were typed are what a reader finds in the saved file, which is the
// half the earlier attempt failed on.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-grows.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-grows-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// a blank A4 page, so the only text on it is the box being typed into
// A step that hangs is worse than one that fails: say where it is, and give
// up after five minutes so CI reports a red step instead of waiting forever.
const began = Date.now();
const phase = (name) => console.log(`  … ${name} (${Math.round((Date.now() - began) / 1000)}s)`);
setTimeout(() => {
  console.log('  ✗ the test hung: the last phase above is where it stopped');
  process.exit(1);
}, 300000).unref?.();

const file = path.join(out, 'blank.pdf');
{
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]);
  fs.writeFileSync(file, await pdf.save());
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-grows-profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
phase('the app is launched');
const win = await app.firstWindow();
phase('a window is open');
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 25000 });
await win.waitForTimeout(700);
phase('the viewer is up');

const boxes = () => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return d.annots(d.pages[0].id).filter((a) => a.type === 'text').map((a) => ({ id: a.id, x: a.x, wrap: a.wrap, text: a.text, align: a.align }));
});
const span = async (id) => win.evaluate((id) => {
  const d = window.__inkleaf.getDoc();
  const a = d.annots(d.pages[0].id).find((x) => x.id === id);
  const e = window.__inkleaf.debug.textEnds(a);
  const xs = [e.start[0], e.end[0]];
  return { left: Math.min(...xs), right: Math.max(...xs) };
}, id);

const page = await win.locator('.page').first().boundingBox();
phase('the page is measured');

console.log('the Add text box grows with the words');

// --- English: the left edge stays, the right one moves out -------------------
await win.mouse.dblclick(page.x + page.width * 0.25, page.y + page.height * 0.2);
check('double-clicking the page opens a text box', await win.waitForSelector('.text-editor', { timeout: 3000 }).then(() => true).catch(() => false));
await win.keyboard.type('Rent');
await win.waitForTimeout(150);
let [english] = await boxes();
const beforeEn = await span(english.id);
await win.keyboard.type(' for the flat');
await win.waitForTimeout(150);
[english] = await boxes();
const afterEn = await span(english.id);
check('an English box widens to the right as the words are typed',
  afterEn.right - beforeEn.right > 20 && Math.abs(afterEn.left - beforeEn.left) <= 1,
  JSON.stringify({ beforeEn, afterEn }));
check('and it has not wrapped: the words are on one line', !english.wrap, `wrap ${english.wrap}`);
await win.keyboard.press('Escape');
await win.waitForTimeout(200);

phase('English typed');
// --- Arabic: the right edge stays, the left one moves out --------------------
await win.mouse.dblclick(page.x + page.width * 0.55, page.y + page.height * 0.4);
await win.waitForSelector('.text-editor', { timeout: 3000 });
await win.keyboard.type('عقد');
await win.waitForTimeout(200);
let [arabic] = (await boxes()).filter((b) => b.id !== english.id);
const beforeAr = await span(arabic.id);
await win.keyboard.type(' إيجار شقة سكنية بين الطرفين');
await win.waitForTimeout(200);
[arabic] = (await boxes()).filter((b) => b.id !== english.id);
const afterAr = await span(arabic.id);
check('an Arabic box widens to the left as the words are typed',
  beforeAr.left - afterAr.left > 20 && Math.abs(afterAr.right - beforeAr.right) <= 2,
  JSON.stringify({ beforeAr, afterAr }));
check('and it too has not wrapped yet', !arabic.wrap, `wrap ${arabic.wrap}`);

// --- past the page's edge it wraps there instead of running off --------------
await win.keyboard.type(' '.repeat(1) + 'هذا العقد حرر في مدينة القاهرة بين الطرفين وهما في كامل الأهلية');
await win.waitForTimeout(300);
[arabic] = (await boxes()).filter((b) => b.id !== english.id);
const pageBox = await win.evaluate(() => { const d = window.__inkleaf.getDoc(); return d.viewBox(d.pages[0]); });
check('typing past the page edge wraps the box there', arabic.wrap > 0, `wrap ${arabic.wrap}`);
check('and the box stays inside the page', arabic.x >= pageBox.x - 1 && arabic.x + (arabic.wrap || 0) <= pageBox.x + pageBox.w + 1,
  JSON.stringify({ x: arabic.x, wrap: arabic.wrap, page: pageBox }));
await win.keyboard.press('Escape');
await win.waitForTimeout(300);

// --- what a reader finds in the saved file ----------------------------------
phase('Arabic typed');
const saved = path.join(out, 'typed.pdf');
const bytes = await win.evaluate(async () => {
  const { exportPdf, getDoc } = window.__inkleaf;
  const { bytes } = await exportPdf(getDoc());
  return Array.from(bytes);
});
fs.writeFileSync(saved, Buffer.from(bytes));
const text = execFileSync('pdftotext', ['-raw', saved, '-']).toString();
check('the saved file says the English words', /Rent\s+for\s+the\s+flat/.test(text), text.slice(0, 120));
const arabicWords = ['إيجار', 'شقة', 'القاهرة', 'الطرفين'];
const missing = arabicWords.filter((w) => !text.includes(w));
check('and the Arabic words are there to be read, not just drawn', missing.length === 0, `missing ${missing.join(', ')} in ${text.slice(0, 200)}`);

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
// the window has to be let go of, but a quit that never comes must not turn a
// green run red: the checks are all in, so wait a little and leave.
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
