// SPDX-License-Identifier: GPL-3.0-or-later
// The printer block of the print window, as he reported it: the printer he had
// chosen was nowhere on screen, the row of buttons under the printer was all
// greyed out, and Properties opened the printer's properties sheet when what he
// wanted was the driver's Preferences.
//
// What is measured here:
//  - the printer's name is drawn, whole, in the window: the select has room for
//    the name it is showing (it was 22px wide beside two buttons, and a 22px
//    select draws its arrow and nothing else);
//  - no button in the window is a dead one: what the app cannot do is not drawn;
//  - copies and the order of the copies sit on one line, and the order is two
//    words that stay on screen, marked as not in play when there is one copy, and
//    it reaches the job;
//  - Print to file is a real flag: the job is written as a PDF of the same
//    pages, with the copies it asked for, and nothing reaches a printer;
//  - Preferences asks the driver for the printing preferences and Properties
//    for the properties: two buttons, two different windows.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-printer.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-printer-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-printer-'));
const record = path.join(out, 'printed.jsonl');
const written = path.join(out, 'files');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const PAGES = 4;

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < PAGES; i++) {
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
    env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_FAKE_PRINTER: record, INKLEAF_PRINT_TO: written },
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

/** Opens the print window and waits for its printer list to settle. */
async function openPrint(win) {
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.waitForFunction(() => {
    const select = document.querySelector('.print-printer');
    return select && select.options.length > 0 && !select.disabled;
  }, null, { timeout: 20000 });
  await win.waitForTimeout(300);
}

/** The last job the fake printer was given, or null. */
const lastJob = () => {
  if (!fs.existsSync(record)) return null;
  const lines = fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean);
  return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
};

/** Presses Print… and returns the job that reached the fake printer. */
async function jobAfterPrint(win) {
  const before = fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : '';
  await win.click('.modal button:has-text("Print…")');
  for (let waited = 0; waited < 60000; waited += 200) {
    const now = fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : '';
    if (now.length > before.length) {
      const job = JSON.parse(now.trim().split('\n').filter(Boolean).pop());
      fs.writeFileSync(record, '');
      return job;
    }
    await win.waitForTimeout(200);
  }
  return null;
}

const file = await fixture(path.join(out, 'four-pages.pdf'));

// A section that throws is a section that failed, not a run that stopped: the
// sections after it still run, and the exit code still says something broke.
async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

await section('The printer the job would go to is named on screen', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    const row = await win.evaluate(() => {
      const select = document.querySelector('.print-printer');
      const box = select.getBoundingClientRect();
      const style = getComputedStyle(select);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const shown = select.options[select.selectedIndex];
      // the default printer is marked in the list; the name is the name
      const name = shown ? shown.text.replace(/^✓\s*/, '') : '';
      const below = document.querySelector('.print-preferences');
      return {
        name,
        nameWidth: Math.ceil(ctx.measureText(name).width),
        selectWidth: Math.round(box.width),
        selectBottom: Math.round(box.bottom),
        buttonsTop: below ? Math.round(below.getBoundingClientRect().top) : -1,
        title: select.title,
        painted: box.width > 0 && box.height > 0,
      };
    });
    note('printer', row.name);
    note('the name needs, the select has', `${row.nameWidth}px / ${row.selectWidth}px`);
    check('the printer list is on screen', row.painted && row.name.length > 0, JSON.stringify(row));
    check('the chosen printer is the one it would print to', row.name === 'Inkleaf Fake Printer', row.name);
    // room for the name, its padding and the arrow: 24px more than the words
    check('the name has room to be drawn whole', row.selectWidth >= row.nameWidth + 24, `${row.selectWidth}px for ${row.nameWidth}px of text`);
    check('and the buttons sit under it, not on top of it', row.buttonsTop >= row.selectBottom, JSON.stringify({ selectBottom: row.selectBottom, buttonsTop: row.buttonsTop }));
    check('the whole name is there on hover', row.title === row.name, row.title);

    // the other printer, chosen: the name follows the choice
    await win.selectOption('.print-printer', 'Inkleaf Fake Printer 2');
    await win.waitForTimeout(400);
    const second = await win.evaluate(() => ({
      value: document.querySelector('.print-printer').value,
      title: document.querySelector('.print-printer').title,
    }));
    check('choosing another printer puts its name there', second.value === 'Inkleaf Fake Printer 2' && second.title === 'Inkleaf Fake Printer 2', JSON.stringify(second));
    await win.screenshot({ path: path.join(shots, 'print-printer-named.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('No button in the print window is a dead one', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    // three copies: the Collate flag is only drawn when it means something
    await win.fill('.print-copies', '3');
    await win.waitForTimeout(300);
    const dead = await win.evaluate(() => {
      const visible = [...document.querySelectorAll('.print-dialog button')].filter((b) => b.offsetParent !== null);
      return {
        placeholders: document.querySelectorAll('.print-dialog .print-gap').length,
        // the arrows for the page on show are the one button a state turns off:
        // there is no page before the first one
        disabled: visible.filter((b) => b.disabled).map((b) => ({ text: b.textContent.trim(), cls: b.className })),
        // a button that says why it cannot be pressed is a placeholder by another name
        excused: visible.filter((b) => b.getAttribute('aria-disabled') === 'true').map((b) => b.textContent.trim()),
        labels: visible.map((b) => b.textContent.trim()).filter(Boolean),
      };
    });
    check('no placeholder button is drawn', dead.placeholders === 0, `${dead.placeholders} of them`);
    check('and no button is marked unusable', dead.excused.length === 0, dead.excused.join(', '));
    check('the only disabled buttons are the page arrows', dead.disabled.every((b) => /print-(prev|next)/.test(b.cls)), JSON.stringify(dead.disabled));
    note('the buttons in the window', dead.labels.join(' · '));
    for (const label of ['Preferences', 'Properties', 'Collated', 'Grouped', 'Print to file']) {
      check(`"${label}" is a button in the window`, dead.labels.includes(label), dead.labels.join(', '));
    }
    await win.screenshot({ path: path.join(shots, 'print-no-dead-buttons.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('Collate, and the state it is for', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    const oneCopy = await win.evaluate(() => {
      const button = document.querySelector('.print-collate');
      const choice = document.querySelector('.print-collate-choice');
      return {
        exists: !!button,
        shown: !!button && button.offsetParent !== null,
        idle: choice?.dataset.idle ?? null,
        copies: document.querySelector('.print-copies').value,
      };
    });
    check('one copy: the order is still on screen, marked as not in play', oneCopy.exists && oneCopy.shown && oneCopy.idle === 'true', JSON.stringify(oneCopy));

    await win.fill('.print-copies', '3');
    await win.waitForTimeout(300);
    const threeCopies = await win.evaluate(() => {
      const button = document.querySelector('.print-collate');
      const choice = document.querySelector('.print-collate-choice');
      return {
        shown: !!button && button.offsetParent !== null,
        pressed: button?.getAttribute('aria-pressed') ?? null,
        disabled: button?.disabled ?? true,
        idle: choice?.dataset.idle ?? null,
        grouped: document.querySelector('.print-collate-grouped')?.getAttribute('aria-pressed') ?? null,
      };
    });
    check('three copies: the order is in play and reads as collated', threeCopies.shown && threeCopies.pressed === 'true' && !threeCopies.disabled && threeCopies.idle === 'false' && threeCopies.grouped === 'false', JSON.stringify(threeCopies));

    const collated = await jobAfterPrint(win);
    check('the job reaches the printer', !!collated, record);
    check('with three copies', collated?.copies === 3, String(collated?.copies));
    check('collated: the copies of a page come together', collated?.collate === true, String(collated?.collate));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('Collate turned off', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    await win.fill('.print-copies', '2');
    await win.waitForTimeout(200);
    const present = await win.evaluate(() => !!document.querySelector('.print-collate-grouped'));
    check('there is a Grouped choice to press', present, '.print-collate-grouped is missing');
    if (present) {
      await win.click('.print-collate-grouped');
      await win.waitForTimeout(200);
      const off = await win.evaluate(() => ({
        pressed: document.querySelector('.print-collate').getAttribute('aria-pressed'),
        grouped: document.querySelector('.print-collate-grouped').getAttribute('aria-pressed'),
      }));
      check('the pair reads as grouped', off.pressed === 'false' && off.grouped === 'true', JSON.stringify(off));
    }
    const job = await jobAfterPrint(win);
    check('the job carries the choice: a whole copy after another', job?.collate === false, String(job?.collate));
    check('with its two copies', job?.copies === 2, String(job?.copies));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('Print to file writes the pages as a PDF', async () => {
  fs.mkdirSync(written, { recursive: true });
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    await win.fill('.print-copies', '2');
    await win.waitForTimeout(200);
    const present = await win.evaluate(() => !!document.querySelector('.print-to-file'));
    check('there is a Print to file flag', present, '.print-to-file is missing');
    if (present) {
      await win.click('.print-to-file');
      await win.waitForTimeout(300);
      const on = await win.evaluate(() => ({
        pressed: document.querySelector('.print-to-file').getAttribute('aria-pressed'),
        note: (() => { const n = document.querySelector('.print-to-file-note'); return n ? { shown: !n.hidden, text: n.textContent } : null; })(),
      }));
      check('the flag is lit', on.pressed === 'true', JSON.stringify(on));
      check('and the window says what will happen instead of printing', !!on.note && on.note.shown && /PDF file instead/.test(on.note.text), JSON.stringify(on.note));
    }
    await win.screenshot({ path: path.join(shots, 'print-to-file.png') });

    await win.click('.modal button:has-text("Print…")');
    let made = null;
    for (let waited = 0; waited < 90000 && !made; waited += 250) {
      const files = fs.existsSync(written) ? fs.readdirSync(written).filter((f) => f.endsWith('.pdf')) : [];
      if (files.length) made = path.join(written, files[0]);
      else await win.waitForTimeout(250);
    }
    check('a PDF file is written', !!made, written);
    if (made) {
      note('written', made);
      const pdf = await PDFDocument.load(fs.readFileSync(made));
      // four pages, twice: a file has no copies of its own, so the copies are in it
      check('with every page in it, twice for the two copies', pdf.getPageCount() === PAGES * 2, `${pdf.getPageCount()} pages`);
      const { width, height } = pdf.getPage(0).getSize();
      const short = Math.round(Math.min(width, height) / 72 * 25.4);
      check('on the paper the window laid it out on', short >= 200 && short <= 220, `${Math.round(width / 72 * 25.4)}x${Math.round(height / 72 * 25.4)}mm`);
    }
    check('and nothing reached a printer', lastJob() === null, JSON.stringify(lastJob()));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('Preferences asks for the driver’s printing preferences', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await openPrint(win);
    // the two channels are answered here instead of by Windows, so what the
    // buttons ask for can be read back: which sheet, and which printer
    await app.evaluate(({ ipcMain }) => {
      globalThis.__asked = [];
      for (const channel of ['print:preferences', 'print:properties']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, name) => {
          globalThis.__asked.push([channel.replace('print:', ''), name]);
          return { ok: true };
        });
      }
    });
    const buttons = await win.evaluate(() => ({
      preferences: !!document.querySelector('.print-preferences'),
      properties: !!document.querySelector('.print-properties'),
    }));
    check('the window has a Preferences button', buttons.preferences, JSON.stringify(buttons));
    check('and keeps the Properties one', buttons.properties, JSON.stringify(buttons));
    if (buttons.preferences) {
      await win.click('.print-preferences');
      await win.waitForTimeout(400);
    }
    const afterPreferences = await app.evaluate(() => globalThis.__asked);
    check('Preferences asks for the printing preferences', JSON.stringify(afterPreferences) === JSON.stringify([['preferences', 'Inkleaf Fake Printer']]), JSON.stringify(afterPreferences));
    if (buttons.properties) {
      await win.click('.print-properties');
      await win.waitForTimeout(400);
    }
    const afterBoth = await app.evaluate(() => globalThis.__asked);
    check('Properties still opens the properties sheet', afterBoth.length === 2 && afterBoth[1][0] === 'properties', JSON.stringify(afterBoth));
    check('both name the printer chosen in the window', afterBoth.length > 0 && afterBoth.every(([, name]) => name === 'Inkleaf Fake Printer'), JSON.stringify(afterBoth));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The printer block in Arabic', async () => {
  const { app, win, errors } = await launch(file, 'ar');
  try {
    await openPrint(win);
    await win.fill('.print-copies', '2');
    await win.waitForTimeout(300);
    const rtl = await win.evaluate(() => {
      const dialog = document.querySelector('.print-dialog');
      const select = document.querySelector('.print-printer');
      const box = select.getBoundingClientRect();
      const style = getComputedStyle(select);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const name = select.options[select.selectedIndex].text;
      const flag = document.querySelector('.print-collate');
      const f = flag ? flag.getBoundingClientRect() : null;
      return {
        name,
        nameWidth: Math.ceil(ctx.measureText(name).width),
        selectWidth: Math.round(box.width),
        flagDrawn: !!f && f.width > 0 && f.height > 0,
        sideways: dialog.scrollWidth - dialog.clientWidth,
      };
    });
    check('the printer is named, with room for the name', rtl.selectWidth >= rtl.nameWidth + 24, `${rtl.selectWidth}px for ${rtl.nameWidth}px`);
    check('the Collate flag is drawn in the right-to-left window', rtl.flagDrawn, JSON.stringify(rtl));
    check('nothing is cut off sideways', rtl.sideways <= 0, `${rtl.sideways}px`);
    await win.screenshot({ path: path.join(shots, 'print-printer-ar.png') });
    const misses = await win.evaluate(() => window.__inkleaf.i18nMisses());
    check('no line in the print window is missing its Arabic', misses.length === 0, misses.join(' | '));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The printer block in a short window', async () => {
  const { app, win, errors } = await launch(file);
  try {
    await win.setViewportSize({ width: 1280, height: 720 });
    await openPrint(win);
    await win.fill('.print-copies', '2');
    await win.waitForTimeout(300);
    const fit = await win.evaluate(() => {
      const column = document.querySelector('.print-options');
      const reach = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const c = column.getBoundingClientRect();
        const top = r.top - c.top + column.scrollTop;
        const bottom = r.bottom - c.top + column.scrollTop;
        return r.height > 0 && top >= -1 && bottom <= column.scrollHeight + 1;
      };
      return {
        printer: reach('.print-printer'),
        preferences: reach('.print-preferences'),
        collate: reach('.print-collate'),
        toFile: reach('.print-to-file'),
        sideways: column.scrollWidth - column.clientWidth,
      };
    });
    check('the printer and its buttons can be reached', fit.printer && fit.preferences, JSON.stringify(fit));
    check('and both flags too', fit.collate && fit.toFile, JSON.stringify(fit));
    check('nothing is cut off sideways', fit.sideways <= 0, `${fit.sideways}px`);
    await win.screenshot({ path: path.join(shots, 'print-printer-720.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
