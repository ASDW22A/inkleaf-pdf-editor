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

// --- a style button acts on the selection and keeps it
await win.mouse.dblclick(firstLine.x, firstLine.y);
await win.waitForTimeout(300);
const picked = await box();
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
await win.screenshot({ path: '/downloads/typing-bold.png' });

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
