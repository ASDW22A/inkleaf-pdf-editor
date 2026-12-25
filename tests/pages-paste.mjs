// SPDX-License-Identifier: GPL-3.0-or-later
// The Pages panel's clipboard, end to end, on a file that carries links:
// a copied page comes back where it was copied from, with everything on it
// still editable, picked once it lands, and without a new file added to the
// document for every paste. Then the thumbnail's own bin and arrows, which are
// about the page they sit on and not about the rest of the selection.
//
// Every one of those is checked in the file that was saved and opened again,
// because that is where a page that came back flat would show.
//
//   node scripts/build.mjs && xvfb-run -a node tests/pages-paste.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-paste-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

// a 10x10 red square, for the picture a pasted page has to bring back editable
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC';

/** Five numbered pages, every one after the first linking to the last. */
async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = [];
  for (let i = 0; i < 5; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 24, font });
    pages.push(page);
  }
  const ctx = pdf.context;
  for (const page of pages.slice(1)) {
    const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [60, 700, 260, 730], Dest: [pages[4].ref, 'Fit'] }));
    page.node.set(PDFName.of('Annots'), ctx.obj([link]));
  }
  const outlines = ctx.nextRef();
  const bm = ctx.register(ctx.obj({ Title: PDFString.of('End'), Parent: outlines, Dest: [pages[4].ref, 'Fit'] }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: bm, Last: bm, Count: 1 }));
  pdf.catalog.set(PDFName.of('Outlines'), outlines);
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
  // the font metrics a text mark is measured with are loaded in the first idle
  // moment after start-up
  await win.waitForTimeout(2500);
  return { app, win, errors };
}

const pages = (win) => win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => ({ id: p.id, src: p.src, index: p.index, rotation: p.rotation })));
const pageCount = (win) => win.evaluate(() => document.querySelectorAll('.thumb').length);
const picked = (win) => win.evaluate(() => [...document.querySelectorAll('.thumb.selected')].map((el) => el.dataset.pageId));
const sourcesNamed = (win, name) => win.evaluate((n) => [...window.__inkleaf.getDoc().sources.values()].filter((s) => s.name === n).length, name);
const marksOn = (win, pageId) => win.evaluate((id) => (window.__inkleaf.getDoc().annots(id) ?? []).map((a) => ({
  type: a.type, text: a.text ?? null, asset: a.asset ?? null, target: a.target ?? null,
})), pageId);
/** What poppler says about the file's annotations while it reads the pages. */
const popplerWarnings = (file) => spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).stderr ?? '';
const openMenu = async (win, nth) => {
  await win.click(`.thumb:nth-child(${nth})`, { button: 'right' });
  await win.waitForSelector('.menu', { timeout: 10000 });
};
const clickItem = async (win, label) => {
  await win.click(`.menu button:has-text("${label}")`);
  await win.waitForTimeout(400);
};
/** Closes the window at once: the app's own closing flow asks to save, which a
 * test with nothing to save should not wait on. */
const quit = async (app) => {
  await app.evaluate(({ app: inner }) => inner.exit(0)).catch(() => {});
  await quit(app);
};
const saveTo = async (win, file) => {
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
};
const textOrder = (file) => execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
  .split('\f').map((p) => p.trim().split('\n')[0].trim()).filter(Boolean);

/** The marks a page carries, made here the way the tools make them. */
const addMarks = (win, nth) => win.evaluate(async ({ nth, png }) => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[nth];
  doc.addAnnot(page.id, {
    id: 'mk-text', type: 'text', x: 80, y: 600, angle: 0, text: 'A box to edit',
    size: 14, font: 'sans', bold: false, italic: false, color: '#111111', w: 140, h: 18,
  });
  doc.addAnnot(page.id, {
    id: 'mk-note', type: 'note', x: 420, y: 700, w: 20, h: 20, text: 'A comment to keep',
    color: '#ffd166', author: 'me', created: Date.now(),
  });
  const asset = await doc.addAsset(png);
  doc.addAnnot(page.id, { id: 'mk-pic', type: 'image', angle: 0, asset: asset.id, x: 220, y: 320, w: 60, h: 60 });
  doc.commit();
  return page.id;
}, { nth, png: PNG });

// --- a copy comes back whole, where it came from, picked ---------------------
const file = path.join(out, 'pasted.pdf');
{
  console.log('Copy a page with a text box, a picture and a comment on it');
  const { app, win, errors } = await launch(await fixture(path.join(out, 'five.pdf')));
  const marked = await addMarks(win, 1);
  await win.waitForTimeout(400);
  note('marks on page 2', JSON.stringify(await marksOn(win, marked)));

  // copy page 2 from the panel's menu
  await openMenu(win, 2);
  await clickItem(win, 'Copy');
  // go and read page 1, then paste with the keys, on the thumbnail that is
  // focused: the copy must still go after the page it was copied from
  await win.click('.thumb:nth-child(1)');
  await win.waitForTimeout(400);
  await win.keyboard.press('Control+v');
  await win.waitForTimeout(1200);

  const list = await pages(win);
  note('pages after the paste', list.map((p) => p.index).join(','));
  check('the document has six pages', (await pageCount(win)) === 6, String(list.length));
  const landed = list[2];
  check('the copy sits after the page it was copied from, not after the page on screen',
    list[2].src !== list[1].src && list[2].index === 0 && list[3].src === list[1].src, JSON.stringify(list.slice(0, 4)));

  const marks = await marksOn(win, landed.id);
  note('marks on the pasted page', JSON.stringify(marks));
  check('the pasted page carries the text box as a text box', marks.some((m) => m.type === 'text' && m.text === 'A box to edit'), JSON.stringify(marks));
  check('the pasted page carries the picture as a picture', marks.some((m) => m.type === 'image'), JSON.stringify(marks));
  check('the pasted page carries the comment as a comment', marks.some((m) => m.type === 'note' && m.text === 'A comment to keep'), JSON.stringify(marks));

  check('the link whose destination stayed behind is not brought across', !marks.some((m) => m.type === 'link'), JSON.stringify(marks));
  check('the pages that came in are the ones picked', (await picked(win)).join() === landed.id, JSON.stringify(await picked(win)));

  // paste the same copy again: one source for it, not one per paste
  await win.keyboard.press('Control+v');
  await win.waitForTimeout(1200);
  check('the document has seven pages', (await pageCount(win)) === 7, String(await pageCount(win)));
  check('one "Copied pages.pdf" in the document, however many pastes', (await sourcesNamed(win, 'Copied pages.pdf')) === 1, String(await sourcesNamed(win, 'Copied pages.pdf')));

  await saveTo(win, file);
  check('no page errors', errors.length === 0, errors.join(', '));

  // --- the same, read back from the saved file ---------------------------------
  console.log('The saved file, opened again');
  const saved = Array.from(fs.readFileSync(file));
  await win.evaluate(async ({ bytes, name }) => {
    await window.__inkleaf.openFile({ name, path: null, data: new Uint8Array(bytes) });
  }, { bytes: saved, name: 'pasted.pdf' });
  await win.waitForFunction(() => window.__inkleaf.tabCount() === 2 && !!window.__inkleaf.getDoc(), null, { timeout: 20000 });
  await win.waitForTimeout(1500);

  const order = textOrder(file);
  note('pages in the saved file', order.join('|'));
  const warnings = popplerWarnings(file);
  note('poppler on the saved file', JSON.stringify(warnings.trim()));
  check('poppler finds no dead annotation destination in the saved file', !/Bad annotation destination/.test(warnings), warnings.trim());
  check('the copies are after page 2, in the order they were pasted', order.join('|') === 'Page 1|Page 2|Page 2|Page 2|Page 3|Page 4|Page 5', order.join('|'));

  const list2 = await pages(win);
  const pasted2 = list2[2];
  const marks2 = await marksOn(win, pasted2.id);
  note('marks read back on the pasted page', JSON.stringify(marks2));
  check('the text box is still a text box that can be edited', marks2.some((m) => m.type === 'text' && m.text === 'A box to edit'), JSON.stringify(marks2));
  check('the picture is still a picture', marks2.some((m) => m.type === 'image' && m.asset), JSON.stringify(marks2));
  check('the comment is still a comment', marks2.some((m) => m.type === 'note' && m.text === 'A comment to keep'), JSON.stringify(marks2));

  // --- the thumbnail's bin: the pages picked, after asking ------------------
  console.log('The bin on a thumbnail, with two pages picked');
  await win.click('.thumb:nth-child(1)');
  await win.click('.thumb:nth-child(2)', { modifiers: ['Control'] });
  await win.waitForTimeout(300);
  note('picked before the bin', JSON.stringify(await picked(win)));
  const before = await pages(win);
  await win.hover('.thumb:nth-child(2)');
  await win.click('.thumb:nth-child(2) .thumb-actions button[title="Delete page"]');
  // more than one page picked: the bin asks first, the way Delete does
  await win.waitForSelector('.modal', { timeout: 10000 });
  const asked = await win.locator('.modal').innerText();
  check('the bin asks before it deletes two pages', /delete 2 pages/i.test(asked), asked);
  await win.click('.modal button:has-text("Delete")');
  await win.waitForTimeout(900);
  const after = await pages(win);
  note('pages after the bin', String(after.length));
  check('the bin deletes the pages that were picked',
    after.length === before.length - 2 && !after.some((p) => p.id === before[0].id || p.id === before[1].id),
    `${before.length} then ${after.length}`);

  // --- the thumbnail's own arrows: the page they sit on ---------------------
  console.log('The arrows on a thumbnail, with two pages picked');
  const turnBefore = await pages(win);
  await win.click('.thumb:nth-child(1)');
  await win.click('.thumb:nth-child(2)', { modifiers: ['Control'] });
  await win.waitForTimeout(300);
  await win.hover('.thumb:nth-child(1)');
  await win.click('.thumb:nth-child(1) .thumb-actions button[title="Rotate right"]');
  await win.waitForTimeout(900);
  const turnAfter = await pages(win);
  check('the arrow turns the page it sits on only',
    turnAfter[0].rotation !== turnBefore[0].rotation && turnAfter[1].rotation === turnBefore[1].rotation,
    JSON.stringify([turnBefore[0].rotation, turnAfter[0].rotation, turnBefore[1].rotation, turnAfter[1].rotation]));

  const again = path.join(out, 'after-bin-and-arrows.pdf');
  await saveTo(win, again);
  const count = Number(execFileSync('qpdf', ['--show-npages', again]).toString().trim());
  check('the saved file has the page the bin left out', count === turnAfter.length, `${count} vs ${turnAfter.length}`);
  check('no page errors after the second round', errors.length === 0, errors.join(', '));
  // the window closes when it closes: the checks above are what this test is for
  await Promise.race([quit(app), new Promise((resolve) => setTimeout(resolve, 4000))]);
}

// --- a copy that carries its own destination ---------------------------------
{
  console.log('Copy a run of pages whose link lands inside the run');
  const { app, win, errors } = await launch(await fixture(path.join(out, 'run.pdf')));
  const before = await pageCount(win);
  // pages 2 to 5: page 2's link lands on page 5, which is in the copy this time
  await win.click('.thumb:nth-child(2)');
  await win.click('.thumb:nth-child(5)', { modifiers: ['Shift'] });
  await win.waitForTimeout(300);
  await openMenu(win, 2);
  await clickItem(win, 'Copy');
  await win.click('.thumb:nth-child(1)');
  await win.waitForTimeout(400);
  await win.keyboard.press('Control+v');
  await win.waitForTimeout(1500);

  const list = await pages(win);
  check('the four copied pages are in', (await pageCount(win)) === before + 4, `${before} then ${list.length}`);
  // the four that came in, in the place they landed: after the last page copied
  const came = list.filter((p) => p.src !== list[0].src);
  const first = came[0];
  const lastPasted = came[came.length - 1];
  const marks = await marksOn(win, first.id);
  note('marks on the pasted page 2', JSON.stringify(marks));
  const link = marks.find((m) => m.type === 'link');
  check('the link comes across', !!link, JSON.stringify(marks));
  check('and lands on the pasted page it pointed at, not on one left behind',
    link?.target?.kind === 'page' && link.target.pageId === lastPasted.id,
    JSON.stringify({ target: link?.target, want: lastPasted.id }));

  const saved = path.join(out, 'run-pasted.pdf');
  await saveTo(win, saved);
  const warnings = popplerWarnings(saved);
  note('poppler on the saved file', JSON.stringify(warnings.trim()));
  check('poppler finds no dead annotation destination', !/Bad annotation destination/.test(warnings), warnings.trim());
  check('no page errors', errors.length === 0, errors.join(', '));
  await Promise.race([quit(app), new Promise((resolve) => setTimeout(resolve, 4000))]);
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
