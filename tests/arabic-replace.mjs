// SPDX-License-Identifier: GPL-3.0-or-later
// Replacing a word in an Arabic line, or typing new Arabic text, and saving:
// the file's own text layer has to say what the page shows, letter for letter.
// إيجار keeps its hamza, شقة keeps its ش (which shares a dotless body with س,
// so the two reach the same glyph), and a lam-alef stays a lam and an alef.
// The English line and the drawing on the page are left exactly as they were.
//
// Every check here is made on the saved file, not on what the app shows: the
// text layer is read back with pdftotext and with pdf.js, and the page is
// rendered to compare the parts that were not edited.
//
//   node scripts/build.mjs && xvfb-run -a node tests/arabic-replace.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ARABIC, ENGLISH } from './fixtures-src/arabic-fold.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/arabic-fold.pdf');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arabic-replace-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** Left-to-right and right-to-left marks, which a reader's own layout doesn't show. */
const unmark = (text) => text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

/** The text a file's own text layer holds, line by line, top to bottom. */
function popplerLines(file) {
  const text = execFileSync('pdftotext', ['-enc', 'UTF-8', file, '-'], { encoding: 'utf8' });
  return unmark(text).split('\n').map((line) => line.trim()).filter(Boolean);
}

/** The same, read by pdf.js, the way the app itself reads a PDF. */
async function pdfjsLines(file) {
  const doc = await getDocument({
    data: new Uint8Array(fs.readFileSync(file)),
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    standardFontDataUrl: path.join(root, 'node_modules/pdfjs-dist/standard_fonts/'),
  }).promise;
  const page = await doc.getPage(1);
  const content = await page.getTextContent();
  // pdf.js hands back one item per word and leaves the space between two words
  // as an empty item at the gap, so the words are put back together from where
  // they sit on the line, the way poppler reads them: a gap wider than a fifth
  // of the letter size is a space.
  const rows = new Map();
  for (const item of content.items) {
    if (!('str' in item)) continue;
    const y = Math.round(item.transform[5]);
    const list = rows.get(y) ?? [];
    list.push({ str: item.str, x: item.transform[4], width: item.width ?? 0, size: Math.abs(item.transform[3] || item.height || 12) });
    rows.set(y, list);
  }
  const ordered = [...rows.entries()].sort((a, b) => b[0] - a[0]);
  return ordered.map(([, list]) => {
    const seen = list.filter((it) => it.str);
    const rtl = seen.some((it) => /[\u0590-\u08FF]/.test(it.str));
    seen.sort((a, b) => (rtl ? b.x - a.x : a.x - b.x));
    let text = '';
    for (let i = 0; i < seen.length; i++) {
      text += seen[i].str;
      const next = seen[i + 1];
      if (!next) continue;
      // the space the file carries sits in the gap between the two words
      const gap = rtl ? seen[i].x - (next.x + next.width) : next.x - (seen[i].x + seen[i].width);
      if (gap > seen[i].size * 0.15) text += ' ';
    }
    return unmark(text).trim();
  });
}

/** One part of a page, rendered grey, as the pixels a viewer would show. */
function render(file, [x, y, w, h]) {
  const at = (points) => Math.round((points * 300) / 72);
  const pgm = execFileSync('pdftoppm', [
    '-r', '300', '-gray', '-f', '1', '-l', '1',
    '-x', String(at(x)), '-y', String(at(842 - y - h)), '-W', String(at(w)), '-H', String(at(h)),
    file,
  ], { maxBuffer: 1 << 26 });
  // a PGM header ("P5\n<width> <height>\n255\n") in front of the pixels
  const header = /^P5\s+\d+\s+\d+\s+\d+\s/.exec(pgm.toString('latin1', 0, 32));
  return pgm.subarray(header[0].length);
}

// --- the app ----------------------------------------------------------------------
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arabic-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

/** Opens the fixture again, as a file that has never been edited. */
async function open(name) {
  const data = fs.readFileSync(fixture).toString('base64');
  await win.evaluate(async ([b64, name]) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await window.__inkleaf.openFile({ path: null, name, data: bytes });
  }, [data, name]);
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.waitForTimeout(800);
}

/** Find, replace, through the bar the way a person does it. */
async function replace(find, withText) {
  await win.evaluate(() => window.__inkleaf.run('find'));
  await win.waitForSelector('.find-input', { timeout: 8000 });
  await win.fill('.find-input', find);
  await win.waitForTimeout(700);
  const count = (await win.textContent('.find-count')) ?? '';
  if (!/\d/.test(count)) return count;
  if (await win.evaluate(() => document.querySelector('.find-replace')?.hidden ?? true)) {
    await win.click('.find-bar .find-btn[title="Replace"]');
    await win.waitForTimeout(250);
  }
  await win.fill('.find-replace-input', withText);
  await win.click('.find-replace .find-action');
  await win.waitForTimeout(1000);
  return count;
}

/** Saves the open file and hands back the path of what was written. */
async function save(name) {
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const file = path.join(work, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

const start = {
  arabic: render(fixture, [70, 700, 340, 26]),
  english: render(fixture, [70, 656, 340, 26]),
  drawing: render(fixture, [70, 510, 260, 80]),
};

// --- 1. a word replaced with itself: every letter stays -------------------------
console.log('\nA word replaced with itself');
await open('self.pdf');
const found = await replace('إيجار', 'إيجار');
check('Find finds the word', /\d/.test(found), found);
const self = await save('self.pdf');
const selfText = popplerLines(self);
check('the saved line reads as the page does', selfText[0] === ARABIC, JSON.stringify(selfText));
check('the hamza of إيجار is still U+0625', selfText[0]?.includes('\u0625'), JSON.stringify(selfText[0]));
check('and شقة is still written with ش, not س', selfText[0]?.includes('\u0634\u0642\u0629'), JSON.stringify(selfText[0]));
const selfPdfjs = await pdfjsLines(self);
check('pdf.js reads the line the same way', selfPdfjs[0] === ARABIC, JSON.stringify(selfPdfjs));
check('and pdf.js has no ش missing either', selfPdfjs[0]?.includes('\u0634\u0642\u0629'), JSON.stringify(selfPdfjs[0]));

// --- 2. a word replaced with another -------------------------------------------
console.log('\nA word replaced with another');
await open('other.pdf');
await replace('إيجار', 'عقار');
const other = await save('other.pdf');
const otherText = popplerLines(other);
check('the saved line reads as the page does', otherText[0] === 'عقد عقار شقة سكنية', JSON.stringify(otherText));
const otherPdfjs = await pdfjsLines(other);
check('pdf.js reads the line the same way', otherPdfjs[0] === 'عقد عقار شقة سكنية', JSON.stringify(otherPdfjs));

// --- 3. a replacement that brings a lam-alef in --------------------------------
console.log('\nA replacement with a lam-alef in it');
await open('lam.pdf');
await replace('إيجار', 'لا إيجار');
const lam = await save('lam.pdf');
const lamText = popplerLines(lam);
check('the lam-alef reads lam then alef', lamText[0] === 'عقد لا إيجار شقة سكنية', JSON.stringify(lamText));
const lamPdfjs = await pdfjsLines(lam);
check('pdf.js reads it the same way', lamPdfjs[0] === 'عقد لا إيجار شقة سكنية', JSON.stringify(lamPdfjs));

// --- 4. new Arabic text typed with the Add text tool ---------------------------
console.log('\nArabic typed with the Add text tool');
await open('typed.pdf');
const spot = await win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, 120, 400);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
});
await win.click('[data-tool="text"]');
// a box dragged wide enough for the line: a click makes a narrow one, and a
// line that wraps is the box's width, not the words
await win.mouse.move(spot.x, spot.y);
await win.mouse.down();
await win.mouse.move(spot.x + 380, spot.y + 40, { steps: 8 });
await win.mouse.up();
await win.waitForTimeout(400);
const editorOpen = await win.$('.text-editor');
if (!editorOpen) {
  await win.mouse.click(spot.x, spot.y);
}
await win.waitForSelector('.text-editor', { timeout: 8000 });
await win.fill('.text-editor', 'لا إلغاء قبل نهاية المدة');
await win.keyboard.press('Escape');
await win.waitForTimeout(800);
const typed = await save('typed.pdf');
const typedText = popplerLines(typed);
// the box the words went into wraps them, so the line is read across the lines it made
check('the typed line reads as the page does', typedText.join(' ').includes('لا إلغاء قبل نهاية المدة'), JSON.stringify(typedText));
check('its lam-alef, hamza and ة all came through', typedText.some((l) => l.includes('\u0644\u0627') && l.includes('\u0621') && l.includes('\u0629')), JSON.stringify(typedText));
const typedPdfjs = await pdfjsLines(typed);
check('pdf.js reads the typed line the same way', typedPdfjs.join(' ').includes('لا إلغاء قبل نهاية المدة'), JSON.stringify(typedPdfjs));

// --- 5. a line that mixes Arabic and Latin -------------------------------------
console.log('\nArabic and Latin in one line');
await open('mixed.pdf');
const mixedSpot = await win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, 120, 460);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
});
await win.click('[data-tool="text"]');
await win.mouse.click(mixedSpot.x, mixedSpot.y);
await win.waitForSelector('.text-editor', { timeout: 8000 });
await win.fill('.text-editor', 'Invoice فاتورة 42');
await win.keyboard.press('Escape');
await win.waitForTimeout(800);
const mixed = await save('mixed.pdf');
const mixedText = popplerLines(mixed);
check('the Latin and the Arabic are both there', mixedText.some((l) => l.includes('Invoice') && l.includes('فاتورة') && l.includes('42')), JSON.stringify(mixedText));
const mixedPdfjs = await pdfjsLines(mixed);
check('pdf.js reads both of them too', mixedPdfjs.some((l) => l.includes('Invoice') && l.includes('فاتورة')), JSON.stringify(mixedPdfjs));

// --- 6. the English line and the drawing are untouched -------------------------
console.log('\nWhat was not edited');
check('the English line is still in the text layer', selfText.includes(ENGLISH), JSON.stringify(selfText));
check('and pdf.js still reads it', selfPdfjs.includes(ENGLISH), JSON.stringify(selfPdfjs));
check('the English line renders exactly as it did', render(self, [70, 656, 340, 26]).equals(start.english));
check('the drawing renders exactly as it did', render(self, [70, 510, 260, 80]).equals(start.drawing));
check('and after a word was replaced with another', render(other, [70, 510, 260, 80]).equals(start.drawing));
check('the Arabic line is still drawn on the page', !render(self, [70, 700, 340, 26]).equals(Buffer.alloc(render(self, [70, 700, 340, 26]).length, 0xff)));

// the page as it now stands, for the eye
const shot = await win.evaluate(() => {
  const page = document.querySelector('.page');
  const canvases = [...page.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0);
  if (!canvases.length) return null;
  const out = document.createElement('canvas');
  out.width = Math.max(...canvases.map((c) => c.width));
  out.height = Math.max(...canvases.map((c) => c.height));
  const ctx = out.getContext('2d');
  for (const c of canvases) ctx.drawImage(c, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
});
if (shot) fs.writeFileSync('/downloads/arabic-replace-after.png', Buffer.from(shot.split(',')[1], 'base64'));

check('the page raised no errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));
console.log(`\nSaved files are in ${work}`);
console.log(failures ? `${failures} failed` : 'All good.');
process.exit(failures ? 1 : 0);
