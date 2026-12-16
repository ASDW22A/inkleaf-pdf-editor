// SPDX-License-Identifier: GPL-3.0-or-later
// Text reflow: editing a line of the page's own prose re-wraps the paragraph
// inside its own block, and the lines below move with it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-reflow.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-reflow-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1200);

const at = (ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);
const marks = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.annots(doc.pages[0].id).map((a) => ({ id: a.id, type: a.type, x: Math.round(a.x), y: Math.round(a.y), wrap: a.wrap && Math.round(a.wrap), size: a.size, text: a.text }));
});
// how many lines the mark lays itself out in, from its own bounds
const height = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  if (!a) return null;
  // the lines the mark lays itself out in, as drawn on the page
  const lines = window.__inkleaf.debug.textLines(a);
  return { lines: lines.length, text: a.text, laid: lines };
});

console.log('\nEditing a line of the page\'s own paragraph');
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
await win.waitForTimeout(300);
// the second line of the paragraph, at y 684
const second = await at(120, 684);
await win.mouse.dblclick(second.x, second.y);
await win.waitForTimeout(1000);
const lifted = await marks();
const paragraph = lifted.find((a) => a.type === 'replace');
const words = (paragraph?.text || '').split(/\s+/).filter(Boolean);
check('editing a line picks up the whole paragraph, not just the line', !!paragraph && words.length > 20 && words[0] === 'The' && /you did\.$/.test((paragraph.text || '').trim()), JSON.stringify(paragraph));
// one flowing string, so a later re-wrap breaks at the width and not at the old breaks
check('and it holds it as one flowing string, not one line per line of the page', !!paragraph && !/\n/.test(paragraph.text), JSON.stringify(paragraph?.text.slice(0, 80)));
check('and it keeps the block\'s own width', paragraph && paragraph.wrap > 300, JSON.stringify({ wrap: paragraph?.wrap }));
check('the size of the letters is the run\'s own', paragraph && paragraph.size === 12, JSON.stringify({ size: paragraph?.size }));
const before = await height();

// --- shorten the paragraph: the lines below move up
await win.keyboard.press('Control+a');
await win.keyboard.type('The hotel keeps a small library.');
await win.waitForTimeout(600);
await win.keyboard.press('Escape');
await win.waitForTimeout(800);
const short = await height();
check('shortened, the paragraph takes fewer lines', short && before && short.lines < before.lines, JSON.stringify({ before: before.lines, short: short.lines }));

// --- lengthen it again: it wraps, in the same block
// the paragraph moved up when it got shorter, so aim at where it is now
const movedTo = (await marks()).find((a) => a.type === 'replace');
const nowAt = await at(movedTo.x + 20, movedTo.y - 6);
await win.mouse.dblclick(nowAt.x, nowAt.y);
await win.waitForTimeout(900);
await win.keyboard.press('Control+a');
await win.keyboard.type('The hotel keeps a small library in the corner of the lobby, and guests are welcome to borrow any book for the length of their stay, and to ask the desk about the ones behind glass.');
await win.waitForTimeout(600);
await win.keyboard.press('Escape');
await win.waitForTimeout(800);
const long = await height();
check('lengthened, the words are all there and it lays out again', long && long.text.includes('behind glass') && long.lines >= 3, JSON.stringify({ lines: long?.lines }));
const box = (await marks()).find((a) => a.type === 'replace');
check('and the block keeps its left margin and width', box && Math.abs(box.wrap - (paragraph?.wrap ?? 0)) <= 1, JSON.stringify({ was: paragraph?.wrap, now: box?.wrap }));

// --- the file has the words, laid out where the screen shows them
const saved = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-reflow-saved-')), 'reflowed.pdf');
const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
fs.writeFileSync(saved, Buffer.from(bytes));
await win.screenshot({ path: '/downloads/reflow-after.png' });
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), saved);
await win.waitForTimeout(2000);
const readBack = await win.evaluate(async () => {
  const doc = window.__inkleaf.getDoc();
  const view = window.__inkleaf.viewer.views.get(doc.pages[0].id);
  await new Promise((r) => setTimeout(r, 300));
  const page = view.pdfPage ?? window.__inkleaf.viewer.views.get(doc.pages[0].id).pdfPage;
  const text = await page.getTextContent();
  return text.items.map((i) => ({ str: i.str, x: Math.round(i.transform[4]), y: Math.round(i.transform[5]) })).filter((i) => i.str.trim());
});
const whole = readBack.map((i) => i.str).join(' ');
check('the saved file carries the new words', whole.includes('behind glass'), JSON.stringify(readBack.slice(0, 6)));
check('and the old words are gone from it, not hidden under a box', !whole.includes('return it to the shelf') && !whole.includes('where you did'), whole.slice(0, 200));
const ys = [...new Set(readBack.map((i) => i.y))].sort((a, b) => b - a);
check('the file draws it on the same number of lines the screen does', ys.length === long?.lines, JSON.stringify({ file: ys.length, screen: long?.lines, baselines: ys }));

// --- the safety rule the other way: a column of separate entries
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), path.join(root, 'tests/fixtures/column.pdf'));
await win.waitForTimeout(1800);
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
await win.waitForTimeout(300);
// where the table's own first words are, from the page's text
const cellPoint = await win.evaluate(async () => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const text = await view.pdfPage.getTextContent();
  const item = text.items.find((i) => i.str && i.str.trim().length > 2);
  const x = item.transform[4] + 6, y = item.transform[5] + 2;
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly, words: item.str };
});
await win.mouse.dblclick(cellPoint.x, cellPoint.y);
await win.waitForTimeout(1200);
const told = await win.evaluate(() => document.body.innerText.includes('will not re-flow'));
const cellMark = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace' || x.type === 'text');
  return a ? { type: a.type, text: a.text, wrap: a.wrap } : null;
});
check('a column of separate entries says the words will not re-flow', told, JSON.stringify(cellMark));
check('and it still edits a line at a time', !!cellMark && !String(cellMark.text).includes('\n'), JSON.stringify(cellMark));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
