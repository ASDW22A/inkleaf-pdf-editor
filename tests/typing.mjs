// SPDX-License-Identifier: GPL-3.0-or-later
// Typing inside a text mark: the caret lands where he clicked, a word can be
// picked out, the box has its own undo, and a style button keeps the selection.
//
//   node scripts/build.mjs && xvfb-run -a node tests/typing.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-typing-'));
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

const at = (ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);
const box = () => win.evaluate(() => {
  const a = document.querySelector('textarea.text-editor');
  if (!a) return null;
  return { value: a.value, start: a.selectionStart, end: a.selectionEnd, focused: document.activeElement === a, selected: a.value.slice(a.selectionStart, a.selectionEnd) };
});

console.log('\nTyping inside a text mark');
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
await win.waitForTimeout(300);
const firstLine = await at(150, 700);
await win.mouse.dblclick(firstLine.x, firstLine.y);
await win.waitForTimeout(900);
const opened = await box();
check('a click into a line leaves a caret, not the whole line selected', opened && opened.start === opened.end && opened.start > 0, JSON.stringify(opened));
await win.screenshot({ path: '/downloads/typing-caret.png' });

await win.mouse.dblclick(firstLine.x, firstLine.y);
await win.waitForTimeout(400);
const word = await box();
check('a double-click inside picks out a word', word && word.end > word.start && word.selected.trim().length > 1 && !/\s/.test(word.selected.trim()), JSON.stringify({ selected: word?.selected, from: word?.start, to: word?.end }));
await win.screenshot({ path: '/downloads/typing-word.png' });

// --- the box's own undo: three characters, one at a time
await win.keyboard.press('ArrowRight');
const before = (await box()).value;
await win.keyboard.type('XYZ');
await win.waitForTimeout(300);
const typed = (await box()).value;
await win.keyboard.press('Control+z');
await win.waitForTimeout(200);
const once = (await box()).value;
await win.keyboard.press('Control+z');
await win.waitForTimeout(200);
const twice = (await box()).value;
check('typing goes in at the caret', typed.length === before.length + 3 && typed.includes('XYZ'), JSON.stringify({ before: before.slice(0, 24), typed: typed.slice(0, 26) }));
check('one Ctrl+Z takes back one character, not the whole edit', once.length === typed.length - 1 && twice.length === typed.length - 2, JSON.stringify({ typed: typed.length, once: once.length, twice: twice.length }));
check('and the rest of the text is untouched', twice.replace(/[XYZ]/g, '') === before, JSON.stringify({ before: before.slice(0, 30), twice: twice.slice(0, 30) }));
await win.keyboard.press('Control+z');
await win.waitForTimeout(200);
const thrice = (await box()).value;
check('a third Ctrl+Z takes back the last character and leaves the line as it was', thrice === before, JSON.stringify({ before: before.slice(0, 30), now: thrice.slice(0, 30) }));

// --- committing a line he put back exactly as it was leaves the page alone
await win.keyboard.press('Escape');
await win.waitForTimeout(600);
const unchanged = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  return a ? { text: a.text, wrap: a.wrap } : null;
});
check('committing a line he typed back to itself leaves the page as it was', unchanged === null, JSON.stringify(unchanged && { text: unchanged.text.slice(0, 40), wrap: unchanged.wrap }));

// --- a style button acts on the selection and keeps it, without moving the measure
await win.mouse.dblclick(firstLine.x, firstLine.y);
await win.waitForTimeout(900);
const picked = await box();
const beforeBold = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  return a ? { wrap: a.wrap, lines: window.__inkleaf.debug.textLines(a) } : null;
});
const clicked = await win.evaluate(() => {
  const buttons = [...document.querySelectorAll('.text-toolbar button, #inspector button')];
  const b = buttons.find((x) => (x.getAttribute('title') || x.textContent || '').toLowerCase().includes('bold'));
  if (!b) return false;
  b.click();
  return true;
});
await win.waitForTimeout(500);
const after = await box();
const annot = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  return a ? { bold: !!a.bold } : null;
});
check('the bold button makes the picked word bold', clicked && annot?.bold === true, JSON.stringify({ clicked, annot }));
check('and the selection and the caret are still there', after && after.start === picked.start && after.end === picked.end && after.focused, JSON.stringify({ was: [picked.start, picked.end], now: after && [after.start, after.end, after.focused] }));
const afterBold = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  if (!a) return null;
  const widths = window.__inkleaf.debug.lineWidths(a);
  return {
    wrap: a.wrap,
    lines: widths.length,
    widest: Math.max(...widths),
    total: window.__inkleaf.debug.textWidth(a),
    unbold: window.__inkleaf.debug.textWidth(a, false),
    text: a.text,
  };
});
check('bolding keeps the block\'s own measure', beforeBold && afterBold && Math.abs(afterBold.wrap - beforeBold.wrap) < 0.01, JSON.stringify({ before: beforeBold?.wrap, after: afterBold?.wrap }));
check('and every line it draws fits that measure', afterBold && afterBold.widest <= afterBold.wrap + 0.5, JSON.stringify(afterBold && { wrap: afterBold.wrap, widest: afterBold.widest, lines: afterBold.lines }));
check('the text is still one unbroken string', afterBold && !/\n/.test(afterBold.text), JSON.stringify(afterBold?.text.slice(0, 60)));
// the one extra line is honest: bold letters really are wider, so the same words cannot fit in fewer lines
const needed = afterBold ? Math.ceil(afterBold.total / afterBold.wrap) : 0;
show('bold', afterBold && { wrap: afterBold.wrap, linesBefore: beforeBold?.lines.length, linesAfter: afterBold.lines, widest: Math.round(afterBold.widest), unboldWidth: Math.round(afterBold.unbold), boldWidth: Math.round(afterBold.total) });
const packed = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  const lines = window.__inkleaf.debug.textLines(a);
  const grown = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const nextWord = (lines[i + 1].match(/^\S+/) || [''])[0];
    grown.push(Math.round(window.__inkleaf.debug.measure(a, `${lines[i]} ${nextWord}`)));
  }
  return { wrap: Math.round(a.wrap), grown, allTooWide: grown.every((w) => w > a.wrap) };
});
check('and no line could have taken the next word, so the breaks are the width\'s and not a leftover break', packed.allTooWide, JSON.stringify(packed));
show('lines', beforeBold?.lines);
show('boldLines', afterBold && (await win.evaluate(() => { const doc = window.__inkleaf.getDoc(); const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace'); return a ? window.__inkleaf.debug.textLines(a) : null; })));
check('bold letters are wider, so the paragraph may need a line more, but no more than the width demands',
  !!afterBold && afterBold.total > afterBold.unbold && afterBold.lines >= needed && afterBold.lines <= needed + 1,
  JSON.stringify(afterBold && { unboldWidth: Math.round(afterBold.unbold), boldWidth: Math.round(afterBold.total), wrap: afterBold.wrap, lines: afterBold.lines, needed }));
const overlayLines = await win.evaluate(() => {
  const a = document.querySelector('textarea.text-editor');
  if (!a) return null;
  const cs = getComputedStyle(a);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
  return { lines: Math.round(a.scrollHeight / lh), width: a.clientWidth };
});
show('overlay', overlayLines);
check('the box on screen breaks its lines where the page will', afterBold && overlayLines && overlayLines.lines === afterBold.lines, JSON.stringify({ box: overlayLines?.lines, page: afterBold?.lines }));
await win.screenshot({ path: '/downloads/typing-bold.png' });

// --- and what lands in the file is exactly what the box held, character for character
const typedValue = (await box()).value;
await win.keyboard.press('Escape');
await win.waitForTimeout(600);
const committed = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  return a ? { text: a.text, wrap: a.wrap, bold: !!a.bold } : null;
});
{
  const a = typedValue; const b = committed?.text ?? '';
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  show('commit', { typedLen: a.length, committedLen: b.length, firstDiff: i, typedAt: JSON.stringify(a.slice(Math.max(0, i - 12), i + 12)), committedAt: JSON.stringify(b.slice(Math.max(0, i - 12), i + 12)) });
}
await win.screenshot({ path: '/downloads/typing-bold-committed.png' });
check('the committed mark holds exactly the text that was typed, character for character', committed && committed.text === typedValue, JSON.stringify({ typedLen: typedValue.length, committedLen: committed?.text.length }));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
