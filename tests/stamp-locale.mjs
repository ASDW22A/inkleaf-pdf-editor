// SPDX-License-Identifier: GPL-3.0-or-later
// A stamp's words must save whatever language they are written in.
//
// The date line is on by default and follows the interface's language, so on
// an Arabic Inkleaf a stamp reads "23 ديسمبر 2026". The stamp used to be drawn
// with the standard PDF fonts, which hold only Western European letters: every
// save threw "WinAnsi cannot encode" and nothing was written. A custom label
// in Arabic (مدفوع) failed the same way.
//
// This test starts the app in Arabic, makes a stamp with the stamp tool, types
// an Arabic label into the panel, adds a Latin stamp beside it, saves, and
// asks three questions:
//
//   1. did the save go through at all
//   2. does another reader find both sets of words in the file (mutool's text
//      extraction, which reads the file's own text layer)
//   3. does the file open again with the stamps and their words intact
//
// The date line is asked about on its own, before the save: it must be written
// in the interface's language, not the machine's, or the words change from one
// computer to the next.
//
//   node scripts/build.mjs && xvfb-run -a node tests/stamp-locale.mjs
//   xvfb-run -a node tests/stamp-locale.mjs --keep /tmp/stamp-locale

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keepAt = process.argv.includes('--keep') ? process.argv[process.argv.indexOf('--keep') + 1] : null;
const work = keepAt ? (fs.mkdirSync(keepAt, { recursive: true }), keepAt) : fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-stamp-locale-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** The words, without the spacing and control marks a text layer may carry. */
const fold = (text) => text.replace(/[\s\u200e\u200f\u202a-\u202e\u0640\ufeff]/g, '');
/** True when the words are in the text, in either order: a right-to-left run may read back visually. */
const holds = (text, words) => {
  const hay = fold(text);
  const want = fold(words);
  return !!want && (hay.includes(want) || hay.includes([...want].reverse().join('')));
};

const ARABIC_LABEL = 'مدفوع';
const LATIN_LABEL = 'APPROVED';
const LATIN_DATE = 'Dec 23, 2026';

// --- a blank page, opened by an Arabic Inkleaf ----------------------------------------

const blank = await PDFDocument.create();
blank.addPage([595, 842]);
const docFile = path.join(work, 'blank.pdf');
fs.writeFileSync(docFile, await blank.save());

// the profile's language, which the app reads once at start-up
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-stamp-locale-profile-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({ args: ['--no-sandbox', root, docFile], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(900);

const at = (ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);

const stamps = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.pages.flatMap((p) => doc.annots(p.id)).filter((a) => a.type === 'stamp').map((a) => ({ id: a.id, label: a.label, date: a.date }));
});

const interfaceWord = await win.evaluate(() => window.__inkleaf.t('Save'));
check('the app speaks Arabic, so the date line should too', interfaceWord !== 'Save', `t('Save') came back as ${JSON.stringify(interfaceWord)}`);

// --- a stamp from the stamp tool, the way he makes one -------------------------------

console.log('\nA stamp made with the stamp tool');
await win.evaluate(() => window.__inkleaf.editor.setTool('stamp'));
await win.waitForTimeout(300);
const spot = await at(300, 560);
await win.mouse.click(spot.x, spot.y);
await win.waitForTimeout(700);

let made = (await stamps())[0];
check('the tool put a stamp on the page', !!made, JSON.stringify(await stamps()));
if (made) {
  note('label', JSON.stringify(made.label));
  note('date', JSON.stringify(made.date));
  check('its date line is written in the interface\'s language, not the machine\'s', /\p{Script=Arabic}/u.test(made.date ?? ''), `date: ${JSON.stringify(made.date)}`);
}

// the label he types himself, in the panel
console.log('\nAn Arabic label, typed into the panel');
const typed = await win.evaluate((label) => {
  const input = [...document.querySelectorAll('input')].find((i) => i.maxLength === 40);
  if (!input) return 'no field';
  input.value = label;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return 'typed';
}, ARABIC_LABEL);
note('panel field', typed);
await win.waitForTimeout(500);
made = (await stamps())[0];
check('the panel\'s field put the Arabic label on the stamp', made?.label === ARABIC_LABEL, JSON.stringify(made));
if (made?.label !== ARABIC_LABEL) {
  // the field was not there to type into: set the label the way the field does
  await win.evaluate((label) => {
    const doc = window.__inkleaf.getDoc();
    const page = doc.pages[0];
    const mark = doc.annots(page.id).find((a) => a.type === 'stamp');
    if (mark) doc.updateAnnot(page.id, { ...mark, label });
    doc.commit();
  }, ARABIC_LABEL);
  await win.waitForTimeout(300);
  made = (await stamps())[0];
  check('the label is on the stamp, set directly', made?.label === ARABIC_LABEL, JSON.stringify(made));
}

// --- a Latin stamp beside it: the ordinary case must keep working ---------------------

console.log('\nA Latin stamp, the way it always looked');
await win.evaluate(([label, date]) => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  doc.addAnnot(page.id, {
    id: 'latin-stamp', type: 'stamp', x: 300, y: 300, w: 150, h: 40,
    label, color: '#1f8a5b', date, angle: 0,
  });
  doc.commit();
}, [LATIN_LABEL, LATIN_DATE]);
await win.waitForTimeout(300);
const before = await stamps();
check('the page holds both stamps', before.length === 2, JSON.stringify(before));

// --- the save -----------------------------------------------------------------------

console.log('\nThe save');
let saved = null;
let refused = null;
try {
  saved = await win.evaluate(async () => {
    const out = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc());
    return { bytes: Array.from(out.bytes), warnings: out.warnings ?? [] };
  });
} catch (err) {
  refused = String(err?.message ?? err);
}
note('save', refused ? `refused: ${refused.split('\n')[0]}` : saved ? `wrote ${saved.bytes.length} bytes` : 'nothing');
if (saved) note('warnings', JSON.stringify(saved.warnings));
check('a stamp with an Arabic date and an Arabic label saves', !!saved, refused ?? 'no bytes');

let savedFile = null;
let text = '';
if (saved) {
  savedFile = path.join(work, 'saved.pdf');
  fs.writeFileSync(savedFile, Buffer.from(saved.bytes));
  // the file's own text layer, read by a program that knows nothing about us
  text = execFileSync('mutool', ['draw', '-F', 'txt', '-o', '-', savedFile]).toString('utf8');
  note('text the file carries', JSON.stringify(text.replace(/\s+/g, ' ').trim().slice(0, 200)));

  console.log('\nWhat another reader finds in the file');
  check('the Arabic label is in the file, letter for letter', holds(text, ARABIC_LABEL), `looking for ${JSON.stringify(ARABIC_LABEL)}`);
  if (made?.date) check('the Arabic date line is in the file', holds(text, made.date), `looking for ${JSON.stringify(made.date)}`);
  check('the Latin label is in the file', holds(text, LATIN_LABEL));
  check('the Latin date is in the file', holds(text, LATIN_DATE));
}

// --- the file opened again ----------------------------------------------------------

if (savedFile) {
  console.log('\nThe file, opened again');
  await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), savedFile);
  await win.waitForTimeout(2500);
  const back = await stamps();
  note('stamps read back', JSON.stringify(back));
  check('both stamps come back', back.length === 2, JSON.stringify(back));
  check('the Arabic stamp keeps its label', back.some((s) => s.label === ARABIC_LABEL), JSON.stringify(back));
  check('the Arabic stamp keeps its date line', !!made?.date && back.some((s) => s.date === made.date), JSON.stringify(back));
  check('the Latin stamp keeps its label and date', back.some((s) => s.label === LATIN_LABEL && s.date === LATIN_DATE), JSON.stringify(back));

  const shot = path.join(work, 'stamp-locale.png');
  await win.screenshot({ path: shot });
  note('screenshot', shot);
}

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));

// --- the same stamp on an English Inkleaf -------------------------------------------
//
// The fix must not move the ordinary case: an English interface still writes a
// Latin date, and that stamp still saves and reads back.

console.log('\nAn English Inkleaf');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);

const english = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-stamp-locale-en-'));
fs.writeFileSync(path.join(english, 'settings.json'), JSON.stringify({ language: 'en' }));
const englishDoc = path.join(work, 'blank-en.pdf');
fs.writeFileSync(englishDoc, await blank.save());
const enApp = await electron.launch({ args: ['--no-sandbox', root, englishDoc], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: english } });
const enWin = await enApp.firstWindow();
const enErrors = [];
enWin.on('pageerror', (e) => enErrors.push(e.message));
await enWin.setViewportSize({ width: 1280, height: 900 });
await enWin.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await enWin.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await enWin.waitForTimeout(900);
await enWin.evaluate(() => window.__inkleaf.editor.setTool('stamp'));
await enWin.waitForTimeout(300);
const enSpot = await enWin.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, 300, 560);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
});
await enWin.mouse.click(enSpot.x, enSpot.y);
await enWin.waitForTimeout(700);
const englishStamp = await enWin.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const mark = doc.annots(doc.pages[0].id).find((a) => a.type === 'stamp');
  return mark ? { label: mark.label, date: mark.date } : null;
});
note('date', JSON.stringify(englishStamp?.date));
check('an English stamp still carries a Latin date', !!englishStamp?.date && !/\p{Script=Arabic}/u.test(englishStamp.date), JSON.stringify(englishStamp));
let englishSaved = null;
let englishRefused = null;
try {
  englishSaved = await enWin.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
} catch (err) {
  englishRefused = String(err?.message ?? err);
}
check('and still saves', !!englishSaved, englishRefused ?? 'no bytes');
if (englishSaved) {
  const file = path.join(work, 'saved-en.pdf');
  fs.writeFileSync(file, Buffer.from(englishSaved));
  const englishText = execFileSync('mutool', ['draw', '-F', 'txt', '-o', '-', file]).toString('utf8');
  check('and its words are in the file', holds(englishText, LATIN_LABEL) && !!englishStamp?.date && holds(englishText, englishStamp.date), JSON.stringify(englishText.replace(/\s+/g, ' ').trim()));
}
check('no errors in the English window', enErrors.length === 0, enErrors.join('\n      '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([enApp.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
