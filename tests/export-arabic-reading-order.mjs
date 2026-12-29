// SPDX-License-Identifier: GPL-3.0-or-later
// Convert PDF to Word, Excel and PowerPoint, on an Arabic page: the words come
// out in the order they are read and as letters, not as the joined forms a
// shaped font draws.
//
// A PDF draws a right-to-left line from its last word to its first, and Chrome
// (and Word, and Google Docs) stores each glyph as its presentation form, so
// the file on its own reads ".ﻦﻴﻓﺮﻄﻟا..." - backwards, one glyph at a time.
// The app already puts that right for the text layer and Copy; these exports
// went straight from pdf.js's own order, so a Word file of an Arabic page
// opened reading backwards and no word in it could be found.
//
//   node scripts/build.mjs && xvfb-run -a node tests/export-arabic-reading-order.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const fixture = path.join(root, 'tests/fixtures/chrome-arabic.pdf');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-export-arabic-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, fixture],
  cwd: root,
  env: {
    ...process.env,
    INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-profile-')),
    // a test cannot answer a native save dialog, so the copies land in a folder
    INKLEAF_SAVE_COPY_TO: out,
  },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(500);

/** Converts the open document, and gives back the file the app wrote. */
async function convert(label, extension) {
  void win.evaluate(() => window.__inkleaf.run('convert-from-pdf')).catch(() => {});
  await win.waitForSelector('.modal', { timeout: 15000 });
  await win.click(`.format-card:has-text("${label}")`);
  await win.click('.modal button:has-text("Convert")');
  for (let i = 0; i < 60; i++) {
    await win.waitForTimeout(500);
    const made = fs.readdirSync(out).find((f) => f.endsWith(`.${extension}`));
    if (made) return path.join(out, made);
  }
  return null;
}

const xmlText = async (file, entry) => (await JSZip.loadAsync(fs.readFileSync(file))).file(entry).async('string');
const presentational = /[\uFE70-\uFEFF]/;
const ARABIC_LINE = 'عقد إيجار شقة سكنية بين الطرفين.';
const LATIN_LINE = 'Rent for the flat 2026';

console.log('a page Chrome printed in Arabic, converted');

const docx = await convert('Word', 'docx');
check('the Word file is written', !!docx, out);
if (docx) {
  const document = await xmlText(docx, 'word/document.xml');
  const paragraphs = document.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
  const text = paragraphs.map((p) => (p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, '')).join(''));
  const joined = text.join('\n');
  check('an Arabic line reads in the order it is read, as letters', joined.includes(ARABIC_LINE), JSON.stringify(text.slice(0, 2)));
  check('no joined forms are left in it', !presentational.test(joined), joined.slice(0, 120));
  check('the Latin words on the page are still one phrase', joined.includes(LATIN_LINE), JSON.stringify(joined.split('\n').find((l) => l.includes('Rent')) ?? ''));
  check('an Arabic paragraph is marked right to left', paragraphs.some((p) => p.includes('<w:bidi/>')), paragraphs[0]?.slice(0, 300) ?? '');
  check('and its runs are marked right to left', document.includes('<w:rtl/>'), '');
}

const xlsx = await convert('Excel', 'xlsx');
check('the Excel file is written', !!xlsx, out);
if (xlsx) {
  const strings = await xmlText(xlsx, 'xl/sharedStrings.xml');
  const cells = (strings.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, ''));
  check('a cell holds the Arabic line in reading order, as letters', cells.includes(ARABIC_LINE), JSON.stringify(cells));
  check('no joined forms are left in the cells', !presentational.test(cells.join('')), cells.join(' | ').slice(0, 120));
  check('the sheet is shown right to left, like the page', (await xmlText(xlsx, 'xl/worksheets/sheet1.xml')).includes('rightToLeft="1"'), '');
}

const pptx = await convert('PowerPoint', 'pptx');
check('the PowerPoint file is written', !!pptx, out);
if (pptx) {
  const notes = await xmlText(pptx, 'ppt/notesSlides/notesSlide1.xml');
  const said = (notes.match(/<a:t>([\s\S]*?)<\/a:t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, '')).join('\n');
  check('the page text in the notes reads in reading order, as letters', said.includes(ARABIC_LINE), JSON.stringify(said.slice(0, 160)));
  check('no joined forms are left in the notes', !presentational.test(said), said.slice(0, 120));
}

check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
