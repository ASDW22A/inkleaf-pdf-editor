// SPDX-License-Identifier: GPL-3.0-or-later
// A form whose own scripts can't start still saves what was typed into it.
//
// When the scripts are off, saveXfa falls back to pdf.js's own save, which
// writes the answers it holds into the form's data. That is worth a test of
// its own: it is the path a person lands on when the sandbox doesn't come up,
// and the failure it could hide - a save that says "Saved" with the answers
// missing from the file - is the quiet kind.
//
//   node scripts/build.mjs && xvfb-run -a node tests/xfa-scripts-off.mjs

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
const FAMILY = 'Question 4 Person you are sponsoring Family Name';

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

const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-off-')), 'xfa-imm1344e.pdf');
fs.copyFileSync(fixture, copy);
const before = sha(copy);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-xfa-off-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, copy], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });

// The form's own script sandbox never comes up: its worker answers the first
// call with an error, which is what a sandbox that can't start looks like to
// the app. Every other worker in the app is left alone.
await win.addInitScript(() => {
  const Real = window.Worker;
  class Off extends Real {
    constructor(url, options) {
      super(url, options);
      if (!String(url).includes('script-worker')) return;
      this.postMessage = (m) => setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: { id: m.id, ok: false, error: 'the form scripts are off' } })), 0);
    }
  }
  window.Worker = Off;
});
await win.reload();
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 40000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => window.__inkleaf.xfaScripts()?.failed === true, null, { timeout: 40000 });
await win.waitForSelector('.page .xfaLayer input', { timeout: 30000 });
await win.waitForTimeout(500);

console.log('\n1. A form whose scripts never start, answered and saved');
check('the form\'s own scripts are off', await win.evaluate(() => window.__inkleaf.xfaScripts().failed === true && window.__inkleaf.xfaScripts().states.size === 0));

const point = (label) => win.evaluate((wanted) => {
  const el = [...document.querySelectorAll('.page .xfaLayer input, .page .xfaLayer textarea')].find((e) => e.getAttribute('aria-label') === wanted);
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, label);

const year = await point(YEAR);
check('the form still draws its fields', !!year);
await win.mouse.click(year.x, year.y);
await win.keyboard.press('Control+A');
await win.keyboard.type('1985');
const family = await point(FAMILY);
await win.mouse.click(family.x, family.y);
await win.keyboard.press('Control+A');
await win.keyboard.type('Qureshi');
await win.waitForTimeout(500);
check('typing is unsaved work', await win.evaluate(() => window.__inkleaf.getDoc().dirty === true));

await win.keyboard.press('Control+S');
let settled = null;
for (let i = 0; i < 80; i++) {
  await win.waitForTimeout(250);
  settled = await win.evaluate(() => ({
    saving: !document.querySelector('#busy')?.hidden,
    dialogTitle: document.querySelector('#modal-root .modal .modal-title')?.textContent?.trim() ?? null,
    dialogBody: document.querySelector('#modal-root .modal .modal-text')?.textContent?.trim() ?? null,
    saveState: document.querySelector('#save-state')?.dataset.state ?? null,
  }));
  if (!settled.saving && (settled.saveState === 'saved' || settled.dialogTitle)) break;
}
check('the save ends', settled?.saving === false, JSON.stringify(settled));
check('it says saved, with no dialog', settled?.saveState === 'saved' && settled?.dialogTitle === null, JSON.stringify(settled));
check('the file on disk is written', sha(copy) !== before);

// what the app said it saved has to be what the file holds
const form = await savedFormData(copy);
check('the saved form data has the year typed on screen', /<DOBYear>1985<\/DOBYear>/.test(form), (/<PADOB>[\s\S]{0,200}?<\/PADOB>/.exec(form)?.[0] ?? '').replace(/\s+/g, ' '));
check('and the name typed on screen', /Qureshi/.test(form), form.slice(Math.max(0, form.indexOf('Qureshi') - 120), form.indexOf('Qureshi') + 40).replace(/\s+/g, ' '));
check('and not the answers it was opened with', !/<DOBYear>1707<\/DOBYear>/.test(form));
await win.screenshot({ path: `${shots}/xfa-scripts-off.png` });
check('no page errors', errors.length === 0, errors.join(' | '));

await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
