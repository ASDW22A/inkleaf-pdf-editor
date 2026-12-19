// SPDX-License-Identifier: GPL-3.0-or-later
// One picked page is a cursor, not a selection. Picking thumbnail 2 and then
// moving to page 1 - with the page box, the pager, a press on the canvas or a
// jump - leaves exactly one thumbnail highlighted, and the page commands act
// on the page you are on. A Shift range, even one page long, and any pick of
// two or more pages stay a selection that the page commands work through.
//
//   node scripts/build.mjs && xvfb-run -a node tests/page-cursor.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.INKLEAF_SHOTS ?? '/downloads';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-cursor-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** A document with numbered pages, so a range is easy to see. */
async function manyPages(count, file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= count; i++) {
    const page = pdf.addPage([420, 595]);
    page.drawText(`Page ${i}`, { x: 60, y: 500, size: 40, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, language = 'ar') {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForFunction(() => document.querySelectorAll('.thumb').length > 1, null, { timeout: 30000 });
  return { app, win, errors };
}

const labels = (sel) => `.thumb${sel} .thumb-label`;
const read = (win, sel) => win.evaluate((s) => [...document.querySelectorAll(s)].map((t) => Number(t.textContent)), labels(sel));
/** The pages carrying a ring: the picked ones and the page you are on. */
const highlighted = async (win) => {
  const picked = await read(win, '.selected');
  const current = await read(win, '.current');
  return [...new Set([...picked, ...current])].sort((a, b) => a - b);
};
const pageBox = (win) => win.evaluate(() => document.getElementById('page-input').value);
const rotations = (win) => win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => p.rotation));

/** Presses a page on the canvas, low enough to miss the text drawn on it. */
async function pressPage(win, n) {
  const box = await win.evaluate((i) => {
    const { viewer, getDoc } = window.__inkleaf;
    const el = viewer.views.get(getDoc().pages[i].id).el;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, n - 1);
  await win.waitForTimeout(300);
  await win.mouse.click(box.x + box.w * 0.5, box.y + box.h * 0.78);
  await win.waitForTimeout(300);
}

/** The page the Extract window offers to copy. */
async function extractOffer(win) {
  await win.evaluate(() => { void window.__inkleaf.run('extract'); });
  await win.waitForSelector('.modal .field-input', { timeout: 10000 });
  await win.waitForTimeout(300);
  const value = await win.evaluate(() => document.querySelector('.modal .field-input')?.value ?? null);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(300);
  return value;
}

async function quit(app) {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

// --- the repro: pick thumbnail 2, then move to page 1 ------------------------------
console.log('A picked thumbnail is a cursor (10-page document, Arabic)');
const doc10 = await manyPages(10, path.join(out, 'ten-pages.pdf'));
{
  const { app, win, errors } = await launch(doc10);
  await win.click('.thumb:nth-child(2)');
  await win.waitForTimeout(300);
  check('picking thumbnail 2 makes page 2 current', (await pageBox(win)) === '2' && JSON.stringify(await highlighted(win)) === '[2]', `${await pageBox(win)} ${JSON.stringify(await highlighted(win))}`);

  // up to the top of the document and a press on page 1, as in the report
  await pressPage(win, 1);
  const two = await highlighted(win);
  check('moving to page 1 leaves one thumbnail highlighted, page 1', JSON.stringify(two) === '[1]', JSON.stringify(two));
  check('the page box says 1', (await pageBox(win)) === '1', await pageBox(win));
  await win.screenshot({ path: path.join(shots, 'page-cursor-after-press.png') });

  await win.evaluate(() => { void window.__inkleaf.run('rotate-right'); });
  await win.waitForTimeout(400);
  check('Rotate turns page 1, the page you are on', JSON.stringify(await rotations(win)) === '[90,0,0,0,0,0,0,0,0,0]', JSON.stringify(await rotations(win)));
  const offered = await extractOffer(win);
  check('Extract offers page 1', offered === '1', String(offered));

  check('and nothing threw along the way', errors.length === 0, errors.join('; '));
  await quit(app);
}

// --- a deliberate selection still works -------------------------------------------
console.log('A range is still a selection');
{
  const { app, win } = await launch(doc10);
  // the page box names a page too, and the cursor goes there with it
  await win.click('.thumb:nth-child(2)');
  await win.waitForTimeout(600);
  await win.evaluate(() => { const i = document.getElementById('page-input'); i.value = '6'; i.dispatchEvent(new Event('change', { bubbles: true })); });
  // sample while the jump is travelling: the box must never name a page the
  // view is only passing on its way to the one asked for
  const seen = [];
  for (let i = 0; i < 24; i++) {
    seen.push(await win.evaluate(() => document.getElementById('page-input').value));
    if (i === 4) await win.screenshot({ path: path.join(shots, 'page-cursor-midjump.png') });
    await win.waitForTimeout(50);
  }
  await win.waitForTimeout(500);
  check('during a jump the box stays on the page named, not a page it passes', seen.every((v) => v === '6'), JSON.stringify(seen));
  check('the page box moves the one highlight with it', JSON.stringify(await highlighted(win)) === '[6]' && (await pageBox(win)) === '6', `${await pageBox(win)} ${JSON.stringify(await highlighted(win))}`);

  // and a plain click on a thumbnail is that page, with nothing else lit
  await win.click('.thumb:nth-child(4)');
  await win.waitForTimeout(800);
  check('a plain click on a thumbnail makes that page current, with one highlight', JSON.stringify(await highlighted(win)) === '[4]' && (await pageBox(win)) === '4', `${await pageBox(win)} ${JSON.stringify(await highlighted(win))}`);

  await win.click('.thumb:nth-child(3)');
  await win.click('.thumb:nth-child(5)', { modifiers: ['Shift'] });
  await win.waitForTimeout(300);
  check('Shift picks the range from the last click', JSON.stringify(await read(win, '.selected')) === '[3,4,5]', JSON.stringify(await read(win, '.selected')));
  await win.evaluate(() => { void window.__inkleaf.run('rotate-right'); });
  await win.waitForTimeout(400);
  check('Rotate turns all three picked pages', JSON.stringify(await rotations(win)) === '[0,0,90,90,90,0,0,0,0,0]', JSON.stringify(await rotations(win)));

  // a range of one page, made with Shift from the same anchor, is still a pick:
  // it stays where it is when the page you are on moves
  await win.click('.thumb:nth-child(7)');
  await win.click('.thumb:nth-child(8)', { modifiers: ['Shift'] });
  await win.click('.thumb:nth-child(7)', { modifiers: ['Shift'] });
  await win.waitForTimeout(300);
  check('Shift again shrinks the range to one page', JSON.stringify(await read(win, '.selected')) === '[7]', JSON.stringify(await read(win, '.selected')));
  await pressPage(win, 1);
  check('that one page is a pick, so moving the page leaves it picked', JSON.stringify(await read(win, '.selected')) === '[7]', JSON.stringify(await read(win, '.selected')));
  const offeredOne = await extractOffer(win);
  check('and the page commands act on it', offeredOne === '7', String(offeredOne));
  await quit(app);
}

console.log(failures ? `\n${failures} failed` : '\nall good');
process.exit(failures ? 1 : 0);
