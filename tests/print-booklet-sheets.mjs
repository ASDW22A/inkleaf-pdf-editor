// SPDX-License-Identifier: GPL-3.0-or-later
// The booklet preview counts sheets, not pages.
//
// The preview of a laid-out job draws a sheet: two pages side by side for a
// booklet, a grid for several pages per sheet. The counter under it counted
// pages, and the arrows walked pages, so a booklet showed "page 3 / 8" beside a
// picture of a sheet, pressing next could leave the same sheet on screen, and
// nothing said which sheet you were looking at or what was on it.
//
// What is measured here:
//  - a plain job still counts pages, exactly as before;
//  - a booklet counts its sheets, and the arrows step one sheet at a time -
//    the picture changes when it should and only then;
//  - the caption names the sheet, its side of the fold and the pages on it;
//  - a typed number is a sheet number, and the ends of the range disable the
//    arrows that would leave it;
//  - a step moves the counter, the caption and the picture together, even when
//    the steps are clicked faster than the pages can be drawn;
//  - several pages per sheet counts sheets the same way;
//  - the Arabic window says it in Arabic.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-booklet-sheets.mjs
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
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-booklet-sheets-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-booklet-sheets-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const PAGES = 8;

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < PAGES; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 20, font });
    page.drawText(`page ${i + 1}`, { x: 60, y: 700, size: 40, font });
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
  await win.waitForTimeout(500);
}

/** What the counter, the caption and the picture say right now. */
const view = (win) => win.evaluate(() => ({
  current: document.querySelector('.print-page-number')?.value ?? '',
  total: document.querySelector('.print-total')?.textContent.trim() ?? '',
  caption: document.querySelector('.print-paper-note')?.textContent.trim() ?? '',
  typed: document.querySelector('.print-page-number')?.value ?? '',
  prevDisabled: document.querySelector('.print-prev')?.disabled ?? null,
  nextDisabled: document.querySelector('.print-next')?.disabled ?? null,
  // the picture itself, so "the same sheet twice" is visible here
  picture: (document.querySelector('.print-page')?.toDataURL?.() ?? '').slice(-1200),
}));

/**
 * Wait for the window to show the thing, rather than sleeping a fixed time and
 * reading it once. The caption under the picture is written a moment after the
 * click or the change, so a read straight after it can catch the previous line
 * and go red on a window that is right.
 */
async function until(win, predicate, { what = 'the line', timeout = 8000, steady = false } = {}) {
  const started = Date.now();
  let last = await view(win);
  while (Date.now() - started <= timeout) {
    if (predicate(last)) {
      if (!steady) return last;
      // the caption is written from the plan and the picture is drawn after it,
      // so the line can be right while the picture is still the old one: wait
      // for both to stop moving before the picture is compared
      await win.waitForTimeout(150);
      const next = await view(win);
      if (next.picture === last.picture && next.caption === last.caption) return next;
      last = next;
      continue;
    }
    await win.waitForTimeout(100);
    last = await view(win);
  }
  console.log(`  · ${what} did not arrive within ${timeout}ms: ${JSON.stringify(last.caption)}`);
  return last;
}

// a fixed pause, for the section that clicks faster than the pages can draw
const settle = (win, ms = 900) => win.waitForTimeout(ms);

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

const file = await fixture(path.join(out, 'eight-pages.pdf'));

await section('A plain job counts pages, as it always has', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    const first = await until(win, (v) => v.total !== '', { what: 'the page count' });
    note('the counter', `${first.current} / ${first.total}`);
    check('the counter counts the document\'s pages', first.total === String(PAGES), JSON.stringify(first));
    check('and starts on the first one', first.current === '1', first.current);
    check('a plain job has no sheet caption', first.caption === '', first.caption);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('A booklet counts its sheets, and the caption says which one', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    await win.check('.print-booklet');
    const first = await until(win, (v) => v.caption !== '', { what: 'the sheet caption', steady: true });
    note('the counter', `${first.current} / ${first.total}`);
    note('the caption', first.caption);
    // eight pages folded in half are four sides, printed on two sheets of paper
    check('eight pages are four sides', first.total === '4', first.total);
    check('the counter starts on the first side', first.current === '1', first.current);
    check('the caption names the side of the total', /Side 1 of 4/.test(first.caption), first.caption);
    check('which sheet of paper it is a face of', /sheet 1, front/.test(first.caption), first.caption);
    check('and the pages on it: the last page and the first', /pages 8, 1/.test(first.caption), first.caption);
    check('and the paper once, at the end', /pages 8, 1 · (Letter|A4), (landscape|portrait)$/.test(first.caption), first.caption);
    check('no second count of the job is run on after it', !/\d+ sheets? of/.test(first.caption), first.caption);
    check('there is no side before the first', first.prevDisabled === true, String(first.prevDisabled));
    await win.screenshot({ path: path.join(shots, 'print-booklet-sheet-1.png') });

    await win.click('.print-next');
    const second = await until(win, (v) => v.caption !== first.caption, { what: 'the caption after next', steady: true });
    note('the counter after next', `${second.current} / ${second.total}`);
    note('the caption after next', second.caption);
    check('next moves to the second side', second.current === '2', second.current);
    check('the caption follows', /Side 2 of 4/.test(second.caption), second.caption);
    check('and names the back of the same sheet of paper', /sheet 1, back/.test(second.caption), second.caption);
    check('with the pages on that side', /pages 2, 7/.test(second.caption), second.caption);
    check('the picture is a different side, not the same one', second.picture !== first.picture, 'the two sides drew the same picture');
    check('the last side is the one with no next', second.nextDisabled === false, String(second.nextDisabled));
    check('and the one before it can be reached', second.prevDisabled === false, String(second.prevDisabled));
    await win.screenshot({ path: path.join(shots, 'print-booklet-sheet-2.png') });

    await win.click('.print-prev');
    const back = await until(win, (v) => v.caption !== second.caption, { what: 'the caption after prev', steady: true });
    check('prev comes back to the first side', back.current === '1' && /Side 1 of 4/.test(back.caption), `${back.current} ${back.caption}`);
    check('and the picture comes back with it', back.picture === first.picture, 'the first sheet drew differently the second time');

    // a typed number is a side number in this job, not a page number
    await win.fill('.print-page-number', '4');
    // a typed number is taken when the typing stops or the field is left; say so
    // here rather than waiting on the debounce, which a redraw can outrun
    await win.dispatchEvent('.print-page-number', 'change');
    const typed = await until(win, (v) => v.caption !== back.caption, { what: 'the caption after typing a side', steady: true });
    check('a typed 4 goes to the fourth side, not page 4', typed.current === '4' && /Side 4 of 4/.test(typed.caption), `${typed.current} ${typed.caption}`);
    check('which is the back of the second sheet', /sheet 2, back/.test(typed.caption) && /pages 4, 5/.test(typed.caption), typed.caption);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('A step moves the counter, the caption and the picture together', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    await win.check('.print-booklet');
    await settle(win, 1400);
    const first = await view(win);

    // The words under the picture are made from the plan and the settings, not
    // from the page, so they move with the counter at the moment of the click.
    // They used to be written at the end of the draw, after waiting for a page:
    // a step then left "Side 1 of 4" under a counter that already said 2, and
    // when the page was slow it stayed that way for seconds.
    const agree = async (label, ms) => {
      await win.waitForTimeout(ms);
      const now = await view(win);
      const side = /(?:Side|وجه)\s*(\d+)\s+of/.exec(now.caption);
      check(`${label}: the counter and the caption name the same side`, !!side && side[1] === now.current, `counter ${now.current}, caption ${now.caption}`);
      return now;
    };

    await win.click('.print-next');
    await agree('one step in, read at once', 120);
    await win.click('.print-next');
    await agree('a second step, while the first is still being drawn', 120);
    await win.click('.print-next');
    const last = await agree('three steps in, read at once', 120);
    check('the last step is the side the counter names', last.current === '4', last.current);
    check('and the picture is the last side, not the first', last.picture !== first.picture, 'the picture never moved');

    // three steps clicked faster than the pages can be drawn: the one asked for
    // last is the one on screen, so nothing is left showing a side in between.
    // The wait note is what says a page is still being drawn, so the run waits
    // for it to clear rather than for a fixed time it can outlast on a slow day.
    await win.waitForFunction(() => document.querySelector('.print-wait')?.hidden !== false, null, { timeout: 15000 }).catch(() => undefined);
    await settle(win, 300);
    const settled = await view(win);
    check('the window settles on the side it was asked for', settled.current === '4' && /Side 4 of 4/.test(settled.caption), `${settled.current} ${settled.caption}`);
    check('and nothing is still saying it is preparing a page', await win.evaluate(() => document.querySelector('.print-wait')?.hidden !== false), 'a wait note is still showing');

    // and back the other way, two steps as fast
    await win.click('.print-prev');
    await win.click('.print-prev');
    await win.waitForFunction(() => document.querySelector('.print-wait')?.hidden !== false, null, { timeout: 15000 }).catch(() => undefined);
    await settle(win, 300);
    const back = await view(win);
    check('two steps back land on the second side', back.current === '2' && /Side 2 of 4/.test(back.caption), `${back.current} ${back.caption}`);
    check('and the picture is that side', back.picture !== settled.picture, 'the picture did not change on the way back');
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('Several pages on a sheet count sheets too', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    await win.fill('.print-across', '2');
    await win.dispatchEvent('.print-across', 'change');
    const first = await until(win, (v) => v.caption !== '', { what: 'the sheet caption' });
    note('the counter', `${first.current} / ${first.total}`);
    note('the caption', first.caption);
    check('two across on eight pages is four sheets', first.total === '4', first.total);
    check('the caption says which sheet and what is on it', /Sheet 1 of 4/.test(first.caption) && /pages 1, 2/.test(first.caption), first.caption);
    check('and the paper once, at the end', /pages 1, 2 · (Letter|A4), (landscape|portrait)$/.test(first.caption), first.caption);
    check('with no second count of the job', !/\d+ sheets? of/.test(first.caption), first.caption);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The Arabic window counts sheets in Arabic', async () => {
  const { app, win, errors } = await launch(file, 'ar');
  try {
    await openPrint(win);
    await win.check('.print-booklet');
    const first = await until(win, (v) => v.caption !== '', { what: 'the Arabic sheet caption' });
    note('the counter', `${first.current} / ${first.total}`);
    note('the caption', first.caption);
    check('the caption is Arabic', /وجه ١ من ٤/.test(first.caption), first.caption);
    check('with the fold side in Arabic', /الوش/.test(first.caption), first.caption);
    check('and it does not fall back to English', !/Side \d of \d/.test(first.caption), first.caption);
    check('the paper is named once, in Arabic', /· (Letter|A4)، (أفقي|رأسي)$/.test(first.caption), first.caption);
    await win.screenshot({ path: path.join(shots, 'print-booklet-sheet-ar.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
