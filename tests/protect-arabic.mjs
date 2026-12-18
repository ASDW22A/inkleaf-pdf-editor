// SPDX-License-Identifier: GPL-3.0-or-later
// An Arabic password through the real dialog, and back in through the real
// password prompt.
//
// PDF 2.0 encryption puts the password through SASLprep, whose bidirectional
// rule refuses a password that mixes Arabic and Latin letters or that does not
// both start and end with an Arabic letter. "كلمة-السر-٢٠٢٦" is such a password:
// protecting a copy with it used to fail with a bare "decryption error", and a
// file protected elsewhere with it could not be opened at all (see
// core/vendor/README.md). This case drives the dialog the user drives, checks
// the saved copy with qpdf, and then opens both that copy and a qpdf-protected
// file in the app.
//
//   node scripts/build.mjs && xvfb-run -a node tests/protect-arabic.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sample = path.join(root, 'tests/fixtures/sample.pdf');
const qpdfFile = path.join(root, 'tests/fixtures/arabic-password-qpdf.pdf');
const PASSWORD = 'كلمة-السر-٢٠٢٦';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const qpdf = (...args) => {
  try {
    return { ok: true, out: execFileSync('qpdf', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
};
const textOf = (file) => execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });

/** Opens a file in the app and waits until a page is drawn. */
async function launch(file, profileName) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `inkleaf-${profileName}-`));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 900 });
  return { app, win, errors };
}

/** The text of the first page as the app itself reads it back. */
const firstPageText = (win) => win.evaluate(async () => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  const proxy = await doc.sources.get(page.src).pdf.getPage(page.index + 1);
  const runs = await window.__inkleaf.pageRuns(proxy);
  return runs.map((r) => r.str).join(' ');
});

// --- 1. the protect dialog ------------------------------------------------------------

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-protected-'));
{
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-protect-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, sample],
    cwd: root,
    // a test cannot answer a native save dialog: the app writes the copy here
    env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_SAVE_COPY_TO: outDir },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

  await win.evaluate(() => { void window.__inkleaf.run('protect').catch(() => {}); });
  await win.waitForSelector('.modal .protect', { timeout: 8000 });
  const fields = win.locator('.modal .protect input[type="password"]:visible');
  const fieldCount = await fields.count();
  check('the dialog asks for the password twice', fieldCount === 2, `${fieldCount} visible password fields`);
  await fields.nth(0).fill(PASSWORD);
  await fields.nth(1).fill(PASSWORD);
  await win.locator('.modal-actions .btn-primary').click();

  const copy = path.join(outDir, 'sample (protected).pdf');
  const deadline = Date.now() + 30000;
  while (!fs.existsSync(copy) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  check('the dialog saves a protected copy', fs.existsSync(copy), `nothing at ${copy}`);
  check('the app reports no error while protecting', errors.length === 0, errors.join('; '));
  await app.close();
}

if (!fs.existsSync(path.join(outDir, 'sample (protected).pdf'))) {
  console.log('\nno copy to check: stopping here');
  process.exit(1);
}
const copy = path.join(outDir, 'sample (protected).pdf');

// --- 2. qpdf on the copy ---------------------------------------------------------------

const enc = qpdf('--show-encryption', `--password=${PASSWORD}`, copy);
check('qpdf opens the copy with the password', enc.ok && enc.out.includes('Supplied password is user password'), enc.out.slice(0, 200));
check('the copy is revision 6', enc.ok && /^R = 6$/m.test(enc.out), enc.out.slice(0, 200));
check('the copy is AESv3', enc.ok && enc.out.includes('file encryption method: AESv3'), enc.out.slice(0, 200));

const locked = qpdf('--show-encryption', copy);
check('qpdf refuses the copy without the password', !locked.ok || /invalid password/i.test(locked.out), locked.out.slice(0, 200));

const plain = path.join(outDir, 'qpdf-decrypted.pdf');
const dec = qpdf(`--password=${PASSWORD}`, '--decrypt', copy, plain);
check('qpdf decrypts the copy', dec.ok, dec.out.slice(0, 300));
check('poppler reads the same text out of it', dec.ok && textOf(plain) === textOf(sample),
  dec.ok ? `${textOf(plain).slice(0, 120)} !== ${textOf(sample).slice(0, 120)}` : 'no decrypted file');

// --- 3. the app opens the copy it made -------------------------------------------------

{
  const { app, win, errors } = await launch(copy, 'reopen-own');
  await win.waitForSelector('.modal input[type="password"]', { timeout: 15000 });
  await win.locator('.modal input[type="password"]').fill(PASSWORD);
  await win.locator('.modal-actions .btn-primary').click();
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  const text = await firstPageText(win);
  check('the app opens its own copy with the password', /Invoice number/.test(text), text.slice(0, 160));
  check('the app reports no error opening its own copy', errors.length === 0, errors.join('; '));
  await app.close();
}

// --- 4. the app opens a file qpdf protected with the same password ---------------------

{
  const { app, win, errors } = await launch(qpdfFile, 'reopen-qpdf');
  await win.waitForSelector('.modal input[type="password"]', { timeout: 15000 });
  await win.locator('.modal input[type="password"]').fill(PASSWORD);
  await win.locator('.modal-actions .btn-primary').click();
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  const text = await firstPageText(win);
  check('the app opens a qpdf-protected Arabic-password file', /Invoice number/.test(text), text.slice(0, 160));
  check('the app reports no error opening qpdf’s file', errors.length === 0, errors.join('; '));
  await app.close();
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
