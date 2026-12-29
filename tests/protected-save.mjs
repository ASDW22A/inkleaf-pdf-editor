// SPDX-License-Identifier: GPL-3.0-or-later
// A protected PDF (owner password set, "no changes") is written out without
// its protection by any save, because the protection only ever lived in the
// file's own bytes. That must be asked before it happens, not announced after
// it is done. This drives the real window: it edits a protected PDF, presses
// Ctrl+S, and takes each answer in turn - keep the protection and save a copy
// next to the original, save without the protection over the original, cancel
// - then reads the files on disk back with pikepdf.
//
//   node scripts/build.mjs && xvfb-run -a node tests/protected-save.mjs
//
// Screenshots go to $INKLEAF_SHOTS when it is set, else to a folder of their own.

import { _electron as electron } from 'playwright-core';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'tests', 'fixtures');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-protected-'));
const shots = process.env.INKLEAF_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-protected-shots-'));
fs.mkdirSync(shots, { recursive: true });

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** What the file on disk is, read by pikepdf rather than by the app. */
function pdfFacts(file, password = '') {
  const script = `
import json, sys, pikepdf
try:
    p = pikepdf.open(sys.argv[1], password=sys.argv[2])
except pikepdf.PasswordError:
    print(json.dumps({"opens": False}))
    sys.exit(0)
print(json.dumps({
    "opens": True,
    "encrypted": p.is_encrypted,
    "P": int(p.encryption.P) if p.is_encrypted else 0,
    "allowPrint": bool(p.allow.print_lowres),
    "allowCopy": bool(p.allow.extract),
    "allowEdit": bool(p.allow.modify_other),
    "pages": len(p.pages),
    "annots": len(p.pages[0].get("/Annots", [])),
}))
`;
  return JSON.parse(execFileSync('python3', ['-c', script, file, password]).toString());
}

const launch = async (file, { waitPages = true } = {}) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-protected-profile-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
  if (waitPages) await pages(win);
  return { app, win, profile };
};
const pages = async (win) => {
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(600);
};

/** The Save dialog the app would show, answered with `target`. */
const answerSaveDialog = (app, target) =>
  app.evaluate(({ dialog }, p) => {
    globalThis.__saveDefaults = [];
    dialog.showSaveDialog = async (_win, options) => {
      globalThis.__saveDefaults.push(options?.defaultPath ?? '');
      return { canceled: false, filePath: p };
    };
  }, target);
const lastSaveDefault = (app) => app.evaluate(() => globalThis.__saveDefaults?.at(-1) ?? '');

const modalOpen = (win) => win.evaluate(() => !!document.querySelector('#modal-root .modal'));
const modal = async (win) => {
  await win.waitForSelector('#modal-root .modal', { timeout: 15000 });
  return win.evaluate(() => ({
    title: document.querySelector('#modal-root .modal-title')?.textContent?.trim() ?? '',
    body: document.querySelector('#modal-root .modal-text')?.textContent?.trim() ?? '',
    buttons: [...document.querySelectorAll('#modal-root .modal-actions button')].map((b) => b.textContent?.trim() ?? ''),
    primary: document.querySelector('#modal-root .modal-actions .btn-primary')?.textContent?.trim() ?? '',
  }));
};
const press = async (win, label) => {
  await win.evaluate((wanted) => {
    const button = [...document.querySelectorAll('#modal-root .modal-actions button')].find((b) => (b.textContent ?? '').trim() === wanted);
    if (!button) throw new Error(`no button called ${wanted}`);
    button.click();
  }, label);
  await win.waitForSelector('#modal-root .modal', { state: 'detached', timeout: 10000 });
};
const dirty = (win) => win.evaluate(() => window.__inkleaf.getDoc().dirty);
/** Closes the window without the "save changes?" question holding it open. */
const quit = async (app, win) => {
  await win.evaluate(() => {
    for (const open of window.__inkleaf.allDocs()) open.markSaved(open.name, open.path);
  });
  await win.waitForTimeout(300);
  await closeApp(app);
};
const tabTitle = (win) => win.evaluate(() => document.querySelector('.tab')?.textContent?.trim() ?? '');

/** A comment on page one: an edit that is in the saved file as a PDF annotation. */
let notes = 0;
const mark = async (win, text = 'checked against the contract') => {
  await win.evaluate((body) => {
    const doc = window.__inkleaf.getDoc();
    const page = doc.pages[0];
    doc.addAnnot(page.id, {
      id: `protected-save-${Math.random().toString(36).slice(2)}`,
      type: 'note', pageId: page.id, x: 60, y: 60, w: 24, h: 24,
      text: body, color: '#ffd400', author: 'InkLeaf PDF', created: Date.now(),
    });
  }, `${text} ${++notes}`);
  await win.waitForTimeout(400);
};

const waitFor = async (win, what, test, ms = 20000) => {
  for (let i = 0; i < ms / 100; i++) {
    if (test()) return true;
    await win.waitForTimeout(100);
  }
  throw new Error(`timed out waiting for ${what}`);
};

// --- an owner-locked PDF: keep the protection -----------------------------
console.log('\nA file locked against changes, saved with the protection kept');

const locked = path.join(folder, 'owner-locked.pdf');
fs.copyFileSync(path.join(fixtures, 'owner-locked.pdf'), locked);
const lockedBefore = sha(locked);
const lockedFacts = pdfFacts(locked);
check('the fixture is locked against changes', lockedFacts.encrypted && !lockedFacts.allowEdit, JSON.stringify(lockedFacts));

let { app, win, profile } = await launch(locked);
await mark(win);
check('there are changes to save', await dirty(win));

const copy = path.join(folder, 'owner-locked (copy, still protected).pdf');
await answerSaveDialog(app, copy);
await win.keyboard.press('Control+s');
const asked = await modal(win);
console.log(`  the window says: ${JSON.stringify({ title: asked.title, buttons: asked.buttons })}`);
await win.screenshot({ path: path.join(shots, 'protected-save-1-prompt.png') });
check('the save stops and asks about the protection', /protection/i.test(asked.title), asked.title);
check('it names the file it is about', asked.body.includes('owner-locked.pdf'), asked.body);
check('it says the saved file will no longer be restricted', /no longer restricted/i.test(asked.body), asked.body);
check('keeping the protection is the default answer', asked.primary === 'Keep Protection, Save a Copy', asked.primary);
check('it offers keeping it, dropping it, or nothing', ['Keep Protection, Save a Copy', 'Save Without Protection', 'Cancel'].every((b) => asked.buttons.includes(b)), asked.buttons.join(', '));
check('nothing is written while the question is open', sha(locked) === lockedBefore && !fs.existsSync(copy));

await press(win, 'Keep Protection, Save a Copy');
await waitFor(win, 'the copy to be written', () => fs.existsSync(copy));
const offered = await lastSaveDefault(app);
check('the copy is offered next to the original', path.dirname(offered) === path.dirname(locked) && path.basename(offered).startsWith('owner-locked (copy'), offered);
check('the original is byte for byte what it was', sha(locked) === lockedBefore);

const copyFacts = pdfFacts(copy);
console.log(`  the copy: ${JSON.stringify(copyFacts)}`);
check('the copy is written', fs.existsSync(copy));
check('the copy is still protected', copyFacts.encrypted === true, JSON.stringify(copyFacts));
check('the copy still refuses changes', copyFacts.allowEdit === false, JSON.stringify(copyFacts));
check('the copy keeps what may be printed and copied', copyFacts.allowPrint === lockedFacts.allowPrint && copyFacts.allowCopy === lockedFacts.allowCopy, `${JSON.stringify(copyFacts)} vs ${JSON.stringify(lockedFacts)}`);
check('the tab goes on with the copy', (await tabTitle(win)).includes('owner-locked (copy, still protected)'), await tabTitle(win));
check('the copy holds the change', copyFacts.annots === lockedFacts.annots + 1, `${copyFacts.annots} vs ${lockedFacts.annots}`);
check('the original does not', pdfFacts(locked).annots === lockedFacts.annots);
await win.screenshot({ path: path.join(shots, 'protected-save-2-copy.png') });

// --- a second save does not ask again -------------------------------------
console.log('\na second save, after the question was answered');
const copyBefore = sha(copy);
await mark(win);
check('there are changes to save again', await dirty(win));
await win.keyboard.press('Control+s');
await win.waitForTimeout(2500);
check('the second save does not ask again', !(await modalOpen(win)));
check('the second save writes the copy again', sha(copy) !== copyBefore);
check('the original is still untouched', sha(locked) === lockedBefore);
check('the copy is still protected', pdfFacts(copy).encrypted === true);
check('the copy is saved', !(await dirty(win)));
await win.screenshot({ path: path.join(shots, 'protected-save-3-second-save.png') });
await quit(app, win);

// --- an owner-locked PDF: cancel ------------------------------------------
console.log('\ncancelling leaves the file and the work alone');
({ app, win, profile } = await launch(locked));
await mark(win);
await win.keyboard.press('Control+s');
await modal(win);
await press(win, 'Cancel');
await win.waitForTimeout(800);
check('cancel writes nothing', sha(locked) === lockedBefore);
check('cancel keeps the work unsaved, not lost', await dirty(win));
check('cancel leaves the file that was opened in the tab', (await tabTitle(win)).includes('owner-locked'), await tabTitle(win));
await win.screenshot({ path: path.join(shots, 'protected-save-4-cancel.png') });

// Save As: the copy is the file the person names, and it is locked too
const asCopy = path.join(folder, 'owner-locked (renamed).pdf');
await answerSaveDialog(app, asCopy);
await win.evaluate(() => window.__inkleaf.run('save-as'));
const forSaveAs = await modal(win);
console.log(`  Save As asks: ${JSON.stringify({ title: forSaveAs.title, buttons: forSaveAs.buttons })}`);
check('Save As asks about the protection too', /protection/i.test(forSaveAs.title), forSaveAs.title);
check('Save As offers keeping it or not', forSaveAs.buttons.includes('Keep the Protection') && forSaveAs.buttons.includes('Save Without Protection'), forSaveAs.buttons.join(', '));
check('keeping it is the default answer for Save As', forSaveAs.primary === 'Keep the Protection', forSaveAs.primary);
await press(win, 'Keep the Protection');
await waitFor(win, 'the file to be written', () => fs.existsSync(asCopy));
const asFacts = pdfFacts(asCopy);
check('the file Save As wrote is still protected', asFacts.encrypted === true && asFacts.allowEdit === false, JSON.stringify(asFacts));
check('the file that was opened is untouched', sha(locked) === lockedBefore);
check('the tab goes on with it', (await tabTitle(win)).includes('owner-locked (renamed)'), await tabTitle(win));
await win.screenshot({ path: path.join(shots, 'protected-save-5-save-as.png') });
await quit(app, win);

// --- an owner-locked PDF: save without the protection ---------------------
console.log('\nsaving without the protection, over the original');
({ app, win, profile } = await launch(locked));
await mark(win);
await win.keyboard.press('Control+s');
await modal(win);
await press(win, 'Save Without Protection');
await waitFor(win, 'the original to be written', () => sha(locked) !== lockedBefore);
await win.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
const stripped = pdfFacts(locked);
console.log(`  the file: ${JSON.stringify(stripped)}`);
check('the chosen file is written over', sha(locked) !== lockedBefore);
check('it is no longer protected', stripped.encrypted === false, JSON.stringify(stripped));
check('it holds the change', stripped.annots === lockedFacts.annots + 1, `${stripped.annots} vs ${lockedFacts.annots}`);
await win.screenshot({ path: path.join(shots, 'protected-save-6-without.png') });
await quit(app, win);

// --- a PDF that needs its password to open --------------------------------
console.log('\na PDF that needs a password to open, unlocked, then saved');
const secret = path.join(folder, 'password.pdf');
fs.copyFileSync(path.join(fixtures, 'password.pdf'), secret);
const secretBefore = sha(secret);
const secretCopy = path.join(folder, 'password (copy, still protected).pdf');
({ app, win, profile } = await launch(secret, { waitPages: false }));
const wanted = await modal(win);
check('it asks for the password', /password/i.test(wanted.title), wanted.title);
await win.fill('#modal-root .modal-body input[type="password"]', 'open-sesame');
await win.screenshot({ path: path.join(shots, 'protected-save-7-password.png') });
await press(win, 'OK');
await pages(win);
await mark(win);
await answerSaveDialog(app, secretCopy);
await win.keyboard.press('Control+s');
const askedAgain = await modal(win);
check('saving it asks about the protection too', /protection/i.test(askedAgain.title), askedAgain.title);
check('the question names the file', askedAgain.body.includes('password.pdf'), askedAgain.body);
await press(win, 'Keep Protection, Save a Copy');
await waitFor(win, 'the copy to be written', () => fs.existsSync(secretCopy));
check('the original password-protected file is untouched', sha(secret) === secretBefore);
check('the copy does not open without the password', pdfFacts(secretCopy).opens === false, JSON.stringify(pdfFacts(secretCopy)));
const secretCopyFacts = pdfFacts(secretCopy, 'open-sesame');
console.log(`  the copy: ${JSON.stringify(secretCopyFacts)}`);
check('the copy opens with the password', secretCopyFacts.opens === true, JSON.stringify(secretCopyFacts));
check('the copy is still encrypted', secretCopyFacts.encrypted === true, JSON.stringify(secretCopyFacts));
await win.screenshot({ path: path.join(shots, 'protected-save-8-password-copy.png') });
await quit(app, win);

// --- an ordinary file: no question ---------------------------------------
console.log('\nan ordinary PDF saves without a question');
const plain = path.join(folder, 'plain.pdf');
fs.copyFileSync(path.join(fixtures, 'sample.pdf'), plain);
const plainBefore = sha(plain);
({ app, win, profile } = await launch(plain));
await mark(win);
await win.keyboard.press('Control+s');
await win.waitForTimeout(2500);
check('no question is asked', !(await modalOpen(win)));
check('the file is saved', sha(plain) !== plainBefore && !(await dirty(win)));
await quit(app, win);

console.log(`\nScreenshots: ${shots}`);
fs.rmSync(folder, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
