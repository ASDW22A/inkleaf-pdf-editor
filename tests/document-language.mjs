// SPDX-License-Identifier: GPL-3.0-or-later
// The document's language, as a property of the file: chosen where the file's
// other properties are shown, written into the catalog when the file is saved,
// undone like any other change, and read back from a file that has one.
//
//   node scripts/build.mjs && xvfb-run -a node tests/document-language.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-lang-profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 25000 });
await win.waitForTimeout(700);

console.log('the document language');

// the field is where the file's other properties are. The panel folds itself
// away when nothing is selected, so it is opened the way a person opens it.
const showPanel = async () => {
  const open = await win.evaluate(() => {
    const el = document.querySelector('.doc-lang');
    return !!el && !!el.offsetParent;
  });
  if (open) return;
  await win.evaluate(() => {
    const b = [...document.querySelectorAll('[data-command="toggle-inspector"]')].find((el) => el.offsetParent);
    if (b) b.click();
  });
  await win.waitForTimeout(400);
};
await showPanel();
await win.waitForTimeout(200);
const shown = await win.evaluate(() => {
  const select = document.querySelector('.doc-lang');
  return select ? { exists: true, value: select.value, options: select.options.length } : { exists: false };
});
check('the properties panel offers a language', shown.exists && shown.options > 5, JSON.stringify(shown));
check('and starts on what the file says, which for this file is nothing', shown.value === '', JSON.stringify(shown));

// chosen in the panel, saved, and read back out of the saved bytes
const saved = await win.evaluate(async () => {
  const select = document.querySelector('.doc-lang');
  select.value = 'ar';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  const { exportPdf, getDoc } = window.__inkleaf;
  const { bytes } = await exportPdf(getDoc());
  return { lang: getDoc().lang, data: Array.from(bytes) };
});
check('choosing a language sets it on the document', saved.lang === 'ar', String(saved.lang));
await showPanel();
await win.screenshot({ path: path.join(process.env.INKLEAF_SHOTS ?? os.tmpdir(), 'document-language.png') });

const { PDFDocument, PDFName, PDFString } = await import('pdf-lib');
const langOf = async (data) => {
  const pdf = await PDFDocument.load(Uint8Array.from(data), { updateMetadata: false });
  const value = pdf.catalog.get(PDFName.of('Lang'));
  return value instanceof PDFString ? value.decodeText() : null;
};
check('and the saved file states it in its catalog', (await langOf(saved.data)) === 'ar', String(await langOf(saved.data)));

// undone, and gone from the file
const undone = await win.evaluate(async () => {
  const { exportPdf, getDoc } = window.__inkleaf;
  getDoc().undo();
  const { bytes } = await exportPdf(getDoc());
  return { lang: getDoc().lang, data: Array.from(bytes) };
});
check('undo takes the language back off the document', undone.lang === null, String(undone.lang));
check('and the file saved after it states none', (await langOf(undone.data)) === null, String(await langOf(undone.data)));

// a file that already has one opens with it shown
const withLang = path.join(profile, 'with-language.pdf');
{
  const pdf = await PDFDocument.load(fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf')), { updateMetadata: false });
  pdf.catalog.set(PDFName.of('Lang'), PDFString.of('fr'));
  fs.writeFileSync(withLang, await pdf.save());
}
const hookKind = await win.evaluate(() => typeof window.__inkleaf.docLanguage);
check('the app can be asked what a file states', hookKind === 'function', hookKind);
// the bytes go in directly: this is about what opening reads, not about the
// path the window is allowed to fetch from
const second = await win.evaluate(async (data) => {
  try {
    return await window.__inkleaf.docLanguage(Uint8Array.from(data));
  } catch (err) {
    return `error: ${err && err.message ? err.message : String(err)}`;
  }
}, Array.from(fs.readFileSync(withLang)));
check('a file that already states a language opens with it', second === 'fr', String(second));

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
await app.close().catch(() => {});
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
