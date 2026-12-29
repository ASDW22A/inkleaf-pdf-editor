// SPDX-License-Identifier: GPL-3.0-or-later
// The print window comes first. The window is opened on the document's own
// page count and the pages are made behind it, one page is shown at a time
// with a counter and arrows, and printing still sends every page in order. A
// file whose permissions forbid printing is refused before the window.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-first.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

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
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-first-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const PAGES = 48;

/** Pages that can be told apart in a printed picture: a black square whose
 * place on the page is its page number. */
async function fixture(file, pages = PAGES) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Statement page ${i + 1}`, { x: 60, y: 790, size: 16, font });
    for (let line = 0; line < 40; line++) {
      page.drawText(`line ${line + 1} of page ${i + 1}: guest room night rate invoice balance`, { x: 60, y: 750 - line * 14, size: 8, font });
    }
    // the mark: column from the page number's tens, row from its units
    page.drawRectangle({ x: 40 + (i % 10) * 40, y: 40 + Math.floor(i / 10) * 40, width: 24, height: 24, color: rgb(0, 0, 0) });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

/** A copy whose permissions forbid printing: it opens without a password. */
function noPrint(file, from) {
  const py = (code, args) => execFileSync('python3', ['-c', code, ...args]).toString();
  py(`
import sys, pikepdf
src, dst = sys.argv[1], sys.argv[2]
pdf = pikepdf.open(src)
pdf.save(dst, encryption=pikepdf.Encryption(owner='ownerpw', user='', R=6,
  allow=pikepdf.Permissions(print_lowres=False, print_highres=False, extract=True)))
`, [from, file]);
  return file;
}

async function launch(file, language = 'en', viewport = { width: 1440, height: 960 }) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language, theme: 'light' }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize(viewport);
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(600);
  return { app, win, errors };
}

const file = await fixture(path.join(out, 'long.pdf'));

// --- the window comes first ---------------------------------------------------
{
  console.log('The print window comes first');
  const { app, win, errors } = await launch(file);
  // what would go to the printer, kept so the pages and their order can be read
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    globalThis.__printed = null;
    wc.print = (opts, done) => {
      wc.executeJavaScript(`(async () => {
        const imgs = [...document.querySelectorAll('#print-root img')];
        await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
        // where the black mark sits on each printed page: its page number
        return imgs.map((img) => {
          const c = document.createElement('canvas');
          c.width = 120; c.height = 170;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, c.width, c.height);
          const px = ctx.getImageData(0, 0, c.width, c.height).data;
          let sx = 0, sy = 0, n = 0;
          for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
            const i = (y * c.width + x) * 4;
            if (px[i] < 60 && px[i + 1] < 60 && px[i + 2] < 60 && y > c.height * 0.5) { sx += x; sy += y; n++; }
          }
          return n ? { x: sx / n, y: sy / n, n } : null;
        });
      })()`).then((marks) => {
        globalThis.__printed = { marks, opts };
        done(false, 'cancelled');
      });
    };
  });

  await win.evaluate(() => {
    window.__pictures = 0;
    window.__windowAt = 0;
    window.__t0 = performance.now();
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { window.__pictures++; return orig(b); };
    new MutationObserver(() => {
      if (!window.__windowAt && document.querySelector('.print-dialog')) window.__windowAt = performance.now();
    }).observe(document.body, { childList: true, subtree: true });
  });
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  let opened = null;
  for (let i = 0; i < 1200; i++) {
    opened = await win.evaluate(() => (window.__windowAt ? {
      ms: Math.round(window.__windowAt - window.__t0), pictures: window.__pictures,
    } : null));
    if (opened) break;
    await win.waitForTimeout(10);
  }
  check('the window appears', !!opened, JSON.stringify(opened));
  check('without drawing the pages first', opened?.pictures === 0, `${opened?.pictures} page pictures made`);
  check('and appears at once', (opened?.ms ?? 1e9) < 1000, `${opened?.ms} ms`);
  note('command to the window', `${opened?.ms} ms`);

  let ready = null;
  for (let i = 0; i < 2000; i++) {
    ready = await win.evaluate(() => {
      const page = document.querySelector('.print-page');
      return page && page.dataset.page !== undefined ? { ms: Math.round(performance.now() - window.__t0), page: page.dataset.page } : null;
    });
    if (ready) break;
    await win.waitForTimeout(10);
  }
  check('the window is usable without waiting for the document', !!ready && ready.ms < 4000, JSON.stringify(ready));
  note('command to a usable window', `${ready?.ms} ms`);

  const shown = await win.evaluate(() => ({
    pages: document.querySelectorAll('.print-page').length,
    sheets: document.querySelectorAll('.print-sheet').length,
    field: document.querySelector('.print-page-number')?.value,
    total: document.querySelector('.print-total')?.textContent,
    prev: document.querySelector('.print-prev')?.disabled,
    next: document.querySelector('.print-next')?.disabled,
  }));
  check('one page is shown, not a grid of them', shown.pages === 1 && shown.sheets === 0, JSON.stringify(shown));
  check('the counter says which page and how many', shown.field === '1' && shown.total === String(PAGES), JSON.stringify(shown));
  check('the first page cannot go back', shown.prev === true && shown.next === false, JSON.stringify(shown));
  await win.screenshot({ path: path.join(shots, 'print-first-page.png') });

  // a page typed in jumps to it
  await win.fill('.print-page-number', '25');
  await win.waitForTimeout(700);
  const typed = await win.evaluate(() => ({ page: document.querySelector('.print-page')?.dataset.page, field: document.querySelector('.print-page-number')?.value }));
  check('a typed page number jumps to that page', typed.page === '24' && typed.field === '25', JSON.stringify(typed));

  // the last page: nothing after it
  await win.fill('.print-page-number', String(PAGES));
  await win.waitForTimeout(700);
  const last = await win.evaluate(() => ({ page: document.querySelector('.print-page')?.dataset.page, next: document.querySelector('.print-next')?.disabled, prev: document.querySelector('.print-prev')?.disabled }));
  check('the last page cannot go on', last.page === String(PAGES - 1) && last.next === true && last.prev === false, JSON.stringify(last));
  await win.screenshot({ path: path.join(shots, 'print-last-page.png') });

  await win.click('.modal button:has-text("Print…")');
  let printed;
  for (let waited = 0; waited < 60000 && !printed; waited += 250) {
    printed = await app.evaluate(() => globalThis.__printed);
    if (!printed) await new Promise((r) => setTimeout(r, 250));
  }
  check('every page reaches the printer', printed?.marks.length === PAGES, `${printed?.marks.length} pages`);
  const marks = printed?.marks ?? [];
  // the mark's place on the page names its page: column = units, row = tens,
  // and the picture's y runs down while the page's runs up
  const order = marks.map((m) => {
    if (!m) return -1;
    const col = Math.round((m.x / 120 * 595 - 40 - 12) / 40);
    const row = Math.round((842 - (m.y / 170 * 842) - 40 - 12) / 40);
    return row * 10 + col;
  });
  check('in the document’s order', order.every((n, i) => n === i), order.slice(0, 12).join(','));
  check('and each one a page, not a blank', marks.every((m) => m && m.n > 0), `${marks.filter((m) => m && m.n > 0).length} of ${marks.length}`);
  check('no page errors', errors.length === 0, errors.join(', '));
  // The window chose the printer and the settings, so the job goes straight to
  // the printer: a second dialog from Windows would ask the same questions and
  // is the thing he asked to be rid of.
  check('sent without the system print dialog', printed?.opts?.silent === true, JSON.stringify({ silent: printed?.opts?.silent }));
  if (printed?.opts?.deviceName) note('printer', printed.opts.deviceName);
  await closeApp(app);
}

// --- a file whose permissions forbid printing ---------------------------------
{
  console.log('A file whose permissions forbid printing');
  const locked = noPrint(path.join(out, 'no-print.pdf'), file);
  const { app, win, errors } = await launch(locked);
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.__printCalled = false;
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    wc.print = (_opts, done) => { globalThis.__printCalled = true; done(false, 'cancelled'); };
  });
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  let state = null;
  for (let i = 0; i < 80; i++) {
    await win.waitForTimeout(100);
    state = await win.evaluate(() => ({
      title: document.querySelector('#modal-root .modal .modal-title')?.textContent?.trim() ?? null,
      body: document.querySelector('#modal-root .modal .modal-text')?.textContent?.trim() ?? null,
      preview: !!document.querySelector('.print-dialog'),
    }));
    if (state.title || state.preview) break;
  }
  check('it is refused before the preview opens', state?.preview === false, JSON.stringify(state));
  check('with the stated title', state?.title === 'This PDF doesn’t allow printing', String(state?.title));
  check('and one sentence of reason', /permissions don’t allow printing, so nothing was sent to the printer/.test(state?.body ?? ''), String(state?.body));
  check('nothing reached the printer', (await app.evaluate(() => globalThis.__printCalled)) === false);
  await win.screenshot({ path: path.join(shots, 'print-refused-permissions.png') });
  check('no page errors', errors.length === 0, errors.join(', '));
  await closeApp(app);
}

// --- three digits, in the language he runs it in ------------------------------
{
  console.log('A three-digit page in Arabic');
  const long = await fixture(path.join(out, 'long220.pdf'), 220);
  const { app, win, errors } = await launch(long, 'ar');
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  const first = await win.evaluate(() => ({
    field: document.querySelector('.print-page-number')?.value,
    total: document.querySelector('.print-total')?.textContent,
    width: Math.round(document.querySelector('.print-page-number')?.getBoundingClientRect().width ?? 0),
    needed: (() => { const el = document.querySelector('.print-page-number'); return el ? el.scrollWidth : 0; })(),
  }));
  check('the counter starts at ١ of ٢٢٠', first.field === '١' && first.total === '٢٢٠', JSON.stringify(first));
  check('the field is wide enough for three digits', first.width >= first.needed, JSON.stringify(first));
  await win.fill('.print-page-number', '١١٠');
  await win.waitForTimeout(800);
  const typed = await win.evaluate(() => ({
    field: document.querySelector('.print-page-number')?.value,
    page: document.querySelector('.print-page')?.dataset.page,
    scrolls: (() => { const el = document.querySelector('.print-page-number'); return el ? el.scrollWidth > el.clientWidth + 1 : false; })(),
  }));
  check('a page typed in Arabic-Indic digits is taken whole', typed.field === '١١٠', JSON.stringify(typed));
  check('and the preview is that page', typed.page === '109', JSON.stringify(typed));
  check('and the field does not scroll the number out of sight', typed.scrolls === false, JSON.stringify(typed));
  await win.screenshot({ path: path.join(shots, 'print-three-digits-ar.png') });
  check('no page errors', errors.length === 0, errors.join(', '));
  await closeApp(app);
}

// --- every setting is in the window, or a scroll away from it ---------------
// What this is about is a control nobody can reach: one clipped off the bottom
// of the window, or one the column cuts in half. Scrolling is not the defect -
// a 720-tall window with two honest columns of settings may need it - so the
// check is that every control can be brought into view and nothing is cut off
// sideways.
for (const size of [{ width: 1440, height: 960 }, { width: 1280, height: 720 }]) {
  console.log(`Every setting can be reached at ${size.width}x${size.height}`);
  const long = await fixture(path.join(out, `fit-${size.width}.pdf`), 40);
  for (const language of ['ar', 'en']) {
    const { app, win, errors } = await launch(long, language, size);
    void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
    await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
    await win.waitForTimeout(400);
    const fit = await win.evaluate(() => {
      const column = document.querySelector('.print-options');
      // each control is scrolled to where a person would scroll, then measured
      // where it is painted: inside the column's own box, not under its edge
      // A control is reachable when it lies inside what the column's scrollbar
      // can bring into view: its position in the scrollable content, measured
      // from the top of that content, is between the top and the bottom.
      const reach = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const c = column.getBoundingClientRect();
        const top = r.top - c.top + column.scrollTop;
        const bottom = r.bottom - c.top + column.scrollTop;
        return r.height > 0 && top >= -1 && bottom <= column.scrollHeight + 1;
      };
      const reached = {
        printer: reach('.print-printer'),
        copies: reach('.print-copies'),
        duplex: reach('.print-duplex .choice-row'),
        range: reach('.print-range'),
        paper: reach('.print-paper'),
        scaling: reach('.print-page-scaling'),
        booklet: reach('.print-booklet'),
        toner: reach('.print-toner'),
        slider: reach('.print-slider'),
      };
      return {
        scroll: column.scrollHeight - column.clientHeight,
        sideways: column.scrollWidth - column.clientWidth,
        groups: [...document.querySelectorAll('.print-group')].length,
        reached,
        missing: Object.entries(reached).filter(([, ok]) => !ok).map(([name]) => name),
      };
    });
    check(`${language}: every setting can be reached, by scrolling if the window is short`, fit.groups === 5 && fit.missing.length === 0, `${fit.missing.join(', ')} unreachable (${fit.scroll} px of scroll)`);
    check(`${language}: nothing is cut off sideways`, fit.sideways <= 0, `${fit.sideways} px sideways`);
    await win.screenshot({ path: path.join(shots, `print-fit-${size.width}-${language}.png`) });
    check('no page errors', errors.length === 0, errors.join(', '));
    await closeApp(app);
  }
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
