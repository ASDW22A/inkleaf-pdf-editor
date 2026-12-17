// SPDX-License-Identifier: GPL-3.0-or-later
// An answer typed into an XFA form is unsaved work: it reaches the document
// as it is typed, so the indicator, undo and every way out know about it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/xfa-answers.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/xfa-flow.pdf');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const shots = process.env.INKLEAF_SHOTS ?? '/downloads';

async function launch(file, tag) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `inkleaf-xfa-${tag}-`));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.xfaLayer input, .xfaLayer textarea'), null, { timeout: 25000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(1500);
  return { app, win, errors };
}

const state = (win) => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  const el = document.querySelector('#save-state');
  return { dirty: d.dirty, untouched: d.untouched, canUndo: d.canUndo, saveState: el?.dataset.state ?? null, saveText: (el?.textContent ?? '').trim(), tabs: window.__inkleaf.tabCount() };
});
const fieldValue = (win) => win.evaluate(() => document.querySelector('.xfaLayer textarea, .xfaLayer input')?.value ?? null);
const type = async (win) => {
  await win.evaluate(() => document.querySelector('.xfaLayer textarea, .xfaLayer input')?.focus());
  await win.keyboard.type('Nadia Fathy');
  await win.waitForTimeout(600);
};

// --- 1. type, close, save, read back ---------------------------------------
{
  console.log('\n1. An answer typed into an XFA form, then Ctrl+W');
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-answer-')), 'xfa-flow.pdf');
  fs.copyFileSync(fixture, copy);
  const { app, win, errors } = await launch(copy, 'one');
  const before = await state(win);
  check('the form opens untouched', before.untouched === true && before.dirty === false, JSON.stringify(before));
  await type(win);
  const typed = await state(win);
  check('typing marks the document changed', typed.dirty === true, JSON.stringify(typed));
  check('undo has the answer as a step', typed.canUndo === true, JSON.stringify({ canUndo: typed.canUndo }));
  check('the indicator does not read "Saved"', typed.saveState !== 'saved', JSON.stringify({ state: typed.saveState, text: typed.saveText }));
  await win.screenshot({ path: `${shots}/xfa-1-typing.png` });
  await win.keyboard.press('Control+w');
  await win.waitForTimeout(600);
  const title = await win.evaluate(() => document.querySelector('.modal-backdrop .modal-title')?.textContent ?? null).catch(() => null);
  check('Ctrl+W asks before the answer is lost', /Save changes/.test(title ?? ''), JSON.stringify({ title }));
  await win.screenshot({ path: `${shots}/xfa-2-close-prompt.png` });
  await win.evaluate(() => [...document.querySelectorAll('.modal-backdrop .modal-actions button')].find((b) => b.textContent.trim() === 'Save')?.click());
  await win.waitForTimeout(3000);
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  const bytes = fs.readFileSync(copy);
  check('the saved file has the answer in its form data', bytes.toString('latin1').includes('Nadia Fathy'), `${bytes.length} bytes`);
  // and the app reads it back
  const again = await launch(copy, 'one-again');
  const shown = await fieldValue(again.win);
  check('opened again, the field shows the answer', shown === 'Nadia Fathy', JSON.stringify({ shown }));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await again.app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

// --- 2. type, undo, untouched again ---------------------------------------
{
  console.log('\n2. Type, then undo');
  const { app, win, errors } = await launch(fixture, 'two');
  await type(win);
  const typed = await state(win);
  check('typing makes the document unsaved', typed.dirty === true, JSON.stringify(typed));
  await win.evaluate(async () => {
    window.__inkleaf.getDoc().undo();
    await new Promise((r) => setTimeout(r, 600));
  });
  const undone = await state(win);
  check('undo takes the answer back out of the field', (await fieldValue(win)) !== 'Nadia Fathy', JSON.stringify({ value: await fieldValue(win) }));
  check('undo returns the document to untouched', undone.untouched === true && undone.dirty === false, JSON.stringify(undone));
  check('the indicator reads "Saved" again', undone.saveState === 'saved', JSON.stringify({ state: undone.saveState, text: undone.saveText }));
  await win.screenshot({ path: `${shots}/xfa-3-undone.png` });
  check('no page errors', errors.length === 0, errors.join(' | '));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
