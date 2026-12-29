// SPDX-License-Identifier: GPL-3.0-or-later
// The kind of print is four rows on screen, not a combo that hides three of
// them. Each row is pressed, writes its own duplex mode into the job that
// reaches the printer, and is still chosen after the app is closed and opened.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-duplex.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-duplex-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-duplex-'));
const record = path.join(out, 'printed.jsonl');
const profile = path.join(out, 'profile');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** Four pages, so a job can be told apart from an empty one. */
async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 4; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, viewport = { width: 1440, height: 960 }) {
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'light' }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_FAKE_PRINTER: record },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize(viewport);
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(400);
  return { app, win, errors };
}

async function openPrint(win) {
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .choice-row', { timeout: 20000 });
  await win.waitForTimeout(600);
}

/** The rows as the window shows them: their words, their value, which is on. */
const rows = (win) => win.evaluate(() => [...document.querySelectorAll('.print-duplex .choice-row')].map((row) => ({
  value: row.getAttribute('data-value'),
  text: row.querySelector('.choice-text')?.textContent,
  glyph: !!row.querySelector('svg'),
  checked: !!row.querySelector('input')?.checked,
  box: (() => { const r = row.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(),
})));

/** The job that reached the fake printer, last line first. */
function lastJob() {
  if (!fs.existsSync(record)) return null;
  const lines = fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean);
  return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
}

async function printAndRead(win) {
  const before = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  await win.click('.modal button:has-text("Print…")');
  for (let waited = 0; waited < 60000; waited += 250) {
    const lines = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean) : [];
    if (lines.length > before) return JSON.parse(lines[lines.length - 1]);
    await win.waitForTimeout(250);
  }
  return null;
}

const file = await fixture(path.join(out, 'four-pages.pdf'));

// --- the rows are on screen, all four, and one of them is chosen --------------
{
  console.log('The kind of print is four rows you press');
  const { app, win, errors } = await launch(file);
  await openPrint(win);

  const list = await rows(win);
  note('rows', list.map((r) => r.value).join(', '));
  check('four rows are on screen', list.length === 4, JSON.stringify(list.map((r) => r.value)));
  check('each one says what it does', list.map((r) => r.text).join('|') === 'Same as the printer|One side|Both sides, flip long edge|Both sides, flip short edge', list.map((r) => r.text).join('|'));
  check('each one is drawn', list.every((r) => r.glyph), JSON.stringify(list.map((r) => r.glyph)));
  check('and they are rows, not a combo', (await win.locator('.print-duplex select').count()) === 0);
  check('the printer decides, until someone says otherwise', list[0].checked && list.slice(1).every((r) => !r.checked), JSON.stringify(list.map((r) => r.checked)));
  check('every row is wide enough to read its words', list.every((r) => r.box.w > 150 && r.box.h > 20), JSON.stringify(list.map((r) => r.box)));
  await win.screenshot({ path: path.join(shots, 'print-duplex-rows.png') });

  // the column may not overflow sideways: a row that spills over its group is
  // the bug the old combo hid behind
  const spill = await win.evaluate(() => {
    const column = document.querySelector('.print-options');
    const group = document.querySelector('.print-duplex-row')?.closest('.print-group');
    return {
      sideways: column ? column.scrollWidth - column.clientWidth : 0,
      outside: group ? Math.round(document.querySelector('.print-duplex').getBoundingClientRect().right - group.getBoundingClientRect().right) : 0,
    };
  });
  check('the rows stay inside their group', spill.outside <= 1, JSON.stringify(spill));
  check('nothing scrolls sideways', spill.sideways <= 1, JSON.stringify(spill));
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

// --- each row writes its own mode into the job --------------------------------
{
  console.log('Each row reaches the printer as its own mode');
  const expected = [
    ['simplex', 'simplex'],
    ['long', 'longEdge'],
    ['short', 'shortEdge'],
    ['auto', undefined],
  ];
  const { app, win, errors } = await launch(file);
  for (const [value, mode] of expected) {
    await openPrint(win);
    await win.click(`label.choice-row[data-value="${value}"]`);
    await win.waitForTimeout(150);
    const chosen = await win.evaluate(() => document.querySelector('input[name="print-duplex"]:checked')?.value);
    check(`pressing ${value} chooses it`, chosen === value, String(chosen));
    const job = await printAndRead(win);
    check(`  and the job says ${mode ?? 'nothing (the printer decides)'}`, job?.duplexMode === mode, JSON.stringify(job?.duplexMode));
  }
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

// --- the choice is still there after the app is opened again ------------------
{
  console.log('The row that was pressed is still chosen after a restart');
  const first = await launch(file);
  await openPrint(first.win);
  await first.win.click('label.choice-row[data-value="short"]');
  await first.win.waitForTimeout(150);
  const job = await printAndRead(first.win);
  check('the job went out with the short-edge flip', job?.duplexMode === 'shortEdge', String(job?.duplexMode));
  await first.app.close().catch(() => {});

  const { app, win, errors } = await launch(file);
  await openPrint(win);
  const list = await rows(win);
  const chosen = list.find((r) => r.checked)?.value;
  check('the short-edge flip is still the one chosen', chosen === 'short', String(chosen));
  note('chosen after restart', String(chosen));
  await win.screenshot({ path: path.join(shots, 'print-duplex-after-restart.png') });
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

// --- the keyboard moves between the rows --------------------------------------
{
  console.log('The arrow keys move between the rows');
  const { app, win, errors } = await launch(file);
  await openPrint(win);
  await win.evaluate(() => document.querySelector('label.choice-row[data-value="auto"] input').focus());
  await win.keyboard.press('ArrowDown');
  await win.waitForTimeout(200);
  const afterDown = await win.evaluate(() => document.querySelector('input[name="print-duplex"]:checked')?.value);
  check('down goes to the next row', afterDown === 'simplex', String(afterDown));
  await win.keyboard.press('ArrowUp');
  await win.waitForTimeout(200);
  const afterUp = await win.evaluate(() => document.querySelector('input[name="print-duplex"]:checked')?.value);
  check('up comes back', afterUp === 'auto', String(afterUp));
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

// --- a narrow window keeps the words ------------------------------------------
{
  console.log('A narrow window keeps every row readable');
  const { app, win, errors } = await launch(file, { width: 1024, height: 768 });
  await openPrint(win);
  const list = await rows(win);
  const cut = await win.evaluate(() => [...document.querySelectorAll('.print-duplex .choice-text')]
    .filter((t) => t.scrollWidth > t.clientWidth + 1).map((t) => t.textContent));
  check('four rows still', list.length === 4, String(list.length));
  check('no row is cut short', cut.length === 0, JSON.stringify(cut));
  await win.screenshot({ path: path.join(shots, 'print-duplex-narrow.png') });
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
