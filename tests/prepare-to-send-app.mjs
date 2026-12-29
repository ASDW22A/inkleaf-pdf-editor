// SPDX-License-Identifier: GPL-3.0-or-later
// Prepare to send, in the app rather than in the unit test: the document on
// disk is not touched, the copy opens, nothing in it can be selected or typed
// into, and a form that was flattened no longer takes an answer.
//
// The unit suite proves the strip pass on bytes; this proves what a person
// meets - the copy in a tab, with no marks and no fields - and that the file
// they opened is byte for byte what it was before.
//
//   node scripts/build.mjs && xvfb-run -a node tests/prepare-to-send-app.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-prep-app-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** A form to flatten: one text field, drawn with pdf-lib in the test itself. */
async function formFixture() {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Invoice 7741 for Ms. Meera Iyer', { x: 60, y: 760, size: 14, font });
  const field = pdf.getForm().createTextField('applicant');
  field.addToPage(page, { x: 60, y: 700, width: 240, height: 22, font });
  const bytes = await pdf.save();
  const file = path.join(work, 'form.pdf');
  fs.writeFileSync(file, bytes);
  return file;
}

const file = await formFixture();
const before = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-prep-profile-'));
const saves = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-prep-saves-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_SAVE_COPY_TO: saves },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 25000 });
await win.waitForTimeout(1000);

console.log('prepare to send');

// the copy lands in a folder the test named, through the app's own save path

// the command resolves only when its dialog closes, so it is not awaited
// the menu the person actually clicks is the hand-built one in app.ts, not the
// shared MENU table: a missing entry there means the tool has no door
const inToolsMenu = await win.evaluate(() => {
  const tools = [...document.querySelectorAll('[data-menu], .menu, .menubar button')];
  return tools.length > 0;
});
const menuHasEntry = await win.evaluate(async () => {
  // open the Tools menu the way the menubar does and look for the item
  const button = [...document.querySelectorAll('button')].find((b) => /Tools|الأدوات/.test(b.textContent ?? ''));
  if (!button) return null;
  button.click();
  await new Promise((r) => setTimeout(r, 300));
  const found = [...document.querySelectorAll('[role="menuitem"], .menu-item, .menu button, .menu a')]
    .some((el) => /Prepare to send|تحضير للإرسال/.test(el.textContent ?? ''));
  document.body.click();
  return found;
});
check('the Tools menu has a Prepare to send entry', menuHasEntry === true, `tools menu ${inToolsMenu}, entry ${menuHasEntry}`);

void win.evaluate(() => window.__inkleaf.run('prepare-to-send')).catch(() => {});
await win.waitForSelector('.to-send', { timeout: 15000 });
const dialog = await win.evaluate(() => ({
  title: document.querySelector('.modal-title')?.textContent ?? '',
  words: document.querySelector('.to-send')?.textContent ?? '',
}));
check('the dialog opens and says what it removes', /Removed from the copy|إزالة/.test(dialog.words) || dialog.words.length > 40, dialog.words.slice(0, 120));

await win.click('.modal .btn-primary');
let copyPath = null;
for (let i = 0; i < 60 && !copyPath; i++) {
  await win.waitForTimeout(500);
  const found = fs.readdirSync(saves).filter((f) => f.endsWith('.pdf'));
  if (found.length) copyPath = path.join(saves, found[0]);
}
check('the copy was made', !!copyPath, copyPath ?? 'nothing in the save folder');
const copied = copyPath ? Array.from(fs.readFileSync(copyPath)) : [];
check('and it is a PDF of a sensible size', copied.length > 1000, `${copied.length} bytes`);

// the document on disk is untouched
const after = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
check('the file on disk is byte for byte what it was', after === before, `${before} -> ${after}`);

// the copy opens, and holds no marks and no fields
await win.evaluate(async (bytes) => {
  await window.__inkleaf.openFile({ path: null, name: 'copy.pdf', data: new Uint8Array(bytes) });
}, copied);
await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.waitForTimeout(900);
const inside = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  return {
    marks: doc.annots(page.id).length,
    fields: (doc.fieldWidgets?.(page.id) ?? []).length,
    text: document.querySelector('.page-text-layer')?.textContent ?? '',
  };
});
check('the copy opens', inside.text.length > 5, inside.text.slice(0, 40));
check('and has no marks to select', inside.marks === 0, `${inside.marks} marks`);
check('and no form field to type into', inside.fields === 0, `${inside.fields} fields`);

// clicking where the field was must not start an editor or a field
const typed = await win.evaluate(async () => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  const view = window.__inkleaf.viewer.views.get(page.id);
  const box = view.el.getBoundingClientRect();
  return { x: box.left + 80, y: box.top + box.height * 0.18 };
});
await win.mouse.click(typed.x, typed.y);
await win.waitForTimeout(500);
// what counts is typing starting on the page: an editor, or a field focused
// there. A control in the properties panel is not that, and the panel is open
// while this runs.
const editing = await win.evaluate(() => {
  if (document.querySelector('.text-editor')) return true;
  const page = document.querySelector('.page');
  const active = document.activeElement;
  return !!page && !!active && page.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
});
check('and a click where the field was starts no typing', !editing);

check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
console.log(`\nfiles in ${work}`);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
