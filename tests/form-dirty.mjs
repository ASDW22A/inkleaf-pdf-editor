// SPDX-License-Identifier: GPL-3.0-or-later
// A typed answer is never lost: the document is unsaved from the first
// keystroke, the answer is one undo step, and closing asks first.
//
//   node scripts/build.mjs && xvfb-run -a node tests/form-dirty.mjs
//
// The bug this guards (build 4551a87): a text field's value only reached the
// document on the change event, which fires at blur. Clicking the page does
// not blur the field, so the document stayed clean, the indicator said
// "Saved", undo was empty, and Ctrl+W closed the tab without asking.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/form.pdf');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const shots = process.env.INKLEAF_SHOTS ?? '/downloads';

async function launch(tag) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `inkleaf-formdirty-${tag}-`));
  const app = await electron.launch({
    args: ['--no-sandbox', root, fixture],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('input.form-field'), null, { timeout: 20000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(700);
  return { app, win, errors };
}

const state = (win) => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const el = document.querySelector('#save-state');
  const active = document.activeElement;
  return {
    dirty: doc.dirty,
    canUndo: doc.canUndo,
    undoDepth: doc.version ? undefined : undefined,
    saveState: el?.dataset.state ?? null,
    saveText: (el?.textContent ?? '').trim(),
    forms: { ...doc.forms },
    tabCount: window.__inkleaf.tabCount(),
    focus: active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.title || active.tagName : active?.tagName ?? null,
  };
});

/** A point on the page that is not a form field. */
const blankPoint = (win) => win.evaluate(() => {
  const page = document.querySelector('.page');
  const r = page.getBoundingClientRect();
  for (let dy = 30; dy < 200; dy += 10) {
    for (let dx = 30; dx < r.width - 30; dx += 20) {
      const x = r.left + dx, y = r.top + dy;
      const el = document.elementFromPoint(x, y);
      if (el && !el.closest('.forms') && !el.closest('.form-field') && page.contains(el)) return { x, y };
    }
  }
  return null;
});

const modalTitle = (win) => win.evaluate(() => document.querySelector('.modal-backdrop .modal-title')?.textContent ?? null).catch(() => null);

/** The prompt's buttons, so a test can answer it and so it can be seen. */
const modalButtons = (win) => win.evaluate(() =>
  [...document.querySelectorAll('.modal-backdrop .modal-actions button')].map((b) => b.textContent.trim()));

/** Answers the prompt the way a person would. */
const answer = (win, label) => win.evaluate((label) => {
  const button = [...document.querySelectorAll('.modal-backdrop .modal-actions button')].find((b) => b.textContent.trim() === label);
  button?.click();
  return !!button;
}, label);

/**
 * Leaves the app without going through the window's close prompt: that prompt
 * is a native dialog, and nothing here can answer it.
 */
async function quit(app) {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

async function closeAsks(win) {
  await win.keyboard.press('Control+w');
  await win.waitForTimeout(500);
  const title = await modalTitle(win);
  const tabs = await win.evaluate(() => window.__inkleaf.tabCount()).catch(() => -1);
  return { title, tabs };
}

// --- 1. type, click the page, check, then close ------------------------------
{
  console.log('\n1. A name typed into a text field, then a click on the page');
  const { app, win, errors } = await launch('one');
  const before = await state(win);
  check('the document opens clean', before.dirty === false && before.canUndo === false, JSON.stringify(before));

  await win.click('input.form-field[title="guest_name"]');
  await win.waitForTimeout(150);
  await win.keyboard.type('Nadia Fathy');
  await win.waitForTimeout(200);
  const typed = await state(win);
  check('typing marks the document changed from the first keystroke', typed.dirty === true, JSON.stringify({ dirty: typed.dirty }));
  check('the indicator does not read "Saved" while the answer is unsaved', typed.saveState !== 'saved' && !/^Saved$/.test(typed.saveText), JSON.stringify({ state: typed.saveState, text: typed.saveText }));
  check('the typed answer is in the document', typed.forms.guest_name === 'Nadia Fathy', JSON.stringify(typed.forms));
  await win.screenshot({ path: `${shots}/form-dirty-1-typing.png` });

  const blank = await blankPoint(win);
  await win.mouse.click(blank.x, blank.y);
  await win.waitForTimeout(350);
  const after = await state(win);
  const value = await win.evaluate(() => document.querySelector('input.form-field[title="guest_name"]')?.value ?? null);
  check('the field still shows the name after the page click', value === 'Nadia Fathy', JSON.stringify({ value }));
  check('the document is still changed after the page click', after.dirty === true, JSON.stringify({ dirty: after.dirty }));
  check('undo has the answer as a step', after.canUndo === true, JSON.stringify({ canUndo: after.canUndo }));
  check('the indicator still says the answer is not saved', after.saveState !== 'saved', JSON.stringify({ state: after.saveState, text: after.saveText }));
  await win.screenshot({ path: `${shots}/form-dirty-2-indicator.png` });

  const undoValue = await win.evaluate(async () => {
    const { getDoc } = window.__inkleaf;
    getDoc().undo();
    await new Promise((r) => setTimeout(r, 250));
    return document.querySelector('input.form-field[title="guest_name"]')?.value ?? null;
  });
  check('one undo takes the answer back out', undoValue === '', JSON.stringify({ undoValue }));
  await win.evaluate(async () => {
    const { getDoc } = window.__inkleaf;
    getDoc().redo();
    await new Promise((r) => setTimeout(r, 250));
  });

  const asked = await closeAsks(win);
  check('Ctrl+W asks before the answer is lost', /Save changes/.test(asked.title ?? ''), JSON.stringify(asked));
  const buttons = await modalButtons(win);
  check('the prompt offers Save, Don\u2019t save and Cancel', ['Cancel', 'Don\u2019t save', 'Save'].every((b) => buttons.includes(b)), JSON.stringify(buttons));
  await win.screenshot({ path: `${shots}/form-dirty-3-close-prompt.png` });
  await answer(win, 'Cancel');
  await win.waitForTimeout(300);
  const kept = await state(win);
  check('Cancel keeps the tab and the answer', kept.tabCount === 1 && kept.forms.guest_name === 'Nadia Fathy', JSON.stringify({ tabs: kept.tabCount, forms: kept.forms }));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await quit(app);
}

// --- 2. filled, cleared, filled again ---------------------------------------
{
  console.log('\n2. A field filled, cleared, and filled again');
  const { app, win, errors } = await launch('two');
  await win.click('input.form-field[title="guest_name"]');
  await win.keyboard.type('Nadia Fathy');
  await win.waitForTimeout(150);
  await win.keyboard.press('Control+a');
  await win.keyboard.press('Delete');
  await win.waitForTimeout(150);
  const cleared = await state(win);
  await win.keyboard.type('Nadia Fathy');
  await win.waitForTimeout(200);
  const refilled = await state(win);
  const blank = await blankPoint(win);
  await win.mouse.click(blank.x, blank.y);
  await win.waitForTimeout(300);
  const after = await state(win);
  check('a cleared field is still a change worth saving', cleared.dirty === true, JSON.stringify({ dirty: cleared.dirty, forms: cleared.forms }));
  check('refilling keeps the document changed', refilled.dirty === true && after.dirty === true, JSON.stringify({ refilled: refilled.dirty, after: after.dirty }));
  check('the refilled answer is in the document', after.forms.guest_name === 'Nadia Fathy', JSON.stringify(after.forms));
  check('undo has the answer as a step', after.canUndo === true, JSON.stringify({ canUndo: after.canUndo }));
  check('the indicator does not read "Saved"', after.saveState !== 'saved', JSON.stringify({ state: after.saveState, text: after.saveText }));
  await win.screenshot({ path: `${shots}/form-dirty-4-cleared-refilled.png` });
  const asked = await closeAsks(win);
  check('Ctrl+W asks before the answer is lost', /Save changes/.test(asked.title ?? ''), JSON.stringify(asked));
  await answer(win, 'Cancel');
  check('no page errors', errors.length === 0, errors.join(' | '));
  await quit(app);
}

// --- 3. several fields, one touched ----------------------------------------
{
  console.log('\n3. A form with several fields, only one touched');
  const { app, win, errors } = await launch('three');
  await win.click('input.form-field[title="guest_name"]');
  await win.keyboard.type('Nadia Fathy');
  await win.waitForTimeout(150);
  const blank = await blankPoint(win);
  await win.mouse.click(blank.x, blank.y);
  await win.waitForTimeout(300);
  const after = await state(win);
  check('only the touched field has a value', after.forms.guest_name === 'Nadia Fathy' && !('nights' in after.forms) && !('room_type' in after.forms), JSON.stringify(after.forms));
  check('the other fields stay empty on the page', await win.evaluate(() => (document.querySelector('input.form-field[title="nights"]')?.value ?? 'x') === ''), '');
  check('the document is changed', after.dirty === true, JSON.stringify({ dirty: after.dirty }));
  const undone = await win.evaluate(async () => {
    const { getDoc } = window.__inkleaf;
    getDoc().undo();
    await new Promise((r) => setTimeout(r, 250));
    return { forms: { ...getDoc().forms }, dirty: getDoc().dirty };
  });
  check('undo takes back the one answer and leaves the form clean', undone.forms.guest_name === undefined || undone.forms.guest_name === '', JSON.stringify(undone));
  await win.evaluate(async () => {
    const { getDoc } = window.__inkleaf;
    getDoc().redo();
    await new Promise((r) => setTimeout(r, 200));
  });
  await win.screenshot({ path: `${shots}/form-dirty-5-multifield.png` });
  const asked = await closeAsks(win);
  check('Ctrl+W asks before the answer is lost', /Save changes/.test(asked.title ?? ''), JSON.stringify(asked));
  await answer(win, 'Cancel');
  check('no page errors', errors.length === 0, errors.join(' | '));
  await quit(app);
}

// --- 4. the answer reaches the file ----------------------------------------
{
  console.log('\n4. Save from the prompt, then read the file back');
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-answer-')), 'form.pdf');
  fs.copyFileSync(fixture, copy);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-formdirty-four-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, copy],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('input.form-field'), null, { timeout: 20000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(700);
  await win.click('input.form-field[title="guest_name"]');
  await win.keyboard.type('Nadia Fathy');
  await win.waitForTimeout(200);
  const blank = await blankPoint(win);
  await win.mouse.click(blank.x, blank.y);
  await win.waitForTimeout(300);
  const asked = await closeAsks(win);
  check('Ctrl+W asks before the answer is lost', /Save changes/.test(asked.title ?? ''), JSON.stringify(asked));
  await answer(win, 'Save');
  await win.waitForTimeout(2500);
  // Save in the prompt saves and then closes the tab
  const tabs = await win.evaluate(() => window.__inkleaf.tabCount()).catch(() => -1);
  check('Save saves and then closes the tab', tabs === 0, JSON.stringify({ tabs }));
  await quit(app);
  const { PDFDocument } = await import('pdf-lib');
  const saved = await PDFDocument.load(fs.readFileSync(copy));
  const value = saved.getForm().getTextField('guest_name').getText();
  check('the file on disk has the answer in it', value === 'Nadia Fathy', JSON.stringify({ value }));
}

// --- 5. Ctrl+S with the caret still in the field ----------------------------
{
  console.log('\n5. Save with the caret still in the field, nothing clicked');
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-answer-save-')), 'form.pdf');
  fs.copyFileSync(fixture, copy);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-formdirty-five-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, copy],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('input.form-field'), null, { timeout: 20000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(700);
  await win.click('input.form-field[title="guest_name"]');
  await win.keyboard.type('Nadia Fathy');
  await win.waitForTimeout(150);
  const beforeSave = await state(win);
  check('the caret is still in the field: nothing blurred it', beforeSave.focus === 'guest_name', JSON.stringify({ focus: beforeSave.focus }));
  check('the answer is unsaved before the save', beforeSave.dirty === true, JSON.stringify({ dirty: beforeSave.dirty }));
  await win.keyboard.press('Control+s');
  await win.waitForTimeout(2500);
  const afterSave = await state(win);
  check('the tab stays open after saving', afterSave.tabCount === 1, JSON.stringify({ tabs: afterSave.tabCount }));
  check('the unsaved mark is gone after saving', afterSave.dirty === false && afterSave.saveState === 'saved', JSON.stringify({ dirty: afterSave.dirty, state: afterSave.saveState, text: afterSave.saveText }));
  await win.screenshot({ path: `${shots}/form-dirty-7-saved-typed.png` });
  await quit(app);
  const { PDFDocument } = await import('pdf-lib');
  const saved = await PDFDocument.load(fs.readFileSync(copy));
  const value = saved.getForm().getTextField('guest_name').getText();
  check('the saved file has the answer, though the field never let go', value === 'Nadia Fathy', JSON.stringify({ value }));
}

console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
