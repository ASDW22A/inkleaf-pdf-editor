// SPDX-License-Identifier: GPL-3.0-or-later
// Two windows, one file. A save in one window must look, from the other
// window, exactly like what it is: another program writing the file. So the
// second window's save stops and asks - it does not replace the first window's
// work without a word.
//
//   node scripts/build.mjs && xvfb-run -a node tests/two-windows-same-file.mjs
//
// INKLEAF_SHOTS_DIR=<folder> keeps the screenshots and the documents behind them.

import { _electron as electron } from 'playwright-core';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.INKLEAF_SHOTS_DIR ?? '';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-twowin-'));
const file = path.join(folder, 'shared.pdf');
fs.copyFileSync(path.join(root, 'tests/fixtures/paragraph.pdf'), file);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-twowin-p-'));

const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});

const ready = async (win) => {
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
  // a save of its own would race the one this test is timing
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(400);
};
const waitFor = async (win, what, test, ms = 20000) => {
  for (let i = 0; i < ms / 100; i++) {
    if (await test()) return true;
    await win.waitForTimeout(100);
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** A word of text written into the page, so whose work is on disk can be read back. */
const mark = async (win, id, text) => {
  await win.evaluate(([id, text]) => {
    const doc = window.__inkleaf.getDoc();
    const pageId = doc.pages[0].id;
    doc.addAnnot(pageId, {
      id, type: 'text', pageId, x: 60, y: 60, text,
      size: 14, font: 'sans', bold: false, italic: false, color: '#ff0000', angle: 0,
    });
  }, [id, text]);
  await win.waitForTimeout(400);
};

/** The text on page 1 of a file on disk, read by the app's own PDF reader. */
const textOnDisk = (win) =>
  win.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const pdf = await window.__inkleaf.openPdf(bytes);
    const page = await pdf.getPage(1);
    const content = await page.getTextContent();
    return content.items.map((item) => item.str).join(' ');
  }, fs.readFileSync(file).toString('base64'));

const save = async (win) => {
  await win.evaluate(() => window.__inkleaf.run('save')).catch(() => {});
  await win.waitForTimeout(500);
};
const modalIn = async (win, ms = 5000) => {
  const seen = await win.waitForSelector('#modal-root .modal', { timeout: ms }).then(() => true).catch(() => false);
  if (!seen) return null;
  return win.evaluate(() => ({
    title: document.querySelector('#modal-root .modal-title')?.textContent?.trim() ?? '',
    body: document.querySelector('#modal-root .modal-text')?.textContent?.trim() ?? '',
    buttons: [...document.querySelectorAll('#modal-root .modal-actions button')].map((b) => b.textContent?.trim() ?? ''),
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

const win1 = await app.firstWindow();
await ready(win1);
await win1.waitForFunction(() => !!window.__inkleaf.getDoc()?.path && !!document.querySelector('.page canvas'), null, { timeout: 30000 });

// --- a second window, the same file opened in it --------------------------
await win1.evaluate(() => window.__inkleaf.run('new-window'));
const win2 = await app.waitForEvent('window');
await ready(win2);
await app.evaluate(({ dialog }, p) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
}, file);
await win2.evaluate(() => window.__inkleaf.run('open'));
await waitFor(win2, 'the file in the second window', () =>
  win2.evaluate(() => window.__inkleaf.getDoc()?.path === window.__inkleaf.getDoc()?.path && !!window.__inkleaf.getDoc()?.path));
check('the second window has the same file open', (await win2.evaluate(() => window.__inkleaf.getDoc().path)) === file);
check('the first window still has it', (await win1.evaluate(() => window.__inkleaf.getDoc().path)) === file);

const started = sha(file);

// --- a change saved in the first window -----------------------------------
await mark(win1, 'win-one', 'WINDOWONE');
await save(win1);
await waitFor(win1, 'the first window’s save', async () => sha(file) !== started);
await win1.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
const afterFirst = sha(file);
const firstText = await textOnDisk(win1);
console.log(`  after the first window's save: ${JSON.stringify(firstText)}`);
check('the first window’s change is on disk', firstText.includes('WINDOWONE'));

// --- a change saved in the second window ----------------------------------
await mark(win2, 'win-two', 'WINDOWTWO');
check('the second window has unsaved changes', await dirty(win2));
await save(win2);

const asked = await modalIn(win2, 5000);
console.log(`  the second window was asked: ${JSON.stringify(asked)}`);
check('the second window is asked before it replaces the first window’s work', asked !== null, JSON.stringify(asked));
check('and the first window’s file is untouched while it waits', sha(file) === afterFirst);
if (!asked) {
  const secondText = await textOnDisk(win2);
  console.log(`  what is on disk after the second window's save: ${JSON.stringify(secondText)}`);
  check('the second window’s save replaced the first window’s work without asking',
    secondText.includes('WINDOWTWO') && !secondText.includes('WINDOWONE'), secondText);
}

if (asked) {
  check('the prompt is the one for another program changing the file', /changed/i.test(asked.title), asked.title);
  check('it offers a copy, replacing it, or nothing', ['Save a Copy…', 'Save Over It', 'Cancel'].every((b) => asked.buttons.includes(b)), asked.buttons.join(', '));
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await win2.screenshot({ path: path.join(shots, 'two-windows-prompt.png') });
  }

  // Cancel: nothing written, the work still there
  await press(win2, 'Cancel');
  await win2.waitForTimeout(800);
  check('Cancel writes nothing', sha(file) === afterFirst);
  check('Cancel leaves the second window’s work unsaved', await dirty(win2));

  // Save Over It: the person chose to replace it
  await save(win2);
  await modalIn(win2);
  await press(win2, 'Save Over It');
  await waitFor(win2, 'the second window’s save', async () => sha(file) !== afterFirst);
  await win2.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
  const overText = await textOnDisk(win2);
  console.log(`  after Save Over It: ${JSON.stringify(overText)}`);
  check('Save Over It writes the second window’s document over the first window’s',
    overText.includes('WINDOWTWO') && !overText.includes('WINDOWONE'));

  // Save a Copy: both versions survive
  await mark(win1, 'win-one-again', 'WINDOWONEAGAIN');
  const atFirst = sha(file);
  await save(win1);
  const askedAgain = await modalIn(win1, 4000);
  check('the first window is asked too, by the second window’s save', askedAgain !== null, JSON.stringify(askedAgain));
  if (askedAgain) await press(win1, 'Save Over It');
  await waitFor(win1, 'the first window’s second save', async () => sha(file) !== atFirst);
  const before = sha(file);
  const copy = path.join(folder, 'shared (copy).pdf');
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, copy);
  await save(win2);
  const third = await modalIn(win2);
  if (third) {
    await press(win2, 'Save a Copy…');
    await waitFor(win2, 'the copy', async () => fs.existsSync(copy));
    const copyText = await win2.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const pdf = await window.__inkleaf.openPdf(bytes);
      const page = await pdf.getPage(1);
      const content = await page.getTextContent();
      return content.items.map((item) => item.str).join(' ');
    }, fs.readFileSync(copy).toString('base64'));
    console.log(`  after Save a Copy: ${JSON.stringify(copyText)}`);
    check('Save a Copy keeps the second window’s work', copyText.includes('WINDOWTWO'));
    check('Save a Copy leaves the file on disk alone', sha(file) === before);
  } else {
    check('Save a Copy is offered again', false, 'no prompt on the second save');
  }
}

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 6000))]);
if (!shots) {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.rmSync(profile, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
