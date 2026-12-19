// SPDX-License-Identifier: GPL-3.0-or-later
// An undo must not strip a field of its display picture: a field that shows
// $1,234.50 for a stored 1234.5 keeps showing $1,234.50 after an undo, not
// the raw value, and the page is not laid out again to get there.
//
//   node scripts/build.mjs && xvfb-run -a node tests/xfa-undo-display.mjs
//
// The bug this guards: undo and redo change what pdf.js holds, and the form's
// scripts hear about it so the next save writes their copy. For the fields the
// undo did not have to commit (their value was already the answer), that code
// wrote the answer itself into the box, so a field with a picture showed
// "1234.5" and "7.5" until something relaid the page out (ticking a checkbox,
// opening the file again). The data was right the whole time; only the page
// was wrong, which is exactly what makes it easy to ship.
//
// The fixture's two picture fields, from its template packet:
//   Price: <picture>$z,zz9.99</picture>            value 1234.5  → $1,234.50
//   Rate:  <picture>null{'Tax @ 0.00%'}|'Tax @ 'z9.99'%'</picture>
//                                                  value 7.5     → Tax @ 7.50%

import { _electron as electron } from 'playwright-core';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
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
// the pictures are for whoever is looking; a machine without /downloads keeps
// them in a temporary folder instead of dying on the first screenshot
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-shots-'));
  }
})();

/** The form's own data inside a saved file, as the file holds it. */
async function savedFormData(bytes) {
  const doc = await PDFDocument.load(bytes);
  const acro = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  const xfa = acro?.lookup(PDFName.of('XFA'));
  const packets = xfa instanceof PDFArray ? xfa.asArray().filter((_, i) => i % 2 === 1).map((ref) => ref.lookup()) : [xfa];
  let data = '';
  for (const packet of packets) {
    const raw = packet instanceof PDFRawStream ? decodePDFRawStream(packet).decode() : packet?.contents ?? new Uint8Array();
    data += new TextDecoder('utf-8').decode(raw);
  }
  return data;
}

const valueIn = (form, name) => (new RegExp(`<${name}>([^<]*)</${name}>`).exec(form) ?? [, null])[1];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-undo-display-'));
const copy = path.join(dir, 'xfa-flow.pdf');
fs.copyFileSync(fixture, copy);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-undo-display-profile-'));

const app = await electron.launch({ args: ['--no-sandbox', root, copy], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page .xfaLayer [xfaname="Price"] input'), null, { timeout: 25000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(2500);

const read = () => win.evaluate(() => {
  const q = (n) => document.querySelector(`.page .xfaLayer [xfaname="${n}"] input, .page .xfaLayer [xfaname="${n}"] textarea`);
  const d = window.__inkleaf.getDoc();
  const el = document.querySelector('#save-state');
  return {
    price: q('Price')?.value ?? null,
    rate: q('Rate')?.value ?? null,
    story: q('Story')?.value ?? null,
    dirty: d.dirty,
    untouched: d.untouched,
    canUndo: d.canUndo,
    saveState: el?.dataset.state ?? null,
    saveText: (el?.textContent ?? '').trim(),
  };
});

console.log('\n1. The fixture has fields whose display is not their value');
const opened = await read();
check('a money field shows its display picture ($1,234.50 for 1234.5)', opened.price === '$1,234.50', JSON.stringify({ price: opened.price }));
check('a quoted picture shows as written (Tax @ 7.50% for 7.5)', opened.rate === 'Tax @ 7.50%', JSON.stringify({ rate: opened.rate }));
check('the form opens untouched and Saved', opened.untouched === true && opened.dirty === false && opened.saveState === 'saved', JSON.stringify(opened));

console.log('\n2. Type an answer into another field, then undo it');
// the layer is kept to prove the undo did not lay the page out again
await win.evaluate(() => { window.__layer = document.querySelector('.page .xfaLayer'); });
await win.evaluate(() => document.querySelector('.page .xfaLayer [xfaname="Story"] textarea')?.focus());
await win.keyboard.type('Nadia Fathy');
await win.keyboard.press('Tab');
await win.waitForTimeout(2000);
const typed = await read();
check('typing marks the document changed', typed.dirty === true && typed.saveState !== 'saved', JSON.stringify(typed));
if (shots) await win.screenshot({ path: `${shots}/xfa-undo-display-1-typed.png` });

// a burst of typing is one undo step, but the app may still be collecting it,
// so step back until the typed answer is gone
for (let i = 0; i < 10; i++) {
  const now = await read();
  if (now.story === '' && now.dirty === false) break;
  await win.evaluate(async () => {
    window.__inkleaf.getDoc().undo();
    await new Promise((r) => setTimeout(r, 900));
  });
  await win.waitForTimeout(400);
}
await win.waitForTimeout(600);
const undone = await read();
check('undo takes the answer back out of the field', undone.story === '', JSON.stringify({ story: undone.story }));
check('the money field still shows its display picture after the undo', undone.price === '$1,234.50', JSON.stringify({ price: undone.price }));
check('the quoted picture still shows as written after the undo', undone.rate === 'Tax @ 7.50%', JSON.stringify({ rate: undone.rate }));
check('the undo returns the document to untouched, and Saved', undone.untouched === true && undone.dirty === false && undone.saveState === 'saved', JSON.stringify(undone));
const sameLayer = await win.evaluate(() => window.__layer === document.querySelector('.page .xfaLayer'));
check('the undo did not lay the page out again to show them', sameLayer, JSON.stringify({ sameLayer }));
if (shots) await win.screenshot({ path: `${shots}/xfa-undo-display-2-undone.png` });

console.log('\n3. A save after the undo still writes the values, not their display');
await win.evaluate(() => document.querySelector('.page .xfaLayer [xfaname="Story"] textarea')?.focus());
await win.keyboard.type('Second answer');
await win.keyboard.press('Control+s');
await win.waitForTimeout(2500);
const saved = await read();
check('the save went through', saved.saveState === 'saved', JSON.stringify({ saveState: saved.saveState, saveText: saved.saveText }));
const form = await savedFormData(fs.readFileSync(copy));
check('the file holds the money value itself (1234.5, not $1,234.50)', valueIn(form, 'Price') === '1234.5', JSON.stringify({ Price: valueIn(form, 'Price') }));
check('the file holds the rate value itself (7.5, not Tax @ 7.50%)', valueIn(form, 'Rate') === '7.5', JSON.stringify({ Rate: valueIn(form, 'Rate') }));
check('and the answer typed after the undo', valueIn(form, 'Story') === 'Second answer', JSON.stringify({ Story: valueIn(form, 'Story') }));

check('no page errors', errors.length === 0, errors.join(' | '));
await app.evaluate(({ app }) => app.exit(0)).catch(() => {});

console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
