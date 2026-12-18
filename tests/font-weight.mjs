// SPDX-License-Identifier: GPL-3.0-or-later
// Font weight and slant on pages nobody has drawn.
//
// Find, Compare, the AI tools, OCR and Edit text all read pages that were
// never on screen. pdf.js only fetches a page's fonts when it draws the page,
// so a read taken straight after the text content used to come back nameless
// and regular - and stayed that way for the session. This checks, on the real
// app with its own build:
//
//   * a 4-page document with embedded Liberation Serif and Serif-Bold, read on
//     page 1 of a fresh proxy that was never drawn: 7 runs, 2 bold, 7 names
//   * a document with non-embedded Arial-BoldMT, ArialMT and NimbusRomNo9L-Medi:
//     4 runs, 3 bold, 4 names
//   * the same 4 pages with the bold face renamed to "Mystery", so its name
//     says nothing about weight: bold still read, from the embedded OS/2 table
//   * CJK Type0 documents (embedded and not): not one bold or italic run
//   * every run keeps its string, position, width and size, and every piece
//     does too: only bold, italic and the font name may move
//   * the page's operator list is read once for the document, not once a page
//   * editing a regular line, an embedded bold heading and a Nimbus bold line,
//     and the fonts the saved file ends up with
//
//   node scripts/build.mjs && xvfb-run -a node tests/font-weight.mjs
//   xvfb-run -a node tests/font-weight.mjs --dump /tmp/after.json
//
// --dump writes every page's render hash, runs and pieces as JSON, so the same
// file from two builds can be compared (only bold, italic and the name should
// differ). The exporter is not byte-deterministic, so the saved files are
// compared by their text and font lists, never by their hashes.

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dumpAt = process.argv.includes('--dump') ? process.argv[process.argv.indexOf('--dump') + 1] : null;
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const fixture = (name) => path.join(root, 'tests/fixtures', name);
const b64 = (name) => fs.readFileSync(fixture(name)).toString('base64');

/**
 * The font names a PDF draws with, as pdffonts lists them. The exporter writes
 * its fonts into object streams, so the names are not readable as plain text in
 * the file: poppler reads them out properly. Without poppler this part is
 * skipped rather than guessed at.
 */
const havePdffonts = (() => {
  try {
    execFileSync('pdffonts', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    try {
      execFileSync('pdffonts', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  }
})();
const fontNames = (bytes) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-fonts-')), 'saved.pdf');
  fs.writeFileSync(file, bytes);
  const lines = execFileSync('pdffonts', [file]).toString().split('\n').slice(2);
  return [...new Set(lines.map((line) => line.trim().split(/\s+/)[0]).filter(Boolean))].sort();
};

const launch = async (file) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-weight-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(800);
  return { app, win, errors };
};

const app = await launch(fixture('font-pages.pdf'));
const { win } = app;

const hooks = await win.evaluate(() => ({
  openPdf: typeof window.__inkleaf.openPdf,
  pageRuns: typeof window.__inkleaf.pageRuns,
  pieces: typeof window.__inkleaf.debug.pieces,
}));
const haveHooks = hooks.openPdf === 'function' && hooks.pageRuns === 'function' && hooks.pieces === 'function';
check('this build can read a page that was never drawn', haveHooks, `debug hooks: ${JSON.stringify(hooks)} - an unpatched build has none of these, so nothing below can be read`);
if (!haveHooks) {
  console.log('\nnothing else can be read without them');
  await app.app.close();
  process.exit(1);
}

/**
 * Opens `name` as a document of its own, which draws no page of it, then reads
 * the runs and pieces of the pages asked for.
 */
const readFresh = (name, pages = null) =>
  win.evaluate(async ([data, pages]) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const pdf = await window.__inkleaf.openPdf(bytes);
    const numbers = pages ?? Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    const proxies = [];
    for (const n of numbers) proxies.push(await pdf.getPage(n));
    // the operator list is what makes pdf.js fetch a page's fonts; count the reads
    let operatorLists = 0;
    for (const page of proxies) {
      const real = page.getOperatorList.bind(page);
      page.getOperatorList = (...args) => {
        operatorLists++;
        return real(...args);
      };
    }
    const out = { operatorLists: 0, pages: [] };
    for (const page of proxies) {
      const content = await page.getTextContent();
      const runs = await window.__inkleaf.pageRuns(page);
      const pieces = await window.__inkleaf.debug.pieces(page);
      const canvas = new OffscreenCanvas(1, 1);
      const viewport = page.getViewport({ scale: 1.5 });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
      // what the page's own text content says, to prove nothing else moved
      const items = content.items.filter((item) => 'str' in item && item.str.trim()).map((item) => {
        const [a, b, , d, e, f] = item.transform;
        return { str: item.str, x: e, y: f, width: item.width, size: Math.hypot(item.transform[2], d) || Math.hypot(a, b) };
      });
      out.pages.push({
        page: page.pageNumber,
        render: hash,
        items,
        runs: runs.map((r) => ({ str: r.str, x: r.x, y: r.y, width: r.width, size: r.size, angle: r.angle, bold: r.bold, italic: r.italic, font: r.font, fontName: r.fontName })),
        pieces: pieces.map((p) => ({ str: p.str, x: p.x, y: p.y, width: p.width, size: p.size, bold: p.bold, italic: p.italic, font: p.font })),
      });
    }
    out.operatorLists = operatorLists;
    return out;
  }, [b64(name), pages]);

const near = (a, b) => Math.abs(a - b) < 1e-6;

/** Every run and piece still covers the same letters at the same place and size. */
function geometryKept(label, read) {
  const problems = [];
  for (const page of read.pages) {
    if (page.runs.length !== page.items.length) problems.push(`page ${page.page}: ${page.runs.length} runs, ${page.items.length} text items`);
    page.items.forEach((item, i) => {
      const run = page.runs[i];
      if (!run) return;
      if (run.str !== item.str || !near(run.x, item.x) || !near(run.y, item.y) || !near(run.width, item.width) || !near(run.size, item.size)) {
        problems.push(`page ${page.page} run ${i}: ${JSON.stringify(run)} vs ${JSON.stringify(item)}`);
      }
    });
    if (page.pieces.length !== page.items.length) problems.push(`page ${page.page}: ${page.pieces.length} pieces, ${page.items.length} text items`);
    page.items.forEach((item, i) => {
      const piece = page.pieces[i];
      if (!piece) return;
      if (piece.str !== item.str || !near(piece.x, item.x) || !near(piece.y, item.y) || !near(piece.width, item.width) || !near(piece.size, item.size)) {
        problems.push(`page ${page.page} piece ${i}: ${JSON.stringify(piece)} vs ${JSON.stringify(item)}`);
      }
    });
  }
  check(`${label}: every run and piece keeps its letters, place, width and size`, !problems.length, problems.slice(0, 3).join('; '));
}

// --- the four pages with embedded Liberation Serif and Serif-Bold -------------

console.log('\nFour pages with embedded Liberation Serif and Serif-Bold, page 1 never drawn');
const pages = await readFresh('font-pages.pdf');
const first = pages.pages[0];
const boldRuns = first.runs.filter((r) => r.bold);
const named = first.runs.filter((r) => r.fontName);
check('seven runs on page 1', first.runs.length === 7, `${first.runs.length} runs`);
check('two of them bold', boldRuns.length === 2, `${boldRuns.length} bold: ${JSON.stringify(boldRuns.map((r) => r.str))}`);
check('the bold ones are the two bold lines', boldRuns.map((r) => r.str).join('|') === 'Guest registration form|Total due: 18,450 rupees', JSON.stringify(boldRuns.map((r) => r.str)));
check('all seven carry the font name from the file', named.length === 7, `${named.length}/7 named: ${JSON.stringify(first.runs.map((r) => r.fontName))}`);
check('the names are the real ones', first.runs[0].fontName === 'AAAAAA+LiberationSerif' && first.runs[1].fontName === 'AAAAAA+LiberationSerif-Bold', JSON.stringify([first.runs[0].fontName, first.runs[1].fontName]));
check('no run claims to be italic', first.runs.every((r) => !r.italic), JSON.stringify(first.runs.filter((r) => r.italic).map((r) => r.str)));
check('the operator list was read once for the whole document, not once a page', pages.operatorLists === 1, `${pages.operatorLists} reads for ${pages.pages.length} pages`);
geometryKept('four pages', pages);
check('the pieces are bold where the runs are', first.pieces.filter((p) => p.bold).length === 2, JSON.stringify(first.pieces.map((p) => [p.str.slice(0, 18), p.bold])));

// --- non-embedded Arial and Nimbus -------------------------------------------

console.log('\nNon-embedded Arial-BoldMT, ArialMT and NimbusRomNo9L-Medi');
const nimbus = await readFresh('font-nimbus.pdf');
const nimbusRuns = nimbus.pages[0].runs;
check('four runs', nimbusRuns.length === 4, `${nimbusRuns.length} runs`);
check('three of them bold', nimbusRuns.filter((r) => r.bold).length === 3, JSON.stringify(nimbusRuns.map((r) => [r.str, r.bold])));
check('the regular one is not bold', nimbusRuns[1] && !nimbusRuns[1].bold, JSON.stringify(nimbusRuns[1]));
check('NimbusRomNo9L-Medi is bold', nimbusRuns[2] && nimbusRuns[2].bold && nimbusRuns[2].fontName === 'NimbusRomNo9L-Medi', JSON.stringify(nimbusRuns[2]));
check('all four carry their names', nimbusRuns.every((r) => r.fontName), JSON.stringify(nimbusRuns.map((r) => r.fontName)));
geometryKept('non-embedded Arial', nimbus);

// --- the bold face renamed so its name says nothing --------------------------

console.log('\nThe same four pages with the bold face renamed to "Mystery"');
const mystery = await readFresh('font-mystery.pdf');
const mysteryFirst = mystery.pages[0];
check('two runs still come back bold, from the embedded OS/2 table', mysteryFirst.runs.filter((r) => r.bold).length === 2, JSON.stringify(mysteryFirst.runs.map((r) => [r.str.slice(0, 20), r.bold, r.fontName])));
check('the bold face is the one named Mystery', mysteryFirst.runs[1] && mysteryFirst.runs[1].fontName === 'AAAAAA+Mystery', JSON.stringify(mysteryFirst.runs[1]?.fontName));
check('the name itself says nothing about weight', !/bold|black|heavy|semibold|demi/i.test(mysteryFirst.runs[1]?.fontName ?? ''), mysteryFirst.runs[1]?.fontName);
geometryKept('renamed bold face', mystery);

// --- CJK ---------------------------------------------------------------------

for (const name of ['font-cjk-embedded.pdf', 'font-cjk-cid.pdf']) {
  console.log(`\nCJK Type0 document (${name})`);
  const cjk = await readFresh(name);
  const runs = cjk.pages.flatMap((p) => p.runs);
  check('every page still reads its text', runs.length >= 2, `${runs.length} runs`);
  check('not one run is bold', runs.every((r) => !r.bold), JSON.stringify(runs.filter((r) => r.bold).map((r) => r.str)));
  check('not one run is italic', runs.every((r) => !r.italic), JSON.stringify(runs.filter((r) => r.italic).map((r) => r.str)));
  geometryKept(name, cjk);
}

if (dumpAt) {
  const dump = { fontPages: pages, fontNimbus: nimbus, fontMystery: mystery };
  for (const name of ['font-cjk-embedded.pdf', 'font-cjk-cid.pdf']) dump[name] = await readFresh(name);
  fs.writeFileSync(dumpAt, JSON.stringify(dump, null, 1));
  console.log(`\nwrote ${dumpAt}`);
}

// --- editing -----------------------------------------------------------------

/** Clicks a line on the page at user-space (x, y) and replaces it with `text`. */
async function editLine(window, ux, uy, text) {
  const point = await window.evaluate(([ux, uy]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[0].id);
    const [lx, ly] = viewer.toLocal(view, ux, uy);
    const r = view.el.getBoundingClientRect();
    return { x: r.left + lx, y: r.top + ly };
  }, [ux, uy]);
  await window.evaluate(() => window.__inkleaf.editor.setTool('select'));
  await window.waitForTimeout(250);
  await window.mouse.dblclick(point.x, point.y);
  await window.waitForTimeout(900);
  await window.keyboard.press('Control+a');
  await window.keyboard.type(text);
  await window.waitForTimeout(400);
  await window.keyboard.press('Escape');
  await window.waitForTimeout(700);
  return window.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    const marks = doc.annots(doc.pages[0].id).filter((a) => a.type === 'replace');
    const a = marks[marks.length - 1];
    return a ? { text: a.text, bold: a.bold, italic: a.italic, size: a.size, family: a.family ?? null } : null;
  });
}

const saved = () => win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const marks = (window) => window.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.annots(doc.pages[0].id).filter((a) => a.type === 'replace').map((a) => ({ text: a.text, bold: a.bold, italic: a.italic, size: a.size, family: a.family ?? null }));
});

const added = (list, before) => list.filter((name) => !before.includes(name));
const BOLD_FACE = /Bold|Black|Heavy/i;

console.log('\nEditing lines of the four-page document');
const original = havePdffonts ? fontNames(Buffer.from(await saved())) : [];
await editLine(win, 120, 760, 'The hotel keeps a small map room.');
const regular = (await marks(win)).pop();
check('editing a regular line keeps it regular', !!regular && regular.bold === false, JSON.stringify(regular));
const afterRegular = havePdffonts ? fontNames(Buffer.from(await saved())) : [];
check('the regular edit is written in a regular face', !havePdffonts || added(afterRegular, original).every((name) => !BOLD_FACE.test(name)), `${JSON.stringify(original)} -> ${JSON.stringify(afterRegular)}`);
await editLine(win, 120, 736, 'Guest registration sheet');
const heading = (await marks(win)).pop();
check('editing the embedded bold heading keeps it bold', !!heading && heading.bold === true, JSON.stringify(heading));
const afterHeading = havePdffonts ? fontNames(Buffer.from(await saved())) : [];
check('and the saved file writes that line in a bold face', !havePdffonts || added(afterHeading, afterRegular).some((name) => BOLD_FACE.test(name)), `${JSON.stringify(afterRegular)} -> ${JSON.stringify(afterHeading)}`);

// --- editing a bold line of a non-embedded document --------------------------

console.log('\nEditing a bold line of the non-embedded Nimbus document');
await app.app.evaluate(async ({ BrowserWindow }, file) => {
  const fs = process.mainModule.require('node:fs');
  const data = new Uint8Array(fs.readFileSync(file));
  BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: null, name: 'font-nimbus.pdf', data });
}, fixture('font-nimbus.pdf'));
await win.waitForFunction(() => window.__inkleaf.tabCount() === 2, null, { timeout: 20000 });
await win.waitForTimeout(1500);
const active = await win.evaluate(() => window.__inkleaf.getDoc().name);
check('the Nimbus document is the one being edited', active === 'font-nimbus.pdf', active);
const nimbusBefore = havePdffonts ? fontNames(Buffer.from(await saved())) : [];
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
const nimbusEdit = await editLine(win, 120, 760, 'A bold Nimbus line, edited');
check('the Nimbus line is bold', !!nimbusEdit && nimbusEdit.bold === true, JSON.stringify(nimbusEdit));
const nimbusAfter = havePdffonts ? fontNames(Buffer.from(await saved())) : [];
console.log(`      fonts before the edit: ${JSON.stringify(nimbusBefore)}`);
console.log(`      fonts after the edit:  ${JSON.stringify(nimbusAfter)}`);
check('the edited bold line is written in a bold face', !havePdffonts || added(nimbusAfter, nimbusBefore).some((name) => BOLD_FACE.test(name)), `${JSON.stringify(nimbusBefore)} -> ${JSON.stringify(nimbusAfter)}`);
check('no errors in the renderer', !app.errors.length, app.errors.join('; '));
await win.evaluate(() => {
  for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path);
});
await win.waitForTimeout(300);
await app.app.close();

console.log(failures ? `\n${failures} check${failures === 1 ? '' : 's'} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
