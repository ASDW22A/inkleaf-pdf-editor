// SPDX-License-Identifier: GPL-3.0-or-later
// A save a form refuses ends in a stated result, not an indefinite "Saving…".
//
// The IMM 1344 form checks its own fields: a year of birth of letters makes it
// say "Validation Error" from inside the scripts a save runs. That used to be
// a dialog with the busy indicator left behind it, and the save waiting on the
// person to close a box they might never see. Now the save ends: what the form
// said is the reason, the file on disk is left alone, and a form that accepts
// the change still saves.
//
//   node scripts/build.mjs && xvfb-run -a node tests/xfa-refused-save.mjs

import { _electron as electron } from 'playwright-core';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/xfa-imm1344e.pdf');
const shots = process.env.INKLEAF_SHOTS ?? '/downloads';
const YEAR = 'Question 5 Person you are sponsoring Date of Birth Year in format YYYY';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The form's own data inside a saved file, as the file holds it. */
async function savedFormData(file) {
  const doc = await PDFDocument.load(fs.readFileSync(file));
  const acro = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  const xfa = acro?.lookup(PDFName.of('XFA'));
  const pairs = Array.isArray(xfa?.array) ? xfa.array : [];
  let data = '';
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    if (String(pairs[i]?.asString?.() ?? '') !== 'datasets') continue;
    const packet = doc.context.lookup(pairs[i + 1]);
    const raw = packet instanceof PDFRawStream ? decodePDFRawStream(packet).decode() : packet?.contents ?? new Uint8Array();
    data += new TextDecoder('utf-8').decode(raw);
  }
  return data;
}

const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-refused-')), 'xfa-imm1344e.pdf');
fs.copyFileSync(fixture, copy);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-refused-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, copy], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
// auto-save off, so only Ctrl+S can write
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
// this form's own scripts take a few seconds to start; the save runs them
await win.waitForFunction(() => (window.__inkleaf.xfaScripts()?.states?.size ?? 0) > 0, null, { timeout: 60000 });
await win.waitForTimeout(1000);

const settled = () => win.evaluate(() => {
  const busy = document.querySelector('#busy');
  const dialog = document.querySelector('#modal-root .modal');
  return {
    saving: !busy?.hidden,
    dialogTitle: dialog?.querySelector('.modal-title')?.textContent?.trim() ?? null,
    dialogBody: dialog?.querySelector('.modal-text')?.textContent?.trim() ?? null,
    saveState: document.querySelector('#save-state')?.dataset.state ?? null,
    saveText: (document.querySelector('#save-state')?.textContent ?? '').trim(),
    dirty: window.__inkleaf.getDoc()?.dirty ?? null,
  };
});

const typeYear = async (text) => {
  const box = await win.evaluate((label) => {
    const el = [...document.querySelectorAll('.page .xfaLayer input, .page .xfaLayer textarea')].find((e) => e.getAttribute('aria-label') === label);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, YEAR);
  await win.mouse.click(box.x, box.y);
  await win.waitForTimeout(250);
  await win.keyboard.press('Control+A');
  await win.keyboard.type(text);
  await win.waitForTimeout(400);
};

// --- 1. a save the form refuses -------------------------------------------
{
  console.log('\n1. Letters in the year of birth, then Ctrl+S');
  const before = sha(copy);
  await typeYear('abcd');
  const typed = await settled();
  check('the document has unsaved work', typed.dirty === true, JSON.stringify(typed));
  await win.keyboard.press('Control+S');
  // the save must settle by itself: no dialog is answered here
  let after = null;
  for (let i = 0; i < 20; i++) {
    await win.waitForTimeout(250);
    const now = await settled();
    if (!now.saving && now.dialogTitle) { after = now; break; }
  }
  after ??= await settled();
  check('the save ends instead of saving forever', after.saving === false, JSON.stringify(after));
  check('it ends with a stated result', after.dialogTitle === 'Couldn’t save', JSON.stringify({ title: after.dialogTitle }));
  check('the reason is the form’s own words', /Date of Birth \(YYYY\)|Validation Error/.test(after.dialogBody ?? ''), JSON.stringify({ body: (after.dialogBody ?? '').slice(0, 300) }));
  check('the file on disk is untouched', sha(copy) === before, JSON.stringify({ before, after: sha(copy) }));
  check('the document is still unsaved', after.dirty === true && after.saveState !== 'saved', JSON.stringify(after));
  await win.screenshot({ path: `${shots}/xfa-refused-save.png` });

  // the one dialog is the whole answer: closing it leaves a settled app
  await win.locator('#modal-root .modal .modal-actions .btn-primary').click();
  await win.waitForTimeout(800);
  const closed = await settled();
  check('closing it settles the app', closed.saving === false && closed.dialogTitle === null, JSON.stringify(closed));
  await win.screenshot({ path: `${shots}/xfa-refused-save-after-ok.png` });
  check('nothing was written by the refused save', sha(copy) === before, JSON.stringify({ after: sha(copy) }));
  check('the indicator does not say "Saving…"', !/Saving/.test(closed.saveText), JSON.stringify({ text: closed.saveText }));
}

// --- 2. the same form, a year it accepts ----------------------------------
{
  console.log('\n2. A year the form accepts, then Ctrl+S');
  const before = sha(copy);
  await typeYear('1985');
  await win.keyboard.press('Control+S');
  let after = null;
  for (let i = 0; i < 40; i++) {
    await win.waitForTimeout(250);
    const now = await settled();
    if (!now.saving && (now.saveState === 'saved' || now.dialogTitle)) { after = now; break; }
  }
  after ??= await settled();
  check('a save the form accepts ends too', after.saving === false, JSON.stringify(after));
  check('with no dialog', after.dialogTitle === null, JSON.stringify({ title: after.dialogTitle, body: after.dialogBody }));
  check('the file on disk is written', sha(copy) !== before, JSON.stringify({ before, after: sha(copy) }));
  check('the indicator settles on "Saved"', after.saveState === 'saved', JSON.stringify({ state: after.saveState, text: after.saveText }));
  // the answer is in the file's own form data, not just on the screen
  const form = await savedFormData(copy);
  check('the answer is in the saved form data', /<DOBYear>1985<\/DOBYear>/.test(form), form.slice(Math.max(0, form.indexOf('<PADOB>') - 40), form.indexOf('</PADOB>') + 9));
  await win.screenshot({ path: `${shots}/xfa-refused-save-accepted.png` });
  check('no page errors', errors.length === 0, errors.join(' | '));
}

await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
