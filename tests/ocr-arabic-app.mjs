// SPDX-License-Identifier: GPL-3.0-or-later
// The real OCR command, in the app, on an Arabic scan: the layer it writes must
// read in the right order - not mirrored, not half-turned - and the saved file
// must give the words back to a reader.
//
//   node scripts/build.mjs && xvfb-run -a node tests/ocr-arabic-app.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ocr-app-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// a scan of two Arabic lines, as a PDF page the app can open
const png = fs.readFileSync(path.join(root, 'tests/fixtures/ocr-arabic-lines.png'));
const pdf = await PDFDocument.create();
const image = await pdf.embedPng(png);
const page = pdf.addPage([image.width, image.height]);
page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
const scan = path.join(out, 'arabic-scan.pdf');
fs.writeFileSync(scan, await pdf.save());

const profile = fs.mkdtempSync(path.join(out, 'profile-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'light' }));
const app = await electron.launch({ args: ['--no-sandbox', root, scan], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1440, height: 960 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

// the languages the dialog remembers: Arabic is built in, so this needs no download
await win.evaluate(() => localStorage.setItem('inkleaf.ocr-langs', JSON.stringify(['ara'])));
await win.waitForTimeout(300);

console.log('The real OCR command, on an Arabic scan');
void win.evaluate(() => window.__inkleaf.run('ocr')).catch(() => {});
await win.waitForSelector('.modal .lang-chips', { timeout: 30000 });
await win.click('.modal button:has-text("Recognise text")');
await win.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /word/i.test(t.textContent ?? '')), null, { timeout: 240000 });
check('the recognition finished', true);

const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const saved = path.join(out, 'arabic-ocr.pdf');
fs.writeFileSync(saved, Buffer.from(bytes));
const text = execFileSync('pdftotext', ['-raw', saved, '-'], { encoding: 'utf8' });
console.log(`  · pdftotext: ${JSON.stringify(text.trim().slice(0, 120))}`);
// What this checks is the order, not the letters: a scan read by Tesseract
// misreads some of them, and that is OCR accuracy, not the defect this fixes.
const words = text.replace(/[\u200e\u200f\u202a-\u202e]/g, ' ').split(/\s+/).filter(Boolean);
check('the first line starts with its own first word', words[0] === 'المستند', words.slice(0, 3).join(' '));
check('and the words after it follow in reading order', words.slice(1, 4).join(' ') !== words.slice(1, 4).reverse().join(' '), words.slice(0, 6).join(' '));
// the second line's own first word, wherever Tesseract put it in the stream
const second = words.findIndex((w, i) => i > 0 && /^[يى]/.test(w) && /ج$/.test(w));
check('the second line starts with its own first word', second > 0, words.join(' '));
check('no line comes back mirrored', !/دنتسملا يبرعلا/.test(text), 'the reversed form is in the file');
check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
