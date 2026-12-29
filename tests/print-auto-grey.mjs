// SPDX-License-Identifier: GPL-3.0-or-later
// The three new switches in the print window are not decoration: each one
// changes the picture that goes to the printer, and the picture is read back
// pixel by pixel here.
//
//   Auto-Rotate  a landscape page in a tall place on the sheet is turned to lie
//                along it; off, it stays a wide band in the middle.
//   Auto-Center  the page sits in the middle of its place; off, at its corner.
//   Grayscale    every colour is turned to grey, keeping its light and dark.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-auto-grey.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-autogrey-'));
const record = path.join(out, 'printed.jsonl');
const profile = path.join(out, 'profile');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** Three pages that can be told apart by colour and shape. */
async function fixture(file) {
  const pdf = await PDFDocument.create();
  // each page is covered edge to edge in one colour, so the colour's own box on
  // the sheet is the page's box: where it sits and which way round it lies
  const first = pdf.addPage([595, 842]); // A4 upright, red to its edges
  first.drawRectangle({ x: 0, y: 0, width: 595, height: 842, color: rgb(0.86, 0.12, 0.24) });
  const second = pdf.addPage([842, 595]); // A4 on its side, blue to its edges
  second.drawRectangle({ x: 0, y: 0, width: 842, height: 595, color: rgb(0.16, 0.31, 0.78) });
  const third = pdf.addPage([298, 421]); // A6 upright, green to its edges
  third.drawRectangle({ x: 0, y: 0, width: 298, height: 421, color: rgb(0.08, 0.58, 0.31) });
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
  await win.waitForSelector('.print-dialog .print-page', { timeout: 20000 });
  await win.waitForTimeout(500);
}

/** The preview canvas's page marker, so a finished draw can be waited for. */
const forgetDraw = (win) => win.evaluate(() => {
  const c = document.querySelector('.print-dialog .print-page');
  if (c) delete c.dataset.page;
});

/** Waits until the window has finished drawing the page it is showing. */
async function drawn(win, page) {
  await win.waitForFunction((p) => {
    const c = document.querySelector('.print-dialog .print-page');
    return !!c && c.dataset.page === String(p - 1) && c.width > 320;
  }, page, { timeout: 25000 });
  await win.waitForTimeout(120);
  return inkOf(win);
}

/** What the preview canvas holds: how much ink, where, and in what colour. */
const inkOf = (win) => win.evaluate(() => {
  const c = document.querySelector('.print-dialog .print-page');
  if (!c || !c.width || !c.height) return null;
  const ctx = c.getContext('2d');
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  const w = c.width, h = c.height;
  const box = () => ({ x0: 1e9, y0: 1e9, x1: -1, y1: -1 });
  const grow = (b, x, y) => { if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y; };
  const ink = box(), red = box(), blue = box(), green = box();
  let inkN = 0, redN = 0, blueN = 0, greenN = 0, colourN = 0;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (!(r > 244 && g > 244 && b > 244)) { inkN++; grow(ink, x, y); }
      if (Math.max(r, g, b) - Math.min(r, g, b) > 45) colourN++;
      if (r > 130 && r - g > 50 && r - b > 40) { redN++; grow(red, x, y); }
      if (b > 120 && b - r > 45 && b - g > 30) { blueN++; grow(blue, x, y); }
      if (g > 100 && g - r > 40 && g - b > 25) { greenN++; grow(green, x, y); }
    }
  }
  const wide = (b) => (b.x1 < 0 ? null : { w: b.x1 - b.x0, h: b.y1 - b.y0, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 });
  return { w, h, inkN, colourN, redN, blueN, greenN, ink: wide(ink), red: wide(red), blue: wide(blue), green: wide(green) };
});

const press = (win, cls) => win.evaluate((c) => { document.querySelector(c)?.click(); }, cls);
const checked = (win, cls) => win.evaluate((c) => !!document.querySelector(c)?.checked, cls);
const setValue = (win, cls, value) => win.evaluate(([c, v]) => {
  const el = document.querySelector(c);
  if (!el) return false;
  el.value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}, [cls, value]);
const setSelect = (win, cls, value) => win.evaluate(([c, v]) => {
  const el = document.querySelector(c);
  if (!el) return false;
  el.value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}, [cls, value]);
// The page actually drawn, not the number in the slider: in a laid-out job the
// slider counts sheets (the preview is a sheet), so the slider's value is not a
// page number any more.
const shownPage = (win) => win.evaluate(() => {
  const drawn = document.querySelector('.print-page[data-page]');
  return drawn ? Number(drawn.dataset.page) + 1 : 1;
});

/** Changes something, waits for the redraw it causes, and reads the result. */
async function change(win, act) {
  await forgetDraw(win);
  await act();
  // the draw the action causes comes first; only then is there a page to read
  await win.waitForFunction(() => !!document.querySelector('.print-page[data-page]')?.dataset.page, null, { timeout: 25000 });
  await win.waitForTimeout(150);
  return drawn(win, await shownPage(win));
}

async function goPage(win, n) {
  for (let i = 0; i < 40; i++) {
    // the page actually drawn, from the canvas's own marker; a marker that was
    // forgotten means the next draw has not happened yet, so the slider's value
    // (a sheet number in a laid-out job) is only a hint for which way to go
    const at = await win.evaluate(() => {
      const c = document.querySelector('.print-page[data-page]');
      return c ? Number(c.dataset.page) : null;
    });
    if (at === n - 1) return true;
    const hint = await win.evaluate(() => Number(document.querySelector('.print-slider')?.value) || 1);
    await forgetDraw(win);
    await press(win, (at ?? hint - 1) < n - 1 ? '.print-next' : '.print-prev');
    await win.waitForTimeout(220);
  }
  return false;
}

function lastJob() {
  if (!fs.existsSync(record)) return null;
  const lines = fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean);
  return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
}

async function printNow(win) {
  const before = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  await win.click('.modal button:has-text("Print…")');
  for (let waited = 0; waited < 60000; waited += 250) {
    const lines = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean) : [];
    if (lines.length > before) return JSON.parse(lines[lines.length - 1]);
    await win.waitForTimeout(250);
  }
  return null;
}

const file = await fixture(path.join(out, 'three-pages.pdf'));

// --- the switches are on screen, on, and worded -------------------------------
{
  console.log('The three switches are in the window, on, and say what they do');
  const { app, win, errors } = await launch(file);
  await openPrint(win);
  const ui = await win.evaluate(() => {
    const near = (cls) => {
      const input = document.querySelector(cls);
      if (!input) return null;
      const label = input.closest('label');
      return { checked: input.checked, disabled: input.disabled, text: (label?.textContent ?? '').trim(), inGroup: !!input.closest('.print-group') };
    };
    return {
      rotate: near('.print-auto-rotate'),
      center: near('.print-auto-center'),
      grey: near('.print-grayscale'),
      asImage: near('.print-as-image'),
      groups: [...document.querySelectorAll('.print-group h3, .print-group .print-group-title')].map((h) => h.textContent),
    };
  });
  note('auto-rotate', JSON.stringify(ui.rotate));
  note('auto-center', JSON.stringify(ui.center));
  note('grayscale', JSON.stringify(ui.grey));
  note('print as image', JSON.stringify(ui.asImage));
  check('Auto-Rotate is there, on, and worded', !!ui.rotate && ui.rotate.checked && /rotate/i.test(ui.rotate.text), JSON.stringify(ui.rotate));
  check('Auto-Center is there, on, and worded', !!ui.center && ui.center.checked && /center/i.test(ui.center.text), JSON.stringify(ui.center));
  check('Print as grayscale is there and off', !!ui.grey && ui.grey.checked === false && /gray|grey/i.test(ui.grey.text), JSON.stringify(ui.grey));
  check('Print as image is visible, on, and not a promise it can be turned off', !!ui.asImage && ui.asImage.checked && ui.asImage.disabled, JSON.stringify(ui.asImage));
  check('they sit in the window’s groups', !!(ui.rotate?.inGroup && ui.center?.inGroup && ui.grey?.inGroup), JSON.stringify(ui.groups));

  // --- grayscale: the colour leaves the picture -------------------------------
  console.log('Grayscale turns the colour to grey in the picture that prints');
  const colour = await drawn(win, 1);
  note('with grayscale off', `red ${colour.redN}px, coloured ${colour.colourN}px, ink ${colour.inkN}px, sheet ${colour.w}×${colour.h}`);
  check('off, the red block is red', colour.redN > 200 && colour.colourN > 200, JSON.stringify({ red: colour.redN, colour: colour.colourN }));
  const grey = await change(win, () => press(win, '.print-grayscale'));
  note('with grayscale on', `red ${grey.redN}px, coloured ${grey.colourN}px, ink ${grey.inkN}px, sheet ${grey.w}×${grey.h}`);
  check('on, no red is left', grey.redN === 0, String(grey.redN));
  check('on, nothing coloured is left', grey.colourN < 30, String(grey.colourN));
  check('on, the block is still there as ink', grey.inkN > colour.inkN * 0.8, `${grey.inkN} vs ${colour.inkN}`);
  check('the sheet is the same size either way', grey.w === colour.w && grey.h === colour.h, `${grey.w}x${grey.h} / ${colour.w}x${colour.h}`);
  const back = await change(win, () => press(win, '.print-grayscale'));
  check('off again, the colour comes back', back.redN > 200 && back.colourN > 200, JSON.stringify({ red: back.redN, colour: back.colourN }));

  // A laid-out job whose sheet on show does not change: two pages across, then
  // grayscale ticked on that same sheet. A redraw that decides from the sheet
  // number alone sees nothing to do here and leaves the colour on screen, which
  // is how ticking grayscale came to change nothing at all.
  await change(win, () => setValue(win, '.print-across', '2'));
  const across = await drawn(win, 1);
  note('two pages across, in colour', `red ${across.redN}px, coloured ${across.colourN}px, sheet ${across.w}×${across.h}`);
  check('two pages across, the sheet still has colour on it', across.redN > 200 && across.colourN > 200, JSON.stringify({ red: across.redN, colour: across.colourN }));
  const acrossGrey = await change(win, () => press(win, '.print-grayscale'));
  note('two pages across, grayscale', `red ${acrossGrey.redN}px, coloured ${acrossGrey.colourN}px, ink ${acrossGrey.inkN}px`);
  check('a switch ticked on a laid-out sheet redraws it grey', acrossGrey.redN === 0 && acrossGrey.colourN < 30, JSON.stringify({ red: acrossGrey.redN, colour: acrossGrey.colourN }));
  check('and it is still the same sheet of paper', acrossGrey.w === across.w && acrossGrey.h === across.h, `${acrossGrey.w}x${acrossGrey.h} / ${across.w}x${across.h}`);
  // put the window back the way the sections after this expect it
  await change(win, () => press(win, '.print-grayscale'));
  await change(win, () => setValue(win, '.print-across', '1'));

  // --- auto-center: the page sits in the middle, or at its corner -------------
  console.log('Auto-Center moves the page in its place');
  await change(win, () => setSelect(win, '.print-scale', 'actual'));
  check('the preview moved to page 3', await goPage(win, 3), String(await shownPage(win)));
  const middle = await drawn(win, 3);
  const midX = middle.green ? middle.green.cx / middle.w : 0;
  const midY = middle.green ? middle.green.cy / middle.h : 0;
  note('auto-center on', `green block centre at ${midX.toFixed(2)} × ${midY.toFixed(2)} of the sheet, sheet ${middle.w}×${middle.h}`);
  check('on, the page sits in the middle of the sheet', !!middle.green && Math.abs(midX - 0.5) < 0.06 && Math.abs(midY - 0.5) < 0.06, `${midX.toFixed(2)},${midY.toFixed(2)}`);
  const corner = await change(win, () => press(win, '.print-auto-center'));
  const corX = corner.green ? corner.green.cx / corner.w : 1;
  const corY = corner.green ? corner.green.cy / corner.h : 1;
  note('auto-center off', `green block centre at ${corX.toFixed(2)} × ${corY.toFixed(2)} of the sheet`);
  check('off, it goes to the corner of its place', !!corner.green && corX < 0.45 && corY < 0.45, `${corX.toFixed(2)},${corY.toFixed(2)}`);
  check('and it moved a long way', Math.abs(corX - midX) > 0.1 || Math.abs(corY - midY) > 0.1, `${midX.toFixed(2)}→${corX.toFixed(2)}, ${midY.toFixed(2)}→${corY.toFixed(2)}`);
  await change(win, () => press(win, '.print-auto-center')); // back on

  // --- auto-rotate: a landscape page is turned to lie along its place ---------
  console.log('Auto-Rotate turns a page that lies the other way');
  await change(win, () => setSelect(win, '.print-scale', 'fit'));
  // two pages side by side: tall places on paper turned sideways, which is
  // where a landscape page has to be turned to fill its place
  await change(win, () => setValue(win, '.print-across', '2'));
  await change(win, () => setValue(win, '.print-down', '1'));
  check('the preview moved back to page 1', await goPage(win, 1), String(await shownPage(win)));
  const turned = await drawn(win, 1);
  note('auto-rotate on', turned.blue ? `blue block ${turned.blue.w}×${turned.blue.h}px on a ${turned.w}×${turned.h} sheet` : 'no blue found');
  check('on, the landscape page fills its tall place', !!turned.blue && turned.blue.h > turned.blue.w * 1.15, JSON.stringify(turned.blue));
  const flat = await change(win, () => press(win, '.print-auto-rotate'));
  note('auto-rotate off', flat.blue ? `blue block ${flat.blue.w}×${flat.blue.h}px on a ${flat.w}×${flat.h} sheet` : 'no blue found');
  check('off, it stays a wide band', !!flat.blue && flat.blue.w > flat.blue.h * 1.3, JSON.stringify(flat.blue));
  check('the picture really changed', Math.abs((flat.blue?.h ?? 0) - (turned.blue?.h ?? 0)) > 10, `${turned.blue?.h} → ${flat.blue?.h}`);

  // --- and the choice is kept for the next print ------------------------------
  console.log('The switches are still set the next time the window opens');
  const set = async (cls, want) => {
    if ((await checked(win, cls)) !== want) await change(win, () => press(win, cls));
    await win.waitForTimeout(150);
  };
  // a job that looks plain with grey on must still be remembered: grey is the
  // whole reason this print differs from the default one
  await set('.print-grayscale', true);
  await set('.print-auto-rotate', false);
  await set('.print-auto-center', true);
  const job = await printNow(win);
  check('the job still reached the printer', !!job, JSON.stringify(job));
  note('sheets in the job', String(job?.sheets));
  await win.waitForTimeout(600);
  await openPrint(win);
  const kept = {
    grey: await checked(win, '.print-grayscale'),
    rotate: await checked(win, '.print-auto-rotate'),
    center: await checked(win, '.print-auto-center'),
  };
  note('after reopening', JSON.stringify(kept));
  check('grayscale is still on', kept.grey === true, JSON.stringify(kept));
  check('auto-rotate is still off', kept.rotate === false, JSON.stringify(kept));
  check('auto-center is still on', kept.center === true, JSON.stringify(kept));
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
