// SPDX-License-Identifier: GPL-3.0-or-later
// Review > Comments > Typewriter and Textbox, and Pages > Crop > Flatten.
//
// The three were gaps with a dashed square. Typewriter and Textbox are the text
// mark the app already has, read two ways: no frame and no width of its own, or
// a frame round words that wrap to the box that was dragged out. Flatten is the
// real thing: every mark that is still a PDF annotation is drawn into the page
// and taken out of /Annots, and the words stay findable afterwards.
//
//   node scripts/build.mjs && xvfb-run -a node tests/ribbon-text-flatten.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFHexString, PDFName, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-slice4-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const TYPED = 'Typed straight onto the page';
const BOXED = 'Words that wrap inside the box';
const OTHER = 'Flat text stays findable';

// --- a page of words, and two marks another app left in the file -------------
const file = path.join(out, 'page.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('The quick brown fox jumps over the lazy dog', { x: 60, y: 780, size: 16, font });

  const ctx = pdf.context;
  // a square: a drawn shape, the kind another app leaves behind
  const squareBox = ctx.stream('q 0.85 0.2 0.2 RG 2 w 2 2 96 56 re S Q', {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 100, 60],
  });
  const square = ctx.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [60, 660, 160, 720], F: 4,
    T: PDFHexString.fromText('Another App'),
  });
  square.set(PDFName.of('AP'), ctx.obj({ N: ctx.register(squareBox) }));
  page.node.addAnnot(ctx.register(square));

  // a text box another app wrote: its words live in an appearance stream, so
  // flattening it has to leave them findable
  const words = ctx.stream(`q BT /F1 11 Tf 4 18 Td (${OTHER}) Tj ET Q`, {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 240, 40],
    Resources: { Font: { F1: font.ref } },
  });
  const free = ctx.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [60, 580, 300, 620], F: 4,
    Contents: PDFHexString.fromText(OTHER), DA: '/Helv 11 Tf 0 g',
    T: PDFHexString.fromText('Another App'),
  });
  free.set(PDFName.of('AP'), ctx.obj({ N: ctx.register(words) }));
  page.node.addAnnot(ctx.register(free));

  fs.writeFileSync(file, await pdf.save());
}

// --- what a PDF reader sees in a saved file ---------------------------------
/** The annotations on its pages, the rectangles stroked into the page, and its words. */
const readPdf = (bytes, name) => {
  const saved = path.join(out, name);
  fs.writeFileSync(saved, Buffer.from(bytes));
  const marks = JSON.parse(execFileSync('python3', ['-c', `
import sys, json, re, pikepdf
pdf = pikepdf.open(sys.argv[1])
kinds, strokes, frames = [], 0, 0
for page in pdf.pages:
    if '/Annots' in page:
        for a in page['/Annots']:
            if '/Subtype' in a: kinds.append(str(a['/Subtype']).lstrip('/'))
    if '/Contents' not in page: continue
    data = page.Contents.read_bytes() if isinstance(page.Contents, pikepdf.Stream) else b''.join(s.read_bytes() for s in page.Contents)
    text = data.decode('latin-1')
    strokes += len(re.findall(r'(?<![A-Za-z])S(?![A-Za-z])', text))
    frames += len(re.findall(r'(?<![A-Za-z])h(?![A-Za-z])[^A-Za-z]*?(?<![A-Za-z])S(?![A-Za-z])', text))
print(json.dumps({'annots': kinds, 'strokes': strokes, 'frames': frames}))
`, saved], { encoding: 'utf8' }).trim());
  return { ...marks, words: execFileSync('pdftotext', [saved, '-'], { encoding: 'utf8' }) };
};

const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(out, 'p-')) } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1440, height: 960 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
// the ribbon is drawn a moment after the page: wait for it rather than for a clock
await win.waitForSelector('.rb-tab[data-tab="review"]', { timeout: 30000 });
await win.waitForTimeout(400);

/** Where a point of the page is on the screen, as a person would click it. */
const at = (ux, uy) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);

const press = async (selector, what) => {
  const el = await win.$(selector);
  check(`the ribbon has ${what}`, !!el);
  if (!el) return false;
  await el.click();
  await win.waitForTimeout(350);
  return true;
};

const marks = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.annots(doc.pages[0].id).map((a) => ({
    type: a.type, text: a.text ?? null,
    border: a.border ? a.border.width : null,
    wrap: a.wrap ?? null, kind: a.kind ?? null,
  }));
});
const saved = () => win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));

console.log('The three controls are on the ribbon');
const review = await press('.rb-tab[data-tab="review"]', 'the Review tab');
const typewriter = review && await press('[data-tool="typewriter"]', 'Typewriter');
const textbox = review && await press('[data-tool="textbox"]', 'Textbox');
// a gap is a name over a dashed square: nothing to press, and nothing happens
check('Typewriter is a button, not a gap', !(await win.$('.rb-gap[aria-disabled="true"] .rb-label:has-text("Typewriter")')));
const pages = await press('.rb-tab[data-tab="pages"]', 'the Pages tab');
const flatten = pages && await press('[data-command="flatten"]', 'Flatten');

if (!typewriter || !textbox || !flatten) {
  console.log('\nthe three controls are not all there: nothing more to check');
  check('no page errors', errors.length === 0, errors.join(', '));
  await app.close().catch(() => {});
  process.exit(1);
}

console.log('\nTypewriter: click anywhere and type');
await press('.rb-tab[data-tab="review"]', 'the Review tab');
await press('[data-tool="typewriter"]', 'Typewriter');
{
  const p = await at(120, 720);
  await win.mouse.click(p.x, p.y);
  await win.waitForTimeout(400);
  check('a box opens for typing', !!(await win.$('.text-editor')));
  await win.keyboard.type(TYPED);
  await win.waitForTimeout(250);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(350);
}

console.log('\nTextbox: drag a box, then type inside it');
await press('.rb-tab[data-tab="review"]', 'the Review tab');
await press('[data-tool="textbox"]', 'Textbox');
{
  const from = await at(120, 660);
  const to = await at(380, 620);
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  await win.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await win.mouse.move(to.x, to.y, { steps: 4 });
  await win.mouse.up();
  await win.waitForTimeout(400);
  check('a box opens for typing', !!(await win.$('.text-editor')));
  await win.keyboard.type(BOXED);
  await win.waitForTimeout(250);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(350);
}

{
  const list = await marks();
  const typed = list.find((a) => a.text === 'Typed straight onto the page');
  const boxed = list.find((a) => a.text === 'Words that wrap inside the box');
  check('the Typewriter leaves words with no frame', !!typed && !typed.border && !typed.wrap, JSON.stringify(typed));
  check('the Textbox leaves words inside a frame', !!boxed && !!boxed.border && !!boxed.wrap, JSON.stringify(boxed));
}

console.log('\nA text mark to flatten, on the words the page already had');
{
  // the page's own words are selectable with Select in hand, and with nothing else
  await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
  await win.waitForTimeout(250);
  await win.evaluate(async () => {
    const span = document.querySelector('.page-text-layer')?.querySelector('span');
    if (!span) return;
    const range = document.createRange();
    range.selectNodeContents(span);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await new Promise((r) => setTimeout(r, 250));
  });
  await press('.rb-tab[data-tab="review"]', 'the Review tab');
  await press('[data-command="underline-text"]', 'Underline');
  await win.waitForTimeout(300);
  check('the words are underlined', (await marks()).some((a) => a.type === 'markup' && a.kind === 'underline'));
}

console.log('\nBefore Flatten: the marks are still annotations in the file');
{
  const before = readPdf(await saved(), 'before.pdf');
  // a plain save already draws another app's marks into the page (they are read
  // as marks and painted, and the objects they came from go); what a plain save
  // leaves as annotations is InkLeaf's own text marks
  check('the underline is still an annotation', before.annots.includes('Underline'), before.annots.join(','));
  check('the other app’s words are in the page already', before.words.includes(OTHER), JSON.stringify(before.words.slice(0, 200)));
  check('the typed words are in the file as text', before.words.includes(TYPED), JSON.stringify(before.words.slice(0, 200)));
  check('the boxed words are in the file as text', before.words.includes(BOXED), JSON.stringify(before.words.slice(0, 200)));
  check('the Text box’s frame is stroked into the page', before.frames > 0, `${before.frames} frames of ${before.strokes} strokes`);
}

console.log('\nFlatten');
{
  await press('.rb-tab[data-tab="pages"]', 'the Pages tab');
  await press('[data-command="flatten"]', 'Flatten');
  // the document has changes in it, so it asks first: the history that could
  // take them back cannot come across the flattened copy
  const go = await win.$('.modal-actions .btn-primary');
  check('it asks before flattening a changed document', !!go);
  if (go) await go.click();
  await win.waitForTimeout(2500);
}

// the flattened file is the one the tab was opened from, so it is read here
// rather than written out again
const flat = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return { name: doc.name, bytes: Array.from(doc.sources.get(doc.mainSource).bytes), marks: doc.annots(doc.pages[0].id).length };
});
check('the flattened copy is in the same tab', flat.name === 'page.pdf', flat.name);
check('no marks are left to edit', flat.marks === 0, `${flat.marks} marks`);
{
  const after = readPdf(flat.bytes, 'flat.pdf');
  check('not one annotation is left in the file', after.annots.length === 0, after.annots.join(',') || 'none');
  check('the typed words are still in the page', after.words.includes(TYPED), JSON.stringify(after.words.slice(0, 300)));
  check('the boxed words are still in the page', after.words.includes(BOXED), JSON.stringify(after.words.slice(0, 300)));
  check('the other app’s words are in the page too', after.words.includes(OTHER), JSON.stringify(after.words.slice(0, 300)));
  check('the page’s own words are untouched', after.words.includes('The quick brown fox'), JSON.stringify(after.words.slice(0, 300)));
  check('the Text box’s frame is still drawn', after.frames > 0, `${after.frames} frames of ${after.strokes} strokes`);
}

check('no page errors', errors.length === 0, errors.join(', '));
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
