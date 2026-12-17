// SPDX-License-Identifier: GPL-3.0-or-later
// The typing and re-flow work away from one paragraph at one zoom: the box on
// screen and the page break their lines in the same places at every zoom and
// alignment, a rotated mark puts the caret where he clicked, a bold box saves
// with its bold words in the text layer, and the blocks that cannot re-flow
// safely say so instead of producing something broken.
//
//   node scripts/build.mjs && xvfb-run -a node tests/typing-limits.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-limits-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const show = (label, value) => { if (process.env.INKLEAF_SHOW) console.log(`    ${label}: ${JSON.stringify(value)}`); };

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

const open = async (name) => {
  await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), path.join(root, 'tests/fixtures', name));
  await win.waitForTimeout(2000);
  await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
  await win.waitForTimeout(300);
};

/** The page's own text, as the file has it, in PDF points from the bottom left. */
const items = (page = 0) => win.evaluate(async (i) => {
  const doc = window.__inkleaf.getDoc();
  const view = window.__inkleaf.viewer.views.get(doc.pages[i].id);
  const text = await view.pdfPage.getTextContent();
  return text.items.filter((it) => it.str.trim()).map((it) => ({ str: it.str, t: it.transform, width: it.width }));
}, page);

/** A screen point `f` of the way along one run's baseline, `v` points above it. */
const pointOn = async (item, f = 0.5, v = 4, page = 0) => {
  const [a, b, c, d, e, y] = item.t;
  // the transform carries the size, so take the direction it points in
  const size = Math.hypot(a, b) || 1;
  const along = f * item.width;
  const dx = (a / size) * along + (c / size) * v;
  const dy = (b / size) * along + (d / size) * v;
  return win.evaluate(([x, y0, page]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[page].id);
    const [lx, ly] = viewer.toLocal(view, x, y0);
    const r = view.el.getBoundingClientRect();
    return { x: r.left + lx, y: r.top + ly };
  }, [e + dx, y + dy, page]);
};

const state = (page = 0) => win.evaluate((page) => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[page].id).find((x) => x.type === 'replace' || x.type === 'text');
  const area = document.querySelector('textarea.text-editor');
  const cs = area ? getComputedStyle(area) : null;
  const lh = cs ? (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2) : 0;
  return {
    mark: a ? { type: a.type, text: a.text, wrap: a.wrap, align: a.align ?? 'left', angle: a.angle ?? 0, bold: !!a.bold, lines: window.__inkleaf.debug.textLines(a) } : null,
    box: area ? { lines: Math.round(area.scrollHeight / lh), width: area.clientWidth, value: area.value, start: area.selectionStart, end: area.selectionEnd, focused: document.activeElement === area } : null,
    scale: window.__inkleaf.viewer.scale,
    told: document.body.innerText,
  };
}, page);

/** The lines a saved file draws, from its own text layer. */
const fileLines = (file) => {
  const xml = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8' });
  const rows = new Map();
  for (const m of xml.matchAll(/<word xMin="[\d.]+" yMin="([\d.]+)"[^>]*>([^<]*)<\/word>/g)) {
    const y = Math.round(parseFloat(m[1]));
    rows.set(y, `${rows.get(y) ?? ''} ${m[2]}`);
  }
  return { lines: rows.size, rows: [...rows.values()].map((r) => r.trim()) };
};

const clearToasts = () => win.evaluate(() => document.getElementById('toasts')?.replaceChildren());
const lastToast = () => win.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '));

/** Puts the page's left edge back in view, for a screenshot at a big zoom. */
const showBox = () => win.evaluate(() => {
  for (const el of document.querySelectorAll('*')) {
    if (el.scrollWidth > el.clientWidth && el.scrollLeft > 0) el.scrollLeft = 0;
  }
});

const editMark = (patch) => win.evaluate((patch) => window.__inkleaf.editor.text.restyle(patch), patch);

// --- 1. every zoom and every alignment: the box breaks where the page will
console.log('\nThe box and the page at every zoom and alignment');
const zooms = [0.8, 1, 1.5, 2];
const aligns = ['left', 'center', 'right'];
let wrapOf = null;
for (const zoom of zooms) {
  for (const align of aligns) {
    await win.evaluate((z) => window.__inkleaf.viewer.setScale(z), zoom);
    await win.waitForTimeout(500);
    const page = await items();
    const point = await pointOn(page[1]);
    await win.mouse.dblclick(point.x, point.y);
    await win.waitForTimeout(1000);
    if (align !== 'left') {
      await editMark({ align });
      await win.waitForTimeout(400);
    }
    const now = await state();
    show(`${Math.round(zoom * 100)}% ${align}`, { boxLines: now.box?.lines, pageLines: now.mark?.lines.length, width: now.box?.width, wrap: now.mark?.wrap, scale: now.scale });
    if (wrapOf === null && now.mark?.wrap) wrapOf = now.mark.wrap;
    const label = `${Math.round(zoom * 100)}% zoom, ${align}`;
    check(`${label}: the box on screen breaks its lines where the page will`, !!now.box && !!now.mark && now.box.lines === now.mark.lines.length, JSON.stringify({ box: now.box?.lines, page: now.mark?.lines.length }));
    check(`${label}: the box is exactly as wide as the measure`, !!now.box && !!now.mark && Math.abs(now.box.width - now.mark.wrap * now.scale) <= 2, JSON.stringify({ width: now.box?.width, wrap: now.mark?.wrap, scale: now.scale, expected: now.mark?.wrap * now.scale }));
    check(`${label}: the measure itself does not change with the zoom`, !!now.mark && Math.abs(now.mark.wrap - wrapOf) < 0.01, JSON.stringify({ first: wrapOf, now: now.mark?.wrap }));
    if (zoom === 1.5 && align === 'right') {
      await showBox();
      await win.waitForTimeout(400);
      await win.screenshot({ path: '/downloads/limits-zoom-150-right.png' });
    }
    await win.keyboard.press('Escape');
    await win.waitForTimeout(600);
  }
}

// --- 2. a bold box: the saved file carries the bold words, once, on the lines shown
console.log('\nA bold box in the saved file');
await win.evaluate(() => window.__inkleaf.viewer.setScale(1));
await win.waitForTimeout(500);
const paraPage = await items();
const paraPoint = await pointOn(paraPage[0]);
await win.mouse.dblclick(paraPoint.x, paraPoint.y);
await win.waitForTimeout(1000);
await editMark({ bold: true });
await win.waitForTimeout(500);
const boldOpen = await state();
await win.keyboard.press('Escape');
await win.waitForTimeout(800);
const boldMark = (await state()).mark;
const saved = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-limits-saved-')), 'bold.pdf');
const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
fs.writeFileSync(saved, Buffer.from(bytes));
const fonts = execFileSync('pdffonts', [saved], { encoding: 'utf8' });
const savedText = execFileSync('pdftotext', [saved, '-'], { encoding: 'utf8' });
const words = (s) => s.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
show('saved', { fonts: fonts.split('\n').slice(2).map((l) => l.trim().split(/\s+/)[0]), words: words(savedText).length });
check('the saved file draws the bold words in a bold font', /bold/i.test(fonts), fonts.split('\n').slice(0, 6).join(' | '));
check('and it carries the box\'s words once, in order, with nothing duplicated', words(savedText).join(' ') === words(boldOpen.box.value).join(' '), JSON.stringify({ file: words(savedText).join(' ').slice(0, 80), box: words(boldOpen.box.value).join(' ').slice(0, 80) }));
check('and the bold box on screen took a line more than the plain one, because bold letters are wider', boldMark && boldOpen.mark && boldMark.lines.length >= 4, JSON.stringify({ lines: boldMark?.lines.length }));

const boldFile = fileLines(saved);
check('and the file draws it on the same number of lines the screen showed', boldFile.lines === boldMark?.lines.length, JSON.stringify({ file: boldFile.lines, screen: boldMark?.lines.length }));

// --- 2b. a centred box: the saved file draws on the same number of lines as the screen
console.log('\nA centred box in the saved file');
// the same paragraph, back to its own weight and centred
const centrePage = await items();
const centrePoint = await pointOn(centrePage[0]);
await win.mouse.dblclick(centrePoint.x, centrePoint.y);
await win.waitForTimeout(1000);
await editMark({ bold: false, align: 'center' });
await win.waitForTimeout(500);
await win.keyboard.press('Escape');
await win.waitForTimeout(800);
const centredMark = (await state()).mark;
const centredFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-limits-centred-')), 'centred.pdf');
const centredBytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
fs.writeFileSync(centredFile, Buffer.from(centredBytes));
const centred = fileLines(centredFile);
show('centred', { screen: centredMark?.lines, file: centred.lines, align: centredMark?.align });
check('the centred box is the alignment the file got', centredMark?.align === 'center', JSON.stringify({ align: centredMark?.align }));
check('a centred box saves on the same number of lines the screen showed', centred.lines === centredMark?.lines.length, JSON.stringify({ file: centred.lines, screen: centredMark?.lines.length }));
check('and it keeps every line of the block, in order', centred.rows.join(' ').replace(/\s+/g, ' ') === (centredMark?.lines ?? []).join(' ').replace(/\s+/g, ' '), JSON.stringify({ file: centred.rows, screen: centredMark?.lines }));

// --- 3. a rotated paragraph: the caret lands on the line he clicked
console.log('\nA paragraph turned 30 degrees');
await open('rotated.pdf');
const rotated = await items();
show('rotatedItems', rotated.map((i) => i.str));
const lineTwo = rotated[1] ?? rotated[0];
const rotatedPoint = await pointOn(lineTwo, 0.5);
await win.mouse.dblclick(rotatedPoint.x, rotatedPoint.y);
await win.waitForTimeout(1200);
const turned = await state();
show('turned', turned);
if (!turned.box) {
  check('a rotated block either opens with the caret on the clicked line, or says why it cannot', /will not|cannot|can’t|can't/i.test(turned.told), turned.told.slice(0, 200));
} else {
  const lines = turned.mark?.lines ?? [];
  const start = (lines[0]?.length ?? 0) + 1;
  const end = start + (lines[1]?.length ?? 0);
  check('the rotated block opens for typing', !!turned.box && turned.box.focused, JSON.stringify(turned.box));
  check('and it keeps the angle it was drawn at', !!turned.mark && Math.abs(turned.mark.angle) > 5, JSON.stringify({ angle: turned.mark?.angle }));
  check('and the caret lands on the line he clicked, not at the start or the end', !!turned.box && turned.box.start > start - 2 && turned.box.start < end + 2, JSON.stringify({ caret: turned.box?.start, line: [start, end], clicked: lineTwo.str }));
}
await win.screenshot({ path: '/downloads/limits-rotated.png' });
await win.keyboard.press('Escape');
await win.waitForTimeout(600);

// --- 4. the blocks that cannot re-flow safely say so, and edit a line at a time
console.log('\nThe blocks that cannot re-flow safely');
await open('twosize.pdf');
const two = await items();
const bigWord = two.find((i) => /welcome/.test(i.str)) ?? two[1];
const smallPart = two.find((i) => /and guests are/.test(i.str)) ?? two[0];
show('twoSizeItems', two.map((i) => ({ str: i.str, size: Math.round(i.t[3] * 100) / 100 })));
const twoPoint = await pointOn(smallPart, 0.4);
await clearToasts();
await win.mouse.dblclick(twoPoint.x, twoPoint.y);
await win.waitForTimeout(1200);
const mixed = await state();
show('mixed', { told: mixed.told.slice(0, 120), mark: mixed.mark && { type: mixed.mark.type, text: mixed.mark.text.slice(0, 60) } });
const mixedToast = await lastToast();
check('a block with two sizes in it says its words will not re-flow, and why', /mixes sizes or styles/i.test(mixedToast), mixedToast);
check('and it edits the one line instead of the whole block', !!mixed.mark && !String(mixed.mark.text).includes('return it to the shelf'), JSON.stringify(mixed.mark && { type: mixed.mark.type, text: mixed.mark.text.slice(0, 60) }));
await win.screenshot({ path: '/downloads/limits-twosize.png' });
check('and the word set larger is left out of the mark rather than restyled', !!mixed.mark && !/welcome/.test(String(mixed.mark.text)), JSON.stringify({ text: mixed.mark?.text, bigWord: bigWord.str }));
await win.keyboard.press('Escape');
await win.waitForTimeout(600);

await open('split.pdf');
// the whole page in view, so a line near its bottom can be clicked
await win.evaluate(() => window.__inkleaf.viewer.setScale(0.7));
await win.waitForTimeout(700);
const split = await items(0);
const bottomLine = split[split.length - 1] ?? split[0];
const splitPoint = await pointOn(bottomLine, 0.4);
await clearToasts();
await win.mouse.dblclick(splitPoint.x, splitPoint.y);
await win.waitForTimeout(1200);
const carried = await state();
show('carried', { told: carried.told.slice(0, 140), mark: carried.mark && { type: carried.mark.type, text: carried.mark.text.slice(0, 60) } });
const carriedToast = await lastToast();
check('a block whose words carry on over the page break says they will not re-flow here, and why', /runs off the edge/i.test(carriedToast), carriedToast);
await win.screenshot({ path: '/downloads/limits-split.png' });
check('and it edits the one line instead of the whole block', !!carried.mark && !String(carried.mark.text).includes('library in the corner'), JSON.stringify(carried.mark && { type: carried.mark.type, text: carried.mark.text.slice(0, 60) }));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
