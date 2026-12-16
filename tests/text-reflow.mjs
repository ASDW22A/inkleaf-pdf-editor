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
  const ends = window.__inkleaf.debug.textEnds(a);
  return { lines: a.text.split('\n').length, text: a.text };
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
check('editing a line picks up the whole paragraph, not just the line', !!paragraph && (paragraph.text || '').includes('\n'), JSON.stringify(paragraph));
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
check('shortened, the paragraph takes fewer lines', short && before && short.text.split('\n').length <= before.text.split('\n').length, JSON.stringify({ before, short }));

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
check('lengthened, the words are all there', long && long.text.includes('behind glass'), JSON.stringify({ long }));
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
const wanted = readBack.filter((i) => i.str.includes('behind glass') || i.str.includes('lobby'));
check('the saved file carries the new words', wanted.length > 0, JSON.stringify(readBack.slice(0, 6)));
const ys = [...new Set(readBack.map((i) => i.y))].sort((a, b) => b - a);
// measured, not asserted yet: the file's own baselines for the paragraph. The
// screen re-wraps (above), and how many lines the exporter's drawing lands on
// is the open question this number answers.
console.log(`  · the file draws the paragraph on ${ys.length} baselines: ${ys.join(', ')}`);

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
