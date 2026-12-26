// SPDX-License-Identifier: GPL-3.0-or-later
// The print window's number fields write their digits the way the window does.
// An Arabic window shows ١ copy, ١٠٠٪, ١ × ١ pages on the sheet and ٠٫٣٩ in of
// margin; a number box would draw 1, 100 and 0.39 there instead, next to text
// fields that already say ١. Typing an Arabic-Indic digit has to be understood
// as that number, and the job that reaches the printer has to carry it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-arabic-digits.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-arabic-'));
const record = path.join(out, 'printed.jsonl');
const profile = path.join(out, 'profile');
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let i = 0; i < 4; i++) {
  const page = pdf.addPage([595, 842]);
  page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
}
const file = path.join(out, 'four-pages.pdf');
fs.writeFileSync(file, await pdf.save());

const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_FAKE_PRINTER: record },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1440, height: 960 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(600);

void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
await win.waitForFunction(() => {
  const select = document.querySelector('.print-printer');
  return select && select.options.length > 0 && !select.disabled;
}, null, { timeout: 20000 });
await win.waitForTimeout(300);

const fields = await win.evaluate(() => {
  const read = (cls) => document.querySelector(cls)?.value ?? null;
  return {
    copies: read('.print-copies'),
    percent: read('.print-percent'),
    across: read('.print-across'),
    down: read('.print-down'),
    margin: read('.print-margin-top'),
    page: read('.print-page-number'),
    zoom: document.querySelector('.print-zoom option:checked')?.textContent ?? null,
  };
});
const latin = (s) => typeof s === 'string' && /[0-9]/.test(s);
const arabic = (s) => typeof s === 'string' && /[\u0660-\u0669]/.test(s);
check('the window is the Arabic one', (await win.evaluate(() => getComputedStyle(document.body).direction)) === 'rtl');
check('one copy reads ١, not 1', fields.copies === '١', JSON.stringify(fields.copies));
check('the scale reads ١٠٠٪, not 100', fields.percent === '١٠٠', JSON.stringify(fields.percent));
check('the pages on the sheet read ١ × ١', fields.across === '١' && fields.down === '١', JSON.stringify([fields.across, fields.down]));
check('the margin reads ٠.٣٩ in, not 0.39', arabic(fields.margin) && !latin(fields.margin), JSON.stringify(fields.margin));
check('the zoom list reads ١٠٠٪', fields.zoom === '١٠٠٪', JSON.stringify(fields.zoom));
check('and no number field writes a Western digit', !latin(fields.copies) && !latin(fields.percent) && !latin(fields.across) && !latin(fields.down) && !latin(fields.margin),
  JSON.stringify(fields));

// an Arabic-Indic digit typed in is that number: three copies, stepped down to two
await win.fill('.print-copies', '٣');
await win.waitForTimeout(200);
check('typing ٣ keeps ٣ in the field', (await win.inputValue('.print-copies')) === '٣', await win.inputValue('.print-copies'));
await win.click('.print-copies-down');
await win.waitForTimeout(300);
check('and the step down from it gives ٢', (await win.inputValue('.print-copies')) === '٢', await win.inputValue('.print-copies'));

// the job carries the number that was typed, not a fallback
await win.fill('.print-copies', '٣');
await win.waitForTimeout(200);
await win.click('.modal button:has-text("طباعة…")');
let job = null;
for (let waited = 0; waited < 60000 && !job; waited += 250) {
  if (fs.existsSync(record)) {
    const lines = fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length) job = JSON.parse(lines[lines.length - 1]);
  }
  if (!job) await win.waitForTimeout(250);
}
check('the job reached the printer', !!job, record);
check('with the three copies that were typed in Arabic digits', job?.copies === 3, String(job?.copies));
check('no page errors', errors.length === 0, errors.join(', '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await closeApp(app);
process.exit(failures ? 1 : 0);
