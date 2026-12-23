// SPDX-License-Identifier: GPL-3.0-or-later
// The Pages panel's own menu: add, copy and paste act on the pages themselves.
// Two pages are copied, pasted, and the document has them in the right place;
// a paste with nothing on the clipboard says so and leaves the document alone.
//
//   node scripts/build.mjs && xvfb-run -a node tests/pages-clipboard.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-pages-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

async function fixture(file, pages = 4) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 24, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'light' }));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.thumb'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(500);
  return { app, win, errors };
}

const pageCount = (win) => win.evaluate(() => document.querySelectorAll('.thumb').length);
const openMenu = async (win) => {
  await win.click('.thumb', { button: 'right' });
  await win.waitForSelector('.menu', { timeout: 10000 });
};
const clickItem = async (win, label) => {
  await win.click(`.menu button:has-text("${label}")`);
  await win.waitForTimeout(500);
};

const file = await fixture(path.join(out, 'four.pdf'));

// --- a paste with nothing on the clipboard ------------------------------------
{
  console.log('A paste with nothing copied yet');
  const { app, win, errors } = await launch(file);
  const before = await pageCount(win);
  await openMenu(win);
  await clickItem(win, 'Paste page');
  const after = await pageCount(win);
  check('the document keeps its pages', after === before, `${before} then ${after}`);
  const said = await win.evaluate(() => [...document.querySelectorAll('.toast, [role="status"]')].map((e) => e.textContent).join(' '));
  check('and it says there is nothing to paste', /nothing/i.test(said), said.slice(0, 120));
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

// --- copy two pages, paste them ----------------------------------------------
{
  console.log('Two pages copied, then pasted');
  const { app, win, errors } = await launch(file);
  const before = await pageCount(win);
  await win.click('.thumb:nth-child(1)');
  await win.click('.thumb:nth-child(2)', { modifiers: ['Control'] });
  await win.waitForTimeout(300);
  await openMenu(win);
  await clickItem(win, 'Copy');
  const copied = await win.evaluate(() => window.inkleaf.pageClipboard());
  check('two pages are on the page clipboard', copied?.count === 2, JSON.stringify(copied));

  await win.click('.thumb:nth-child(2)');
  await openMenu(win);
  await clickItem(win, 'Paste page');
  await win.waitForTimeout(800);
  const after = await pageCount(win);
  check('the document grows by two pages', after === before + 2, `${before} then ${after}`);

  // what each page says, read back from the saved file rather than the count:
  // the copy sits after the page it was pasted on, so the order is 1, 2, 1, 2, 3, 4
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const saved = path.join(out, 'after-paste.pdf');
  fs.writeFileSync(saved, Buffer.from(bytes));
  const said = execFileSync('pdftotext', ['-layout', saved, '-'], { encoding: 'utf8' })
    .split('\f').map((p) => p.trim().split('\n')[0].trim()).filter(Boolean);
  check('the pasted pages are the copied ones, in place', said.join('|') === 'Page 1|Page 2|Page 1|Page 2|Page 3|Page 4', said.join('|'));
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
