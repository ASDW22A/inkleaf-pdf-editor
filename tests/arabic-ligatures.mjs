// SPDX-License-Identifier: GPL-3.0-or-later
// The sequences that reach one glyph from more than one letter, typed into an
// Arabic line and saved: each has to come back out of the file as the letters
// that went in, through both readers.
//
// One case passes and the class does not, which is why this is a table. A
// lam-alef can be drawn as one glyph that stands for four different pairs
// (لا لأ لإ لآ), and ش shares its dotless body with س - so a fix for one of
// these can silently give the other back, and only a table holding both sees it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/arabic-ligatures.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/arabic-fold.pdf');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arabic-lig-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** The first line of the saved page, the way poppler reads it. */
function popplerLine(file) {
  const out = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
  const line = out.split('\n').map((l) => l.replace(/[\u202a-\u202e\u200e\u200f]/g, '').trim()).find((l) => l.includes('عقد'));
  return line ?? out.split('\n')[0];
}

/** The same, read by pdf.js, the way the app reads a PDF. */
async function pdfjsLine(file) {
  const doc = await getDocument({
    data: new Uint8Array(fs.readFileSync(file)),
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    standardFontDataUrl: path.join(root, 'node_modules/pdfjs-dist/standard_fonts/'),
  }).promise;
  const page = await doc.getPage(1);
  const content = await page.getTextContent();
  const rows = new Map();
  for (const item of content.items) {
    if (!('str' in item) || !item.str) continue;
    const y = Math.round(item.transform[5]);
    rows.set(y, (rows.get(y) ?? '') + item.str);
  }
  const first = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, text]) => text)
    .map((t) => t.replace(/[\u202a-\u202e\u200e\u200f]/g, '').trim())
    .find((t) => t.includes('عقد'));
  return first ?? '';
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arabic-lig-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

async function open(name) {
  const data = fs.readFileSync(fixture).toString('base64');
  await win.evaluate(async ([b64, n]) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await window.__inkleaf.openFile({ path: null, name: n, data: bytes });
  }, [data, name]);
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.waitForTimeout(800);
}

async function replace(withText) {
  await win.evaluate(() => window.__inkleaf.run('find'));
  await win.waitForSelector('.find-input', { timeout: 8000 });
  await win.fill('.find-input', 'إيجار');
  await win.waitForTimeout(700);
  if (await win.evaluate(() => document.querySelector('.find-replace')?.hidden ?? true)) {
    await win.click('.find-bar .find-btn[title="Replace"]');
    await win.waitForTimeout(250);
  }
  await win.fill('.find-replace-input', withText);
  await win.click('.find-replace .find-action');
  await win.waitForTimeout(1000);
}

async function save(name) {
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const file = path.join(work, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

// Each row: what is typed, and what the line has to read as. The control rows
// are the ones that were wrong in 3.4.68 (شقة) and an ordinary word that was
// never wrong, so a fix has to move the first without moving either of these.
const ROWS = [
  { typed: 'لا', expect: 'عقد لا شقة سكنية', why: 'lam-alef, plain alef' },
  { typed: 'لأ', expect: 'عقد لأ شقة سكنية', why: 'lam-alef, hamza above' },
  { typed: 'لإ', expect: 'عقد لإ شقة سكنية', why: 'lam-alef, hamza below' },
  { typed: 'لآ', expect: 'عقد لآ شقة سكنية', why: 'lam-alef, madda' },
  { typed: 'لا إيجار', expect: 'عقد لا إيجار شقة سكنية', why: 'a word with a lam-alef inside it' },
  { typed: 'لَا', expect: 'عقد لَا شقة سكنية', why: 'lam-alef with a haraka on it' },
  { typed: 'شقة', expect: 'عقد شقة شقة سكنية', why: 'a word ending in teh marbuta, whose ش shares a body with س' },
  { typed: 'بيت', expect: 'عقد بيت شقة سكنية', why: 'an ordinary word, the control' },
];

console.log('the sequences that reach one glyph from more than one letter');
for (const [i, row] of ROWS.entries()) {
  await open(`lig-${i}.pdf`);
  await replace(row.typed);
  const file = await save(`lig-${i}.pdf`);
  const poppler = popplerLine(file);
  const pdfjs = await pdfjsLine(file);
  check(`${row.why}: poppler reads what was typed`, poppler === row.expect, `${JSON.stringify(poppler)} ≠ ${JSON.stringify(row.expect)}`);
  check(`${row.why}: pdf.js reads the same`, pdfjs === row.expect, `${JSON.stringify(pdfjs)} ≠ ${JSON.stringify(row.expect)}`);
}

check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
console.log(`\nsaved files: ${work}`);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
