// SPDX-License-Identifier: GPL-3.0-or-later
// Picking pages in the Pages panel, the way Foxit does it: Ctrl-click adds a
// page to the selection or takes it out, Shift-click takes everything from the
// page clicked last to this one, a plain click forgets the rest, and the pages
// picked are what the page commands act on. Run in Arabic, since that is the
// language the app is used in.
//
//   node scripts/build.mjs && xvfb-run -a node tests/page-select.mjs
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
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-pages-'));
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

const selected = (win) => win.evaluate(() => [...document.querySelectorAll('.thumb.selected')].map((t) => Number(t.querySelector('.thumb-label').textContent)));
const thumb = (n) => `.thumb:nth-child(${n})`;

async function quit(app) {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

// --- the main run ---------------------------------------------------------------
console.log('Picking pages in the Pages panel (10-page document, Arabic)');
const doc10 = await manyPages(10, path.join(out, 'ten-pages.pdf'));
{
  const { app, win, errors } = await launch(doc10);
  const pill = () => win.evaluate(() => {
    const el = document.getElementById('pages-selection');
    return { hidden: el.hidden, text: el.textContent ?? '' };
  });

  // a plain click picks one page and nothing else
  await win.click(thumb(2));
  await win.waitForTimeout(150);
  check('a plain click picks just that page', JSON.stringify(await selected(win)) === '[2]', JSON.stringify(await selected(win)));
  check('one page picked says nothing in the panel', (await pill()).hidden);

  // Ctrl-click adds and takes away
  await win.click(thumb(5), { modifiers: ['Control'] });
  await win.waitForTimeout(150);
  check('two picked pages are counted the way Arabic counts two', (await pill()).text === 'صفحتان محددة', JSON.stringify(await pill()));
  await win.click(thumb(8), { modifiers: ['Control'] });
  await win.waitForTimeout(150);
  check('Ctrl-click adds pages, leaving the first one picked', JSON.stringify(await selected(win)) === '[2,5,8]', JSON.stringify(await selected(win)));
  check('the panel counts what is picked, in Arabic digits, since it is a count in a sentence', (await pill()).text === '٣ صفحات محددة', JSON.stringify(await pill()));

  // Shift-click takes the range from the page clicked last (8)
  await win.click(thumb(3), { modifiers: ['Shift'] });
  await win.waitForTimeout(150);
  check('Shift-click picks every page from the last click to this one', JSON.stringify(await selected(win)) === '[3,4,5,6,7,8]', JSON.stringify(await selected(win)));
  // and again, shrinking from the same anchor
  await win.click(thumb(5), { modifiers: ['Shift'] });
  await win.waitForTimeout(150);
  check('Shift again shrinks the range from the same anchor', JSON.stringify(await selected(win)) === '[5,6,7,8]', JSON.stringify(await selected(win)));
  // Ctrl-click moves the anchor to the page it touches
  await win.click(thumb(7), { modifiers: ['Control'] });
  await win.waitForTimeout(150);
  check('Ctrl-click on a picked page takes it out', JSON.stringify(await selected(win)) === '[5,6,8]', JSON.stringify(await selected(win)));
  await win.click(thumb(9), { modifiers: ['Shift'] });
  await win.waitForTimeout(150);
  check('Shift counts from the page the Ctrl-click touched', JSON.stringify(await selected(win)) === '[7,8,9]', JSON.stringify(await selected(win)));

  await win.click(thumb(2));
  await win.click(thumb(6), { modifiers: ['Shift'] });
  await win.waitForTimeout(200);
  check('Shift after a plain click takes the range from that page', JSON.stringify(await selected(win)) === '[2,3,4,5,6]', JSON.stringify(await selected(win)));

  // Ctrl+Shift adds the range to what is already picked
  await win.click(thumb(9), { modifiers: ['Control', 'Shift'] });
  await win.waitForTimeout(150);
  check('Ctrl+Shift adds a range instead of replacing the selection', JSON.stringify(await selected(win)) === '[2,3,4,5,6,7,8,9]', JSON.stringify(await selected(win)));

  // the selection is still there after scrolling the strip
  const before = await selected(win);
  await win.evaluate(() => { const s = document.querySelector('.sidebar-scroll[data-for="pages"]'); s.scrollTop = s.scrollHeight; });
  await win.waitForTimeout(200);
  await win.evaluate(() => { const s = document.querySelector('.sidebar-scroll[data-for="pages"]'); s.scrollTop = 0; });
  await win.waitForTimeout(200);
  check('scrolling the strip leaves the selection alone', JSON.stringify(await selected(win)) === JSON.stringify(before), JSON.stringify(await selected(win)));

  // Ctrl+A picks every page
  await win.click(thumb(1));
  await win.keyboard.press('Control+a');
  await win.waitForTimeout(200);
  check('Ctrl+A picks every page', (await selected(win)).length === 10, String((await selected(win)).length));
  check('the panel counts them all', (await pill()).text === '١٠ صفحات محددة', JSON.stringify(await pill()));

  // the selection drives the page commands
  await win.click(thumb(2));
  await win.click(thumb(4), { modifiers: ['Shift'] });
  await win.evaluate(() => { void window.__inkleaf.run('rotate-right'); });
  await win.waitForTimeout(300);
  const rotations = await win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => p.rotation));
  check('Rotate turns the pages picked and only those', JSON.stringify(rotations) === '[0,90,90,90,0,0,0,0,0,0]', JSON.stringify(rotations));

  // the print preview offers the picked pages, and picks them for you
  await win.evaluate(() => { void window.__inkleaf.run('print'); });
  await win.waitForSelector('.print-dialog', { timeout: 30000 });
  await win.waitForTimeout(500);
  // the print window's Pages area is the shared page-range control: its radios
  // are named by the control, so they are read by value rather than by a name
  // the window used to use.
  const printChoice = await win.evaluate(() => {
    const radios = [...document.querySelectorAll('.print-dialog .page-range input[type="radio"]')];
    const on = radios.find((r) => r.checked);
    return {
      options: radios.map((r) => r.closest('label').innerText.trim()),
      chosen: on?.value,
    };
  });
  check('the print preview offers the picked pages', printChoice.options.some((o) => o.startsWith('الصفحات المحددة')), JSON.stringify(printChoice));
  check('and starts on them', printChoice.chosen === 'selected', JSON.stringify(printChoice));
  await win.screenshot({ path: path.join(shots, 'pages-print-selected-ar.png') });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);

  // crop offers the pages picked, as well as this page or all of them
  // 3.4.61: the crop tool is armed and the box is dragged on the page; the
  // window opens on that box, with the pages picked offered as its own mode
  await win.evaluate(() => {
    const { viewer, getDoc } = window.__inkleaf;
    viewer.scrollToPage(getDoc().pages[3].id);
    void window.__inkleaf.run('crop-drag');
  });
  await win.waitForTimeout(600);
  const box = await win.evaluate(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const r = viewer.views.get(getDoc().pages[3].id).el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  await win.mouse.move(box.x + box.w * 0.25, box.y + box.h * 0.25);
  await win.mouse.down();
  await win.mouse.move(box.x + box.w * 0.75, box.y + box.h * 0.75, { steps: 10 });
  await win.mouse.up();
  // 3.4.61: the crop window itself opens on the dragged box, with the pages
  // picked offered as its own mode and already chosen
  await win.waitForSelector('.crop-window', { timeout: 10000 });
  await win.waitForTimeout(500);
  const cropOffer = await win.evaluate(() => ({
    labels: [...document.querySelectorAll('.crop-radio')].map((l) => (l.textContent ?? '').trim()),
    chosen: document.querySelector('.crop-radio input[value="selected"]')?.checked === true,
  }));
  check('the crop offers the pages picked', cropOffer.labels.includes('الصفحات المحددة (3)') && cropOffer.chosen, JSON.stringify(cropOffer));
  const footer = await win.evaluate(() => [...document.querySelectorAll('.modal button')].map((b) => (b.textContent ?? '').trim()));
  console.log('      footer buttons:', JSON.stringify(footer));
  await win.evaluate(() => { [...document.querySelectorAll('.modal button')].find((b) => /تطبيق/.test(b.textContent ?? ''))?.click(); });
  await win.waitForTimeout(3000);
  const cropped = await win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => !!p.crop));
  check('and crops exactly those pages', JSON.stringify(cropped) === '[false,true,true,true,false,false,false,false,false,false]', JSON.stringify(cropped));

  // right-clicking a page opens the page menu for the picked pages
  await win.click(thumb(2));
  await win.click(thumb(3), { modifiers: ['Control'] });
  await win.click(thumb(3), { button: 'right' });
  await win.waitForTimeout(300);
  const menu = await win.evaluate(() => (document.getElementById('menus')?.innerText ?? '').split('\n').map((l) => l.trim()).filter(Boolean));
  check('right-click keeps the selection and offers page commands', menu.some((l) => l.includes('حذف')), JSON.stringify(menu));
  await win.screenshot({ path: path.join(shots, 'pages-context-menu-ar.png') });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(200);

  // deleting the picked pages asks first, and empties the selection
  await win.evaluate(() => { void window.__inkleaf.run('delete-pages'); });
  await win.waitForSelector('.modal', { timeout: 5000 });
  await win.evaluate(() => {
    const b = [...document.querySelectorAll('.modal button')].find((x) => /حذف/.test(x.textContent ?? ''));
    b?.click();
  });
  await win.waitForTimeout(500);
  check('Delete takes the picked pages and nothing else', (await win.evaluate(() => window.__inkleaf.getDoc().pages.length)) === 8);
  check('the selection is empty after a delete', (await selected(win)).length === 0);

  // Shift after the anchor page was deleted counts from where it was
  await win.click(thumb(3));
  await win.hover(`${thumb(3)} .thumb-frame`);
  await win.click(`${thumb(3)} [title="حذف الصفحة"], ${thumb(3)} [title="Delete page"]`);
  await win.waitForTimeout(400);
  await win.click(thumb(1), { modifiers: ['Shift'] });
  await win.waitForTimeout(200);
  check('Shift after the anchor page was deleted still takes a range', (await selected(win)).length >= 2, JSON.stringify(await selected(win)));
  check('and nothing threw along the way', errors.length === 0, errors.join('; '));
  await quit(app);
}

// --- Shift with nothing picked yet -----------------------------------------------
console.log('Shift-click with nothing picked yet (fresh document)');
{
  const { app, win } = await launch(doc10);
  await win.click(thumb(4), { modifiers: ['Shift'] });
  await win.waitForTimeout(200);
  check('Shift with nothing picked picks just that page', JSON.stringify(await selected(win)) === '[4]', JSON.stringify(await selected(win)));
  await quit(app);
}

// --- what it looks like -----------------------------------------------------------
console.log('The window: a Ctrl selection and a Shift range');
{
  const { app, win } = await launch(doc10);
  // the classic rail leaves the strip the whole window, so a range fits in one picture
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForTimeout(500);
  const at = (y) => win.evaluate((top) => { document.querySelector('.sidebar-scroll[data-for="pages"]').scrollTop = top; }, y);
  await win.click(thumb(1));
  await win.click(thumb(3), { modifiers: ['Control'] });
  await win.waitForTimeout(300);
  await at(0);
  await win.waitForTimeout(200);
  await win.screenshot({ path: path.join(shots, 'pages-ctrl-selection-ar.png') });
  await win.click(thumb(2));
  await win.click(thumb(4), { modifiers: ['Shift'] });
  await win.waitForTimeout(300);
  await at(190);
  await win.waitForTimeout(200);
  await win.screenshot({ path: path.join(shots, 'pages-shift-range-ar.png') });
  await quit(app);
}

console.log(failures ? `\n${failures} failed` : '\nall good');
process.exit(failures ? 1 : 0);
