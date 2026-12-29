// SPDX-License-Identifier: GPL-3.0-or-later
// A document changed by another program while it is open must not be replaced
// without being asked. This drives the real window: it saves a document, has a
// second process rewrite that file, then presses Ctrl+S and takes each answer
// in turn.
//
//   xvfb-run -a node tests/changed-on-disk.mjs

import { _electron as electron } from 'playwright-core';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-changed-'));
const docPath = path.join(folder, 'report.pdf');
const copyPath = path.join(folder, 'report (copy).pdf');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-changed-profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });

const waitFor = async (what, test, ms = 20000) => {
  for (let i = 0; i < ms / 100; i++) {
    if (test()) return true;
    await win.waitForTimeout(100);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const stubSaveAs = (target) =>
  app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, target);
const modal = async () => {
  await win.waitForSelector('#modal-root .modal', { timeout: 15000 });
  return win.evaluate(() => ({
    title: document.querySelector('#modal-root .modal-title')?.textContent?.trim() ?? '',
    body: document.querySelector('#modal-root .modal-text')?.textContent?.trim() ?? '',
    buttons: [...document.querySelectorAll('#modal-root .modal-actions button')].map((b) => b.textContent?.trim() ?? ''),
  }));
};
const press = async (label) => {
  await win.evaluate((wanted) => {
    const button = [...document.querySelectorAll('#modal-root .modal-actions button')].find((b) => (b.textContent ?? '').trim() === wanted);
    if (!button) throw new Error(`no button called ${wanted}`);
    button.click();
  }, label);
  await win.waitForSelector('#modal-root .modal', { state: 'detached', timeout: 10000 });
};
const dirty = () => win.evaluate(() => !!document.querySelector('.tab.dirty'));
const mark = async () => {
  await win.evaluate(() => window.__inkleaf.editor.setTool('rect'));
  const p = await win.evaluate(() => { const r = document.querySelector('.page').getBoundingClientRect(); return { x: r.left, y: r.top }; });
  await win.mouse.move(p.x + 90, p.y + 90);
  await win.mouse.down();
  await win.mouse.move(p.x + 200, p.y + 170, { steps: 6 });
  await win.mouse.up();
  await win.waitForTimeout(400);
};

// --- the document, saved by the app ---------------------------------------
await stubSaveAs(docPath);
await win.evaluate(() => window.__inkleaf.run('save-as'));
await waitFor('the document to be written', () => fs.existsSync(docPath));
await win.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
const inkleafBytes = sha(docPath);

// --- another program writes the same file --------------------------------
// A different, valid PDF, the way another editor would leave it.
const otherProgram = fs.readFileSync(path.join(root, 'tests/fixtures/table.pdf'));
fs.writeFileSync(docPath, otherProgram);
const otherHash = sha(docPath);
check('the file on disk is now the other program’s', otherHash !== inkleafBytes);

await mark();
check('there are unsaved changes to save', await dirty());
await win.keyboard.press('Control+s');
const told = await modal();
console.log(`  the window says: ${JSON.stringify(told)}`);
check('the save stops and says the file was changed', /changed/i.test(told.title), told.title);
check('it names the document', told.body.includes('report.pdf'), told.body);
check('it offers a copy, replacing it, or nothing', ['Save a Copy…', 'Save Over It', 'Cancel'].every((b) => told.buttons.includes(b)), told.buttons.join(','));
check('the other program’s file is still there, untouched', sha(docPath) === otherHash);

// --- Cancel: nothing is written ------------------------------------------
await press('Cancel');
await win.waitForTimeout(600);
check('Cancel writes nothing', sha(docPath) === otherHash);
check('Cancel leaves the work unsaved, not lost', await dirty());

// --- Save Over It: the person chose to replace it -------------------------
await win.keyboard.press('Control+s');
await modal();
await press('Save Over It');
await waitFor('the save to finish', () => sha(docPath) !== otherHash);
await win.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
check('Save Over It writes the document over the other program’s', sha(docPath) !== otherHash);
check('the document is saved', !(await dirty()));

// --- Save a Copy: both versions survive ----------------------------------
const overBytes = sha(docPath);
fs.writeFileSync(docPath, otherProgram);
const otherAgain = sha(docPath);
await mark();
await stubSaveAs(copyPath);
await win.keyboard.press('Control+s');
await modal();
await press('Save a Copy…');
await waitFor('the copy to be written', () => fs.existsSync(copyPath));
await win.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
check('Save a Copy writes the copy', fs.existsSync(copyPath) && sha(copyPath) !== otherAgain);
check('Save a Copy leaves the other program’s file alone', sha(docPath) === otherAgain);
check('the document is now the copy', (await win.evaluate(() => document.querySelector('.tab')?.textContent ?? '')).includes('report (copy)'));
console.log(`  over-write: ${overBytes.slice(0, 8)}  other program: ${otherAgain.slice(0, 8)}  copy: ${sha(copyPath).slice(0, 8)}`);

await closeApp(app);
fs.rmSync(folder, { recursive: true, force: true });
fs.rmSync(profile, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
