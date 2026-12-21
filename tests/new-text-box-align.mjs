// SPDX-License-Identifier: GPL-3.0-or-later
// A new text box starts on the side its words belong to: the first strong
// letter typed decides the edge (Arabic right, English left), the bar shows
// that edge as pressed, the saved file keeps it, and a click on the bar still
// overrides it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/new-text-box-align.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder), named
// with INKLEAF_SHOT_TAG (before/after) so two runs can be compared.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-newtext-'));
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return work;
  }
})();
const tag = process.env.INKLEAF_SHOT_TAG ?? 'run';
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? `${ok ? ' — ' : '\n      '}${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** A blank page: nothing on it but what this test types. */
async function blankPage(file) {
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 595]);
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, language) {
  const profile = fs.mkdtempSync(path.join(work, `profile-${language}-`));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language }));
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
}

/** Where a point of the page (PDF points, top-left origin) sits on screen. */
const onScreen = (win, ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);

/** The text box being typed in, as the app holds it. */
const boxNow = (win) => win.evaluate(() => {
  const { getDoc } = window.__inkleaf;
  const doc = getDoc();
  const page = doc.pages[0];
  // the box being typed in, not whichever box happens to be first on the page
  const id = window.__inkleaf.editor.text.editingId;
  const a = doc.annots(page.id).find((x) => x.type === 'text' && x.id === id)
    ?? doc.annots(page.id).find((x) => x.type === 'text');
  const area = document.querySelector('textarea.text-editor');
  const pressed = [...document.querySelectorAll('.text-toolbar .tt-seg .tt-btn')]
    .findIndex((b) => b.getAttribute('aria-pressed') === 'true');
  return {
    align: a?.align ?? null,
    text: a?.text ?? null,
    bar: pressed,                                   // 0 left, 1 centre, 2 right, 3 justify
    barTitle: document.querySelector('.text-toolbar .tt-seg .tt-btn[aria-pressed="true"]')?.getAttribute('title') ?? '',
    boxAlign: area ? getComputedStyle(area).textAlign : null,
    boxDir: area ? getComputedStyle(area).direction : null,
  };
});

/** The lines of the page's own text, as the file draws them. */
const lines = (win) => win.evaluate(async () => {
  const { getDoc, pageRuns } = window.__inkleaf;
  const page = getDoc().pages[0];
  const proxy = await getDoc().sources.get(page.src).pdf.getPage(page.index + 1);
  const runs = (await pageRuns(proxy)).filter((r) => r.str.trim());
  // A line is every run on one baseline. A line of two words in one font is
  // two runs, so comparing runs compared words, not lines: a page whose lines
  // all ended at 54.2 failed this check because one word sat at 28.9 to the
  // left of another word on the same line.
  const byLine = new Map();
  for (const r of runs) {
    const key = r.y.toFixed(0);
    const line = byLine.get(key) ?? { text: [], x: Infinity, right: -Infinity, y: +r.y.toFixed(1) };
    line.text.push(r.str);
    line.x = Math.min(line.x, r.x);
    line.right = Math.max(line.right, r.x + r.width);
    byLine.set(key, line);
  }
  return [...byLine.values()].map((l) => ({ text: l.text.join(' '), x: +l.x.toFixed(1), right: +l.right.toFixed(1), y: l.y }));
});

/** Types two lines into a new box at a point on the page. */
async function newBox(win, at, first, second) {
  await win.evaluate(() => window.__inkleaf.editor.setTool('text'));
  const p = await onScreen(win, at[0], at[1]);
  await win.mouse.click(p.x, p.y);
  await win.waitForSelector('textarea.text-editor', { timeout: 8000 });
  const empty = await boxNow(win);
  await win.keyboard.insertText(first);
  await win.waitForTimeout(300);
  const one = await boxNow(win);
  await win.keyboard.press('Enter');
  await win.keyboard.insertText(second);
  await win.waitForTimeout(400);
  const two = await boxNow(win);
  return { empty, one, two };
}

const saveAs = async (win, name) => {
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const file = path.join(work, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
};

/** Closes the app without letting a slow shutdown eat the run's clock. */
const shut = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);

const ARABIC = ['عقد إيجار شقة سكنية', 'الإيجار الشهري'];
const ENGLISH = ['Lease agreement', 'Monthly rent'];

// --- 1. Arabic interface, a box started in Arabic ----------------------------------
console.log('\nA new box, Arabic interface, Arabic typed');
const blank = await blankPage(path.join(work, 'blank.pdf'));
let arabicSaved;
{
  const { app, win, errors } = await launch(blank, 'ar');
  check('the interface is right to left', (await win.evaluate(() => document.documentElement.dir)) === 'rtl');
  const { empty, one, two } = await newBox(win, [60, 120], ARABIC[0], ARABIC[1]);
  note('an empty box, before a letter is typed', `align=${empty.align} bar=${empty.bar} (${empty.barTitle})`);
  note('after the first line', `align=${one.align} bar=${one.bar} (${one.barTitle}) textAlign=${one.boxAlign} dir=${one.boxDir}`);
  check('the box is right aligned', one.align === 'right', one.align);
  check('the bar shows the right edge pressed', one.bar === 2, one.barTitle);
  check('the words are typed on the right', one.boxAlign === 'right', one.boxAlign);
  check('and read right to left', one.boxDir === 'rtl', one.boxDir);
  check('the second line keeps it', two.align === 'right', two.align);
  await win.screenshot({ path: path.join(shots, `newtext-${tag}-1-arabic-typing.png`) });
  check('no page errors', errors.length === 0, errors.join(', '));
  arabicSaved = await saveAs(win, 'arabic-box.pdf');
  await shut(app);
}

// --- 2. the saved file, reopened ---------------------------------------------------
console.log('\nThe same box, after a save and reopen');
{
  const { app, win, errors } = await launch(arabicSaved, 'ar');
  const rows = await lines(win);
  rows.forEach((r) => note('line', `${JSON.stringify(r.text)} x=${r.x} right=${r.right}`));
  const rightEdges = rows.map((r) => r.right);
  const leftEdges = rows.map((r) => r.x);
  // however many lines the box wrapped into: every one of them ends on the
  // same edge, which is what right alignment means
  const sameRight = rows.length >= 2 && Math.max(...rightEdges) - Math.min(...rightEdges) < 1.5;
  const sameLeft = Math.max(...leftEdges) - Math.min(...leftEdges) < 1.5;
  check('both lines end on the same right edge', sameRight, `rights ${rightEdges.join(', ')}`);
  check('and they do not start on the same left edge', !sameLeft, `lefts ${leftEdges.join(', ')}`);
  await win.screenshot({ path: path.join(shots, `newtext-${tag}-2-arabic-reopened.png`) });
  check('no page errors', errors.length === 0, errors.join(', '));
  await shut(app);
}

// --- 3. the same box started in English, in the Arabic interface -------------------
console.log('\nA new box, Arabic interface, English typed');
{
  const { app, win, errors } = await launch(blank, 'ar');
  const { one } = await newBox(win, [60, 300], ENGLISH[0], ENGLISH[1]);
  note('after the first line', `align=${one.align} bar=${one.bar} (${one.barTitle}) textAlign=${one.boxAlign}`);
  check('an English box is left aligned', one.align === 'left', one.align);
  check('the bar shows the left edge pressed', one.bar === 0, one.barTitle);
  await win.screenshot({ path: path.join(shots, `newtext-${tag}-3-english-in-arabic-ui.png`) });
  check('no page errors', errors.length === 0, errors.join(', '));
  await shut(app);
}

// --- 4. a Latin interface, a box started in Arabic --------------------------------
console.log('\nA new box, English interface, Arabic typed');
{
  const { app, win, errors } = await launch(blank, 'en');
  const { one } = await newBox(win, [60, 120], ARABIC[0], ARABIC[1]);
  note('after the first line', `align=${one.align} bar=${one.bar} (${one.barTitle})`);
  check('Arabic is right aligned even in a left-to-right interface', one.align === 'right', one.align);
  check('no page errors', errors.length === 0, errors.join(', '));
  await shut(app);
}

// --- 5. the bar still overrides it ------------------------------------------------
console.log('\nThe bar overrides the rule');
{
  const { app, win, errors } = await launch(blank, 'ar');
  const { two } = await newBox(win, [60, 120], ARABIC[0], ARABIC[1]);
  check('the Arabic box starts right', two.align === 'right', two.align);
  await win.click('.text-toolbar .tt-seg .tt-btn:nth-child(1)');   // the left edge
  await win.waitForTimeout(300);
  const forced = await boxNow(win);
  check('clicking the left edge puts it left', forced.align === 'left', forced.align);
  check('and the bar says so', forced.bar === 0, forced.barTitle);
  await win.keyboard.press('End');
  await win.keyboard.insertText(' توقيع');
  await win.waitForTimeout(400);
  const after = await boxNow(win);
  check('typing more Arabic does not take the choice back', after.align === 'left', after.align);
  await win.screenshot({ path: path.join(shots, `newtext-${tag}-4-override.png`) });

  // the edge he picked belongs to that box, not to the tool: the next box
  // follows its own words again
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  const pen = await win.evaluate(() => window.__inkleaf.editor.styles.text.align ?? null);
  check('the pen keeps no alignment after the click', pen === null, String(pen));
  const next = await newBox(win, [60, 300], ARABIC[0], ARABIC[1]);
  check('the next Arabic box starts right again', next.one.align === 'right', next.one.align);
  check('and the bar shows the right edge for it', next.one.bar === 2, next.one.barTitle);
  const nextLatin = await newBox(win, [60, 420], ENGLISH[0], ENGLISH[1]);
  check('an English box after an Arabic one still starts left', nextLatin.one.align === 'left', nextLatin.one.align);
  check('no page errors', errors.length === 0, errors.join(', '));
  await shut(app);
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
