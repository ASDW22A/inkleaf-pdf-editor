// SPDX-License-Identifier: GPL-3.0-or-later
// A page bigger than the paper, said before the paper shows it.
//
// The preview draws each page into its place on the sheet and clips whatever
// runs past it, so a page larger than the paper - or an A4 page printed at
// Actual size on A5 - loses its edges on paper with the window saying nothing.
// The facts line under the preview is where the person is already reading the
// page's size and the paper's, so that is where the loss is said.
//
// What is measured here:
//  - a page that fits says nothing about being cut;
//  - the same page at Actual size says how much will be cut, in millimetres;
//  - putting it on paper it fits on takes the sentence away again;
//  - the Arabic window says it in Arabic, and says nothing when nothing is cut.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-bigger-than-paper.mjs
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
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-bigger-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-bigger-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** A3 pages, 297 x 420 mm: bigger than the A4 the window starts on. */
async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 3; i++) {
    const page = pdf.addPage([842, 1191]);
    page.drawText(`A3 sheet, page ${i + 1}`, { x: 80, y: 1100, size: 24, font });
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
  await win.waitForFunction(() => {
    const s = document.querySelector('.print-printer');
    return s && s.options.length > 0 && !s.disabled;
  }, null, { timeout: 20000 });
  await win.waitForTimeout(400);
}

const facts = (win) => win.evaluate(() => document.querySelector('.print-facts')?.textContent.trim() ?? '');

/** Chooses a value in one of the window's selects and lets the window settle. */
async function choose(win, selector, value) {
  await win.selectOption(selector, value);
  await win.waitForTimeout(600);
}

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

const file = await fixture(path.join(out, 'a3-pages.pdf'));

await section('A page that fits says nothing about being cut', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    const line = await facts(win);
    note('the facts line', line);
    check('the line says the page and the paper', /Document:.*Paper:/s.test(line), line);
    check('and nothing about being cut', !/cut off/i.test(line), line);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('At Actual size, the paper will cut the page, and the window says so', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    await choose(win, '.print-scale', 'actual');
    const line = await facts(win);
    note('the facts line', line);
    check('the window says the page is larger than the paper', /Larger than the paper/i.test(line), line);
    check('it says how much, in both directions', /Larger than the paper: \d+(\.\d+)? × \d+(\.\d+)? (mm|inch)/.test(line), line);
    // the amounts are the page minus the paper, in the window's own unit: an A3
    // page on this machine's usual paper at Actual size
    const doc = line.match(/Document: (\d+(?:\.\d+)?) × (\d+(?:\.\d+)?)/) ?? [];
    const paper = line.match(/Paper: (\d+(?:\.\d+)?) × (\d+(?:\.\d+)?)/) ?? [];
    const cut = line.match(/Larger than the paper: (\d+(?:\.\d+)?) × (\d+(?:\.\d+)?)/) ?? [];
    const expectW = Number(doc[1]) - Number(paper[1]);
    const expectH = Number(doc[2]) - Number(paper[2]);
    note('the amounts', `${cut[1]} × ${cut[2]} ${/inch/.test(line) ? 'inch' : 'mm'} lost, page ${doc[1]} × ${doc[2]}, paper ${paper[1]} × ${paper[2]}`);
    check('the amounts are the page the paper cannot hold', Math.abs(Number(cut[1]) - expectW) <= 1.2 && Math.abs(Number(cut[2]) - expectH) <= 1.2, `${cut[1]}/${cut[2]} against ${expectW}/${expectH}`);
    check('it still says the page and the paper', /Document:.*Paper:/s.test(line), line);
    await win.screenshot({ path: path.join(shots, 'print-bigger-than-paper.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('On paper it fits on, the sentence goes away', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    await choose(win, '.print-scale', 'actual');
    check('the cut is said on A4', /Larger than the paper/i.test(await facts(win)), await facts(win));
    await choose(win, '.print-paper', 'A3');
    const line = await facts(win);
    note('the facts line on A3', line);
    check('on A3 there is nothing to cut', !/cut off/i.test(line), line);
    check('and the line is still about the page and the paper', /Paper:/.test(line), line);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The Arabic window says it in Arabic', async () => {
  const { app, win, errors } = await launch(file, 'ar');
  try {
    await openPrint(win);
    await choose(win, '.print-scale', 'actual');
    const line = await facts(win);
    note('the facts line', line);
    check('the cut is said', /أكبر من الورق/.test(line), line);
    check('it is Arabic, not English', !/Larger than the paper/i.test(line), line);
    check('with the amounts in it', /أكبر من الورق: \d+(\.\d+)? × \d+(\.\d+)?/.test(line), line);
    await win.screenshot({ path: path.join(shots, 'print-bigger-than-paper-ar.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
