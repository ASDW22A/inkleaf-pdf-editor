// SPDX-License-Identifier: GPL-3.0-or-later
// A save never reports success for an answer it did not write.
//
// The IMM 1344 form's own scripts take a few seconds to start. Typed into
// before they have, the field on screen is not yet linked to the form's
// engine, so the value used to be left out of the saved file while the
// indicator said "Saved" and the screen still showed it: the quietest way to
// lose an answer. A save now waits for the form to be up, so what is on screen
// is what gets written, and a form that never comes up ends the save instead.
//
//   node scripts/build.mjs && xvfb-run -a node tests/xfa-early-save.mjs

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

const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-early-')), 'xfa-imm1344e.pdf');
fs.copyFileSync(fixture, copy);
const before = sha(copy);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-early-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, copy], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

const nodes = () => win.evaluate(() => window.__inkleaf.xfaScripts()?.states?.size ?? 0);

// the field as soon as it is drawn, before the form's scripts have started
let field = null;
for (let i = 0; i < 200 && !field; i++) {
  field = await win.evaluate((label) => {
    const el = [...document.querySelectorAll('.page .xfaLayer input, .page .xfaLayer textarea')].find((e) => e.getAttribute('aria-label') === label);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, YEAR);
  if (!field) await win.waitForTimeout(50);
}

console.log('\n1. A year typed before the form\'s scripts have started, then Ctrl+S');
check('the field is drawn', !!field);
await win.mouse.click(field.x, field.y);
await win.keyboard.press('Control+A');
await win.keyboard.type('1985');
const atTyping = await nodes();
check('typed before the form\'s own scripts started', atTyping === 0, `engine had ${atTyping} nodes`);
await win.keyboard.press('Control+S');

// the save must settle by itself, and the file must have the year in it
let settled = null;
for (let i = 0; i < 120; i++) {
  await win.waitForTimeout(250);
  settled = await win.evaluate(() => ({
    saving: !document.querySelector('#busy')?.hidden,
    dialogTitle: document.querySelector('#modal-root .modal .modal-title')?.textContent?.trim() ?? null,
    dialogBody: document.querySelector('#modal-root .modal .modal-text')?.textContent?.trim() ?? null,
    saveState: document.querySelector('#save-state')?.dataset.state ?? null,
    saveText: (document.querySelector('#save-state')?.textContent ?? '').trim(),
  }));
  if (!settled.saving && (settled.saveState === 'saved' || settled.dialogTitle)) break;
}
check('the save ends', settled?.saving === false, JSON.stringify(settled));
check('it reports a save, not a refusal', settled?.saveState === 'saved' && settled?.dialogTitle === null, JSON.stringify(settled));
check('the file on disk is written', sha(copy) !== before);
const form = await savedFormData(copy);
check('the saved form data has the year that was on screen', /<DOBYear>1985<\/DOBYear>/.test(form), (/<PADOB>[\s\S]{0,200}?<\/PADOB>/.exec(form)?.[0] ?? '').replace(/\s+/g, ' '));
check('and not the one it was opened with', !/<DOBYear>1707<\/DOBYear>/.test(form));
const shown = await win.evaluate((label) => [...document.querySelectorAll('.page .xfaLayer input')].find((e) => e.getAttribute('aria-label') === label)?.value ?? null, YEAR);
check('the field still shows the year that was saved', shown === '1985', JSON.stringify({ shown }));
await win.screenshot({ path: `${shots}/xfa-early-save.png` });
check('no page errors', errors.length === 0, errors.join(' | '));

await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
