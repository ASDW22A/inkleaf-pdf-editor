// SPDX-License-Identifier: GPL-3.0-or-later
// A wrapped Arabic line must save its text. The box is created and the
// annotation is there after Escape, but the file comes back with no Arabic in
// it at all: the line is on the page and unreadable in the file.
//
// This is its own defect, apart from reading order, and it is the one that
// bites first with real prose, which wraps.
//
// The words of a right-to-left line are drawn from the right, and the content
// stream was written in the order they are painted, so the page's own text ran
// left to right across the line: "بين سكنية شقة إيجار" for a line that reads
// "إيجار شقة سكنية بين".
//
// A wrapped line that saves no text at all is a separate defect, tested in
// tests/wrapped-line-saves-text.mjs.
//
// One line per file: a second text box in the same window is a different story
// (the Add text tool has to be armed again), and what is being tested is what
// the save writes, not how boxes are added.
//
//   node scripts/build.mjs && xvfb-run -a node tests/saved-text-order.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-save-order-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

async function blank(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('Rent agreement', { x: 60, y: 780, size: 18, font, color: rgb(0, 0, 0) });
  fs.writeFileSync(file, await pdf.save());
}

/** Opens the file, types one line into a text box at the top of the page, saves, closes. */
async function saveLine(file, text) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1100, height: 760 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
  await win.waitForTimeout(1100);
  const pageBox = await win.locator('.page').first().boundingBox();
  await win.mouse.dblclick(pageBox.x + pageBox.width * 0.25, pageBox.y + pageBox.height * 0.2);
  await win.waitForSelector('.text-editor', { timeout: 8000 });
  await win.keyboard.insertText(text);
  await win.waitForTimeout(500);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(500);
  await win.keyboard.press('Control+s');
  await win.waitForTimeout(1800);
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
  return errors;
}

// poppler wraps every right-to-left stretch in bidi embedding marks; they are
// not letters and not part of what the file says
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const read = (file) => execFileSync('pdftotext', ['-raw', file, '-']).toString().replace(BIDI, '').replace(/\s+/g, ' ').trim();


const typed = 'إيجار شقة سكنية بين الطرفين في القاهرة الكبرى والمحافظات';
const file = path.join(out, 'wrapped-line.pdf');
await blank(file);
const errors = await saveLine(file, typed);
const says = read(file);
const letters = [...says].filter((c) => /[\p{Script=Arabic}]/u.test(c)).length;
console.log(`  · the file says: ${says.slice(0, 120)}`);
check('a wrapped Arabic line saves its text', letters >= 10, `${letters} Arabic letters in the file`);
check('a wrapped Arabic line is stored in reading order', says.includes('إيجار شقة سكنية'), says.slice(0, 160));
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
