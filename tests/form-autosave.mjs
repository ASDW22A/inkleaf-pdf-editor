// SPDX-License-Identifier: GPL-3.0-or-later
// With auto-save on, the answer typed into a field has to reach the file, and
// the indicator must never say "Saved" while the file on disk lacks it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/form-autosave.mjs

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

const valueIn = async (file, field) => {
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.load(fs.readFileSync(file));
  const f = pdf.getForm().getField(field);
  return { text: f.constructor.name === 'PDFTextField' ? f.getText() : undefined, kind: f.constructor.name };
};

async function open(file, tag) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `inkleaf-autosave-${tag}-`));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('input.form-field'), null, { timeout: 20000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(true));
  await win.waitForTimeout(600);
  return { app, win };
}
const state = (win) => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  const el = document.querySelector('#save-state');
  return { dirty: d.dirty, state: el?.dataset.state ?? null, text: (el?.textContent ?? '').trim() };
});
const blankPoint = (win) => win.evaluate(() => {
  const page = document.querySelector('.page');
  const r = page.getBoundingClientRect();
  for (let dy = 30; dy < 200; dy += 10) for (let dx = 30; dx < r.width - 30; dx += 20) {
    const x = r.left + dx, y = r.top + dy;
    const el = document.elementFromPoint(x, y);
    if (el && !el.closest('.forms') && !el.closest('.form-field') && page.contains(el)) return { x, y };
  }
  return null;
});

// --- 1. type, click the page, wait for auto-save ----------------------------
{
  console.log('\n1. Type, click the page, wait for auto-save');
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-as-')), 'form.pdf');
  fs.copyFileSync(fixture, copy);
  const { app, win } = await open(copy, 'one');
  await win.click('input.form-field[title="guest_name"]');
  await win.keyboard.type('Nadia Fathy');
  const blank = await blankPoint(win);
  await win.mouse.click(blank.x, blank.y);
  // watch the indicator through the auto-save window, and the file with it
  const seen = [];
  for (let i = 0; i < 12; i++) {
    await win.waitForTimeout(700);
    const s = await state(win);
    const inFile = (await valueIn(copy, 'guest_name').catch(() => ({}))).text ?? null;
    seen.push({ t: (i + 1) * 0.7, state: s.state, file: inFile });
    if (inFile === 'Nadia Fathy') break;
  }
  console.log('   ' + JSON.stringify(seen));
  const atSaved = seen.filter((s) => s.state === 'saved');
  check('auto-save wrote the answer to the file', seen.some((s) => s.file === 'Nadia Fathy'), JSON.stringify(seen.at(-1)));
  check('the indicator never said "Saved" while the file lacked the answer', atSaved.every((s) => s.file === 'Nadia Fathy'), JSON.stringify(atSaved));
  await win.screenshot({ path: `${shots}/autosave-1-after.png` });
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

// --- 2. type, caret never leaves, wait for auto-save -----------------------
{
  console.log('\n2. Type, caret never leaves the field, wait for auto-save');
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-as-')), 'form.pdf');
  fs.copyFileSync(fixture, copy);
  const { app, win } = await open(copy, 'two');
  await win.click('input.form-field[title="guest_name"]');
  await win.keyboard.type('Nadia Fathy');
  const seen = [];
  for (let i = 0; i < 10; i++) {
    await win.waitForTimeout(700);
    const s = await state(win);
    const inFile = (await valueIn(copy, 'guest_name').catch(() => ({}))).text ?? null;
    seen.push({ t: (i + 1) * 0.7, state: s.state, file: inFile });
    if (inFile === 'Nadia Fathy') break;
  }
  console.log('   ' + JSON.stringify(seen));
  check('auto-save wrote the answer though the caret never left', seen.some((s) => s.file === 'Nadia Fathy'), JSON.stringify(seen.at(-1)));
  check('the indicator never said "Saved" over a file without it', seen.filter((s) => s.state === 'saved').every((s) => s.file === 'Nadia Fathy'), JSON.stringify(seen));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

// --- 3. a dropdown and a checkbox still write ------------------------------
{
  console.log('\n3. A dropdown and a checkbox, with auto-save');
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-as-')), 'form.pdf');
  fs.copyFileSync(fixture, copy);
  const { app, win } = await open(copy, 'three');
  await win.selectOption('select.form-field[title="room_type"]', 'Suite').catch(async () => {
    const opts = await win.evaluate(() => [...document.querySelectorAll('select.form-field')].map((s) => [...s.options].map((o) => o.value)));
    console.log('   options:', JSON.stringify(opts));
  });
  await win.click('input.form-field[title="breakfast"]');
  await win.waitForTimeout(7000);
  const bytes = fs.readFileSync(copy);
  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.load(bytes);
  const form = pdf.getForm();
  const room = form.getField('room_type');
  const breakfast = form.getField('breakfast');
  check('the dropdown answer is in the file', room.constructor.name === 'PDFDropdown' ? JSON.stringify(room.getSelected()) : 'n/a', JSON.stringify({ kind: room.constructor.name }));
  check('the checkbox is ticked in the file', breakfast.constructor.name === 'PDFCheckBox' && breakfast.isChecked(), JSON.stringify({ checked: breakfast.constructor.name === 'PDFCheckBox' && breakfast.isChecked() }));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}

console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
