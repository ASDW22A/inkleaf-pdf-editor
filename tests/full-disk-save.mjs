// SPDX-License-Identifier: GPL-3.0-or-later
// The save the audit reproduced, in the real window: a document that lives on
// a disk with no room left. A small tmpfs stands in for the full disk, so the
// app gets a real ENOSPC from the kernel rather than a pretend one.
//
//   xvfb-run -a unshare -rm sh -c 'mkdir -p /tmp/inkleaf-ram && mount -t tmpfs -o size=2M tmpfs /tmp/inkleaf-ram && node tests/full-disk-save.mjs'
//
// What it checks: the document on disk is byte for byte what it was, nothing
// half-written is left behind, the document stays open and unsaved, saving
// again once there is room works, and a Save As that runs out of room leaves
// an existing file at that name alone.

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ram = process.env.INKLEAF_RAM_DIR || '/tmp/inkleaf-ram';
const docPath = path.join(ram, 'audit.pdf');
const existing = path.join(ram, 'existing.pdf');
const fresh = path.join(ram, 'new.pdf');
const filler = path.join(ram, 'filler.bin');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const freeBytes = () => {
  const s = fs.statfsSync(ram);
  return Number(s.bavail) * Number(s.bsize);
};
const leftBehind = () => fs.readdirSync(ram).filter((n) => n.includes('.inkleaf-'));
const strayInTemp = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('audit.pdf') || n.startsWith('.audit.pdf'));
const qpdfOk = (file) => {
  try {
    execFileSync('qpdf', ['--check', file], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};

// --- the small disk --------------------------------------------------------
fs.mkdirSync(ram, { recursive: true });
const s = fs.statfsSync(ram);
const sizeMb = (Number(s.blocks) * Number(s.bsize)) / (1024 * 1024);
if (sizeMb > 16) {
  console.log(`  ✗ ${ram} is ${sizeMb.toFixed(1)} MB, not the small tmpfs this test needs.`);
  console.log('    Run it as: xvfb-run -a unshare -rm sh -c \'mkdir -p /tmp/inkleaf-ram && mount -t tmpfs -o size=2M tmpfs /tmp/inkleaf-ram && node tests/full-disk-save.mjs\'');
  process.exit(1);
}
console.log(`  the disk is a ${sizeMb.toFixed(1)} MB tmpfs at ${ram}`);

const fill = () => {
  const fd = fs.openSync(filler, 'w');
  const chunk = Buffer.alloc(4096, 0x2a);
  for (;;) {
    try {
      fs.writeSync(fd, chunk);
    } catch (err) {
      if (err.code !== 'ENOSPC') throw err;
      break;
    }
  }
  fs.closeSync(fd);
};
const empty = () => {
  try {
    fs.unlinkSync(filler);
  } catch {}
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-full-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/vertical.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });

const modal = async () => {
  await win.waitForSelector('#modal-root .modal', { timeout: 15000 });
  return win.evaluate(() => ({
    title: document.querySelector('#modal-root .modal-title')?.textContent?.trim() ?? '',
    body: document.querySelector('#modal-root .modal-text')?.textContent?.trim() ?? '',
  }));
};
const dismiss = async () => {
  await win.evaluate(() => {
    const button = document.querySelector('#modal-root .modal-actions button');
    if (button) button.click();
  });
  await win.waitForSelector('#modal-root .modal', { state: 'detached', timeout: 10000 });
};
const dirty = () => win.evaluate(() => !!document.querySelector('.tab.dirty'));

// --- a document InkLeaf itself writes, on that disk ------------------------
// Save As is stubbed to answer without a native dialog, which is the only way
// to say where to save from a test.
const stubSaveAs = (target) =>
  app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, target);
await stubSaveAs(docPath);
await win.evaluate(() => window.__inkleaf.run('save-as'));
const waitFor = async (what, test, ms = 20000) => {
  for (let i = 0; i < ms / 100; i++) {
    if (test()) return true;
    await win.waitForTimeout(100);
  }
  throw new Error(`timed out waiting for ${what}`);
};
await waitFor('the document to be written', () => fs.existsSync(docPath));
await waitFor('the tab to be saved', () => !fs.existsSync(path.join(ram, '.busy')) && true);
await win.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
check('the document was saved onto the small disk', fs.existsSync(docPath));
check('the document is a valid PDF', qpdfOk(docPath));
const written = sha(docPath);
console.log(`  the document InkLeaf wrote is ${fs.statSync(docPath).size} bytes`);

// a mark, so the version to be saved needs more room than the one on disk
await win.evaluate(() => window.__inkleaf.editor.setTool('rect'));
const page = await win.evaluate(() => {
  const r = document.querySelector('.page').getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
});
// enough marks that the new version needs a whole page more than the one on
// disk: that is the case where writing into the file runs out of room part way
for (let i = 0; i < 90; i++) {
  const x = page.x + 60 + (i % 15) * 30;
  const y = page.y + 60 + Math.floor(i / 15) * 34;
  await win.mouse.move(x, y);
  await win.mouse.down();
  await win.mouse.move(x + 70, y + 30, { steps: 4 });
  await win.mouse.up();
}
await win.waitForTimeout(800);
check('the document has unsaved changes to save', await dirty());

// --- the disk fills, and Ctrl+S ------------------------------------------
fill();
console.log(`  the disk is full: ${freeBytes()} bytes free`);
const beforeSave = sha(docPath);
const beforeSize = fs.statSync(docPath).size;
await win.keyboard.press('Control+s');
const told = await modal();
console.log(`  the window says: ${JSON.stringify(told)}`);
check('the save fails and says so', /save/i.test(told.title), told.title);
check('the reason is a disk with no room', /ENOSPC|no space/i.test(told.body), told.body);
check('the document on disk is byte for byte what it was', sha(docPath) === beforeSave);
check('the document on disk is the size it was', fs.statSync(docPath).size === beforeSize);
check('the document on disk is still a valid PDF', qpdfOk(docPath));
check('nothing half-written is left beside it', leftBehind().length === 0, leftBehind().join(','));
check('nothing is left in the system temp folder', strayInTemp().length === 0, strayInTemp().join(','));
check('the document stays open', (await win.evaluate(() => document.querySelectorAll('.tab').length)) === 1);
check('the document stays unsaved', await dirty());
await dismiss();

// --- room again, and Ctrl+S ----------------------------------------------
empty();
console.log(`  space freed: ${freeBytes()} bytes free`);
await win.keyboard.press('Control+s');
await win.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
check('saving again once there is room works', !(await dirty()));
check('the saved document is different from the old one', sha(docPath) !== beforeSave);
check('the saved document is a valid PDF', qpdfOk(docPath));
check('the save that worked left nothing behind', leftBehind().length === 0, leftBehind().join(','));
const afterSize = fs.statSync(docPath).size;
console.log(`  the saved document is ${afterSize} bytes`);
// the case only bites when the new version needs more room than the old one
// frees by being truncated, so the document has to grow a whole block
const pages = (n) => Math.ceil(n / 4096);
check('the new version needs more blocks than the old one', pages(afterSize) > pages(beforeSize), `${pages(beforeSize)} -> ${pages(afterSize)} blocks`);

// --- Save As onto an existing file, on a full disk ------------------------
// A file that is already there must survive a Save As that cannot finish.
fs.copyFileSync(docPath, existing);
const existingHash = sha(existing);
fill();
console.log(`  the disk is full again: ${freeBytes()} bytes free`);
await stubSaveAs(existing);
await win.evaluate(() => window.__inkleaf.run('save-as'));
const toldAs = await modal();
check('a Save As with no room fails and says so', /save/i.test(toldAs.title), toldAs.title);
check('the file already at that name survives', sha(existing) === existingHash);
check('the file already at that name is still a valid PDF', qpdfOk(existing));
check('a failed Save As leaves nothing half-written', leftBehind().length === 0, leftBehind().join(','));
await dismiss();

await stubSaveAs(fresh);
await win.evaluate(() => window.__inkleaf.run('save-as'));
const toldNew = await modal();
check('a Save As to a new name with no room fails and says so', /save/i.test(toldNew.title), toldNew.title);
check('a failed Save As writes no partial file at the new name', !fs.existsSync(fresh));
await dismiss();

// --- and the work can still be saved somewhere with room ------------------
const rescue = path.join(os.tmpdir(), 'inkleaf-rescue');
fs.rmSync(rescue, { recursive: true, force: true });
fs.mkdirSync(rescue, { recursive: true });
const rescued = path.join(rescue, 'audit.pdf');
const diskCopy = sha(docPath);
await stubSaveAs(rescued);
await win.evaluate(() => window.__inkleaf.run('save-as'));
await waitFor('the document to be saved elsewhere', () => fs.existsSync(rescued));
await win.waitForFunction(() => !document.querySelector('.tab.dirty'), null, { timeout: 20000 });
check('the work can be saved to another disk', fs.existsSync(rescued) && qpdfOk(rescued));
check('that copy holds the edits, not the version before them', fs.statSync(rescued).size > beforeSize + 1000, `${fs.statSync(rescued).size} bytes, was ${beforeSize}`);
check('the document that could not be saved is still as it was', sha(docPath) === diskCopy);
check('saving elsewhere left nothing behind on the full disk', leftBehind().length === 0, leftBehind().join(','));
empty();

await closeApp(app);
fs.rmSync(profile, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
