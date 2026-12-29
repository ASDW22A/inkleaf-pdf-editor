// SPDX-License-Identifier: GPL-3.0-or-later
// Arabic typed into text boxes and saved: the text layer has to say what was
// typed. One word per box, one box per line, so each line of the saved file
// can be compared with the word that went in.
//
//   node scripts/build.mjs && xvfb-run -a node tests/arabic-textlayer.mjs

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
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arabic-textlayer-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// a blank page to type on: nothing of the document's own to confuse the read
const blank = await PDFDocument.create();
blank.addPage([595, 842]);
const blankBytes = await blank.save();

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arabic-textlayer-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

async function open() {
  await win.evaluate(async (b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await window.__inkleaf.openFile({ path: null, name: 'blank.pdf', data: bytes });
  }, Buffer.from(blankBytes).toString('base64'));
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.waitForTimeout(500);
}

/** Types one box per word, each on a line of its own, and saves. */
async function save(words) {
  await win.evaluate((words) => {
    const doc = window.__inkleaf.getDoc();
    const page = doc.pages[0];
    words.forEach((text, i) => doc.addAnnot(page.id, {
      id: `t${i}`, type: 'text', x: 60, y: 800 - i * 26, angle: 0, text, size: 16, font: 'sans', bold: false, italic: false, color: '#111111',
    }));
    doc.commit();
  }, words);
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const file = path.join(work, `tl-${Date.now()}.pdf`);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

const clean = (s) => s.replace(/[\u202a-\u202e\u200e\u200f]/g, '').trim();
const poppler = (file) => execFileSync('pdftotext', ['-enc', 'UTF-8', file, '-'], { encoding: 'utf8' })
  .split('\n').map(clean).filter(Boolean);

const WORDS = [
  // the audit's own string
  'نص عربي جديد',
  // ن in the three positions
  'نور', 'منزل', 'لسان',
  // the letters that share the ن body: ب ت ث ي
  'بيت', 'توت', 'ثوم', 'يد', 'نادي',
  // both orders in one box, so neither can borrow the other's code
  'نص بيت', 'بيت نص', 'نور تمر',
  // ه
  'هاتف', 'شهر', 'وجه',
  // lam-alef
  'لا', 'سلام', 'لأ', 'لإ', 'لآ',
  // the other shared bodies
  'سفر', 'شمس', 'جمل', 'حجر', 'خبز', 'درس', 'ذهب', 'رجل', 'زهر',
  'صبر', 'ضوء', 'طير', 'ظهر', 'عين', 'غنم', 'قلم', 'فنجان', 'كتاب', 'لبن', 'ماء', 'ورد',
  // one box holding a whole sentence of several words
  'عقد إيجار شقة سكنية رقم ١٢٣',
];

console.log('Arabic typed into a box and saved: what the file says');
// one page holds about twenty-five boxes; each page is its own file
const lines = [];
const files = [];
for (let i = 0; i < WORDS.length; i += 25) {
  await open();
  const file = await save(WORDS.slice(i, i + 25));
  files.push(file);
  lines.push(...poppler(file));
}
const missing = WORDS.filter((w) => !lines.some((l) => l.includes(w)));
check(`${WORDS.length} words read back as typed`, missing.length === 0, `wrong or missing: ${JSON.stringify(missing)}\n      read back: ${JSON.stringify(lines)}`);

check('no page errors', errors.length === 0, errors.join(', '));
await closeApp(app);
console.log(`\nsaved files: ${files.join(' ')}`);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
