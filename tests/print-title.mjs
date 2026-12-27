// SPDX-License-Identifier: GPL-3.0-or-later
// The print window names the document it will print.
//
// The title was "Print" and nothing else, so with three PDFs open the one thing
// the window did not say was which of them it was about to send to the printer.
//
// What is measured here:
//  - the title carries the open document's name;
//  - the dialog is labelled by that title, so a screen reader reads it too;
//  - the Arabic window says it in Arabic, with the same file name in it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-title.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-title-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-title-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const NAME = 'Quarterly report — Q4.pdf';

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 3; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, language = 'en') {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language, theme: 'dark' }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_FAKE_PRINTER: path.join(out, 'printed.jsonl') },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(500);
  return { app, win, errors };
}

async function openPrint(win) {
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.waitForTimeout(500);
}

/** The window's title, and the dialog's own name for a screen reader. */
const title = (win) => win.evaluate(() => {
  const heading = document.querySelector('.modal-title');
  const dialog = document.querySelector('.modal[role="dialog"]');
  const labelledBy = dialog?.getAttribute('aria-labelledby') ?? '';
  return {
    text: heading?.textContent.trim() ?? '',
    id: heading?.id ?? '',
    labelledBy,
    describedByTitle: !!heading && labelledBy === heading.id,
    appTitle: document.title,
  };
});

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

const dir = path.join(out, 'docs');
fs.mkdirSync(dir, { recursive: true });
const file = await fixture(path.join(dir, NAME));

await section('The title names the document', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    const t = await title(win);
    note('the title', t.text);
    check('the title carries the file name', t.text.includes(NAME), t.text);
    check('and says what the window is', /print/i.test(t.text), t.text);
    check('it is not just "Print"', t.text.trim() !== 'Print', t.text);
    check('the dialog is labelled by it, for a screen reader', t.describedByTitle, JSON.stringify(t));
    await win.screenshot({ path: path.join(shots, 'print-title.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The Arabic window says it in Arabic, with the same name', async () => {
  const { app, win, errors } = await launch(file, 'ar');
  try {
    await openPrint(win);
    const t = await title(win);
    note('the title', t.text);
    check('it is Arabic', /[\u0600-\u06FF]/.test(t.text), t.text);
    check('with the file name in it, unchanged', t.text.includes(NAME), t.text);
    check('and it is not the bare word for Print', !/^طباعة$/.test(t.text.trim()), t.text);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
