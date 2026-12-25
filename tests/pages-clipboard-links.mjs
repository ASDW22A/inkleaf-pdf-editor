// SPDX-License-Identifier: GPL-3.0-or-later
// Copy and Paste in the Pages panel, on documents shaped like real ones, where
// the plain four-page fixture the other pages test uses would never show any of
// this. Three things are checked:
//
//   · a page that carries links, bookmarks and one annotation entry that isn't
//     an annotation copies: the entry is not content, so it must not stop the
//     copy (it used to, and the refusal died silently);
//   · a copy that works lands after the page it was copied from, not after the
//     page the reader happens to be looking at;
//   · a copy the file genuinely refuses (a page out of an XFA form) says so in
//     the window, in words, and leaves the page clipboard empty, instead of the
//     menu going quiet.
//
// The first check needs the export's tolerant pass over a file's annotations;
// on a tree without it that page still refuses, which is the defect this test
// was written for.
//
//   node scripts/build.mjs && xvfb-run -a node tests/pages-clipboard-links.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-pages-links-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/**
 * Five pages. Every page after the first links to the last, and the file has
 * two bookmarks. `junk` adds one annotation entry to page 2 that isn't an
 * annotation at all (a real file has junk in /Annots).
 */
async function fixture(file, { junk = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = [];
  for (let i = 0; i < 5; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 24, font });
    pages.push(page);
  }
  const ctx = pdf.context;
  const last = pages[pages.length - 1];
  for (const page of pages.slice(1)) {
    const link = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [60, 700, 260, 730], Border: [0, 0, 1],
      Dest: [last.ref, 'Fit'],
    }));
    const annots = [link];
    if (junk && page === pages[1]) annots.push(ctx.register(ctx.obj(42)));
    page.node.set(PDFName.of('Annots'), ctx.obj(annots));
  }
  const outlines = ctx.nextRef();
  const start = ctx.register(ctx.obj({ Title: PDFString.of('Start'), Parent: outlines, Dest: [pages[0].ref, 'Fit'] }));
  const end = ctx.register(ctx.obj({ Title: PDFString.of('End'), Parent: outlines, Prev: start, Dest: [last.ref, 'Fit'] }));
  ctx.lookup(start).set(PDFName.of('Next'), end);
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: start, Last: end, Count: PDFNumber.of(2) }));
  pdf.catalog.set(PDFName.of('Outlines'), outlines);
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, { settle = 500 } = {}) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'light' }));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.thumb'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(settle);
  return { app, win, errors };
}

/** Records what the window says it is doing while it works. */
const watch = (win) => win.evaluate(() => {
  window.__busy = [];
  const busy = document.getElementById('busy-text');
  new MutationObserver(() => window.__busy.push(busy.textContent)).observe(busy, { childList: true, characterData: true, subtree: true });
});
const busySaid = (win) => win.evaluate(() => window.__busy ?? []);
const pageCount = (win) => win.evaluate(() => document.querySelectorAll('.thumb').length);
const clipboard = (win) => win.evaluate(() => window.inkleaf.pageClipboard());
const openMenu = async (win, nth) => {
  await win.click(`.thumb:nth-child(${nth})`, { button: 'right' });
  await win.waitForSelector('.menu', { timeout: 10000 });
};
const clickItem = async (win, label) => {
  await win.click(`.menu button:has-text("${label}")`);
  await win.waitForTimeout(400);
};
const modalText = (win) => win.evaluate(() => {
  const backdrop = document.querySelector('.modal-backdrop:not(.closing)');
  if (!backdrop) return null;
  return {
    title: backdrop.querySelector('.modal-title')?.textContent?.trim() ?? '',
    body: backdrop.querySelector('.modal-body')?.textContent?.trim() ?? '',
  };
});
const closeModal = async (win) => {
  await win.click('.modal-backdrop:not(.closing) .modal-actions button');
  await win.waitForTimeout(300);
};

// --- a page with links, bookmarks and one junk annotation entry --------------
{
  console.log('A page with links, bookmarks and a junk annotation entry');
  const { app, win, errors } = await launch(await fixture(path.join(out, 'junk.pdf'), { junk: true }));
  await watch(win);
  const before = await pageCount(win);
  await openMenu(win, 2);
  await clickItem(win, 'Copy');
  await win.waitForTimeout(1500);

  const modal = await modalText(win);
  note('the window said', JSON.stringify(modal));
  check('the junk entry does not stop the copy', modal === null, JSON.stringify(modal));
  const clip = await clipboard(win);
  check('the page is on the page clipboard', clip?.count === 1, JSON.stringify(clip));
  check('the clipboard knows where it goes back', clip?.after === 2, JSON.stringify(clip));
  const log = await busySaid(win);
  check('the window said it was copying while it worked', log.includes('Copying pages…'), JSON.stringify(log));
  check('the document keeps its pages', (await pageCount(win)) === before, `${before} then ${await pageCount(win)}`);
  check('no page errors', errors.length === 0, errors.join(', '));
  // a window with an unsaved change asks before it closes, and a close that
  // waits for an answer nobody gives is what kept this file from finishing
  await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); }).catch(() => {});
  // a close that never comes back must fail the run, not stall it: the
  // process exits at the end either way
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
}

// --- a copy that works lands after the page it came from ---------------------
{
  console.log('A page copied while another page is on screen');
  const { app, win, errors } = await launch(await fixture(path.join(out, 'links.pdf')));
  await watch(win);
  const before = await pageCount(win);

  // copy page 3, whose link to page 5 comes with it
  await openMenu(win, 3);
  await clickItem(win, 'Copy');
  const clip = await clipboard(win);
  check('the page is on the page clipboard', clip?.count === 1, JSON.stringify(clip));
  check('the clipboard knows where it goes back', clip?.after === 3, JSON.stringify(clip));
  check('no dialog', (await modalText(win)) === null);

  // go and read page 1, then paste: the copy must still go after page 3
  await win.click('.thumb:nth-child(1)');
  await win.waitForTimeout(400);
  await openMenu(win, 1);
  await clickItem(win, 'Paste');
  await win.waitForTimeout(900);
  const after = await pageCount(win);
  check('the document grows by one page', after === before + 1, `${before} then ${after}`);

  // read the pages back from the file rather than counting them
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const saved = path.join(out, 'after-paste.pdf');
  fs.writeFileSync(saved, Buffer.from(bytes));
  const order = execFileSync('pdftotext', ['-layout', saved, '-'], { encoding: 'utf8' })
    .split('\f').map((p) => p.trim().split('\n')[0].trim()).filter(Boolean);
  check('the copy sits after the page it was copied from, not after the page on screen',
    order.join('|') === 'Page 1|Page 2|Page 3|Page 3|Page 4|Page 5', order.join('|'));
  check('no page errors', errors.length === 0, errors.join(', '));
  // a window with an unsaved change asks before it closes, and a close that
  // waits for an answer nobody gives is what kept this file from finishing
  await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); }).catch(() => {});
  // a close that never comes back must fail the run, not stall it: the
  // process exits at the end either way
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
}

// --- a copy the file refuses says so ----------------------------------------
{
  console.log('A page the file will not give up');
  // an XFA form is shown and filled here, but its pages cannot be taken out of
  // it: the export says so, and the window must repeat it
  const { app, win, errors } = await launch(path.join(root, 'tests/fixtures/xfa-flow.pdf'), { settle: 1500 });
  await watch(win);
  const before = await pageCount(win);
  await openMenu(win, 1);
  await clickItem(win, 'Copy');
  await win.waitForSelector('.modal-backdrop.show', { timeout: 10000 }).catch(() => {});

  const modal = await modalText(win);
  note('the window said', JSON.stringify(modal));
  check('the copy does not fail silently', !!modal, 'no dialog, no message: the menu went quiet');
  check('it says the pages were not copied', /nothing was copied/i.test(modal?.body ?? ''), modal?.body);
  check('and repeats the way out the export gave', /regular PDF/i.test(modal?.body ?? ''), modal?.body);
  const clip = await clipboard(win);
  check('nothing landed on the page clipboard', clip === null, JSON.stringify(clip));
  const log = await busySaid(win);
  check('the window said it was copying while it worked', log.includes('Copying pages…'), JSON.stringify(log));
  await closeModal(win);
  check('the document keeps its pages', (await pageCount(win)) === before, `${before} then ${await pageCount(win)}`);
  check('no page errors', errors.length === 0, errors.join(', '));
  // a window with an unsaved change asks before it closes, and a close that
  // waits for an answer nobody gives is what kept this file from finishing
  await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); }).catch(() => {});
  // a close that never comes back must fail the run, not stall it: the
  // process exits at the end either way
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
