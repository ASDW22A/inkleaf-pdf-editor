// SPDX-License-Identifier: GPL-3.0-or-later
// Split document: the names it gives its files, so a file manager sorted by
// name reads 001, 002 … 010 … 240 instead of 1, 10, 100, 2.
//
//   node tests/split-names.mjs [file.pdf] [folder]
//   (on Linux without a display: xvfb-run -a node tests/split-names.mjs)

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] ?? process.env.INKLEAF_LONG_PDF;
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-split-'));
const folder = process.argv[3] ?? path.join(out, 'files');
fs.mkdirSync(folder, { recursive: true });

let failures = 0;
function check(label, ok, extra = '') {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
}

if (!file || !fs.existsSync(file)) {
  console.log('split-names: give it a long PDF (argument or INKLEAF_LONG_PDF).');
  process.exit(0);
}

const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(out, 'profile-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.autosave);
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => {
  const doc = window.__inkleaf.getDoc();
  return !!doc && !!window.__inkleaf.viewer.views.get(doc.pages[0].id)?.renderedKey;
}, null, { timeout: 25000 });

const total = await win.evaluate(() => window.__inkleaf.getDoc().pages.length);

// the folder picker is a native dialog, so it is answered in the main process
// and the app really writes the files: the names on disk are what is checked
await app.evaluate(({ dialog }, target) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
}, folder);

const CHUNK = Number(process.env.INKLEAF_SPLIT_CHUNK || 0);

async function split(into) {
  fs.mkdirSync(into, { recursive: true });
  for (const f of fs.readdirSync(into)) fs.unlinkSync(path.join(into, f));
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, into);
  // the command returns when the dialog closes, so it is not awaited here
  await win.evaluate(() => { void window.__inkleaf.run('split'); });
  await win.waitForSelector('.modal');
  if (CHUNK) {
    await win.selectOption('.modal select', 'chunks');
    await win.fill('.modal input[type=number]', String(CHUNK));
  } else {
    await win.selectOption('.modal select', 'each');
  }
  await win.click('.modal button:last-child');
  // the files are written one by one; wait until they stop arriving
  let last = -1, still = 0;
  for (let i = 0; i < 300 && still < 6; i++) {
    await win.waitForTimeout(200);
    const n = fs.readdirSync(into).length;
    still = n === last && n > 0 ? still + 1 : 0;
    last = n;
  }
  return fs.readdirSync(into).sort((a, b) => a.localeCompare(b, 'en'));
}

console.log(`\nSplit document, ${CHUNK ? `every ${CHUNK} pages into a file` : 'every page into its own file'} (${total} pages)`);
const listed = await split(folder);
check(CHUNK ? 'one file per chunk' : 'one file per page', listed.length === Math.ceil(total / (CHUNK || 1)), `${listed.length} files for ${total} pages`);
const width = String(total).length;
check(`every name pads the page number to ${width} digits`,
  listed.every((n) => new RegExp(` - \\d{${width}}\\.pdf$`).test(n)),
  listed.slice(0, 3).join(' | '));

console.log(`\n${folder}, sorted by name:`);
console.log(listed.slice(0, 12).join('\n'));
console.log(`…\n${listed.slice(-3).join('\n')}`);

const pageOf = (name, page = 1) => execFileSync('pdftotext', ['-f', String(page), '-l', String(page), path.join(folder, name), '-']).toString();
const nameOf = (i) => listed[i];
const saysPage = (name) => {
  const said = /Page (\d+) of/.exec(pageOf(name));
  return said ? Number(said[1]) : null;
};
if (!CHUNK) {
  check('the names are in page order', listed.every((n, i) => saysPage(n) === i + 1), `first mismatch at ${listed.findIndex((n, i) => saysPage(n) !== i + 1) + 1}`);
  check(`the first file holds page 1 (${nameOf(0)})`, saysPage(nameOf(0)) === 1, `page ${saysPage(nameOf(0))}`);
  check(`the tenth file holds page 10 (${nameOf(9)})`, saysPage(nameOf(9)) === 10, `page ${saysPage(nameOf(9))}`);
  check(`the last file holds page ${total} (${nameOf(total - 1)})`, saysPage(nameOf(total - 1)) === total, `page ${saysPage(nameOf(total - 1))}`);
} else {
  const first = saysPage(nameOf(0));
  const tenth = /Page (\d+) of/.exec(pageOf(nameOf(9), 1))?.[1];
  const lastPage = execFileSync('pdfinfo', [path.join(folder, nameOf(listed.length - 1))]).toString();
  check('the first file starts at page 1', first === 1, `page ${first}`);
  check('the tenth file starts at page ' + (CHUNK * 9 + 1), Number(tenth) === CHUNK * 9 + 1, `page ${tenth}`);
  check('the last file ends at page ' + total, new RegExp(`Pages:\\s+${CHUNK}`).test(lastPage), lastPage.split('\n')[0]);
}

// a single file is not padded
const oneFolder = path.join(out, 'one');
fs.mkdirSync(oneFolder, { recursive: true });
await app.evaluate(({ dialog }, target) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
}, oneFolder);
await win.evaluate(() => { void window.__inkleaf.run('split'); });
await win.waitForSelector('.modal');
await win.selectOption('.modal select', 'ranges');
await win.fill('.modal input[placeholder]', `1-${total}`);
await win.click('.modal button:last-child');
let one = [];
for (let i = 0; i < 100 && !one.length; i++) {
  await win.waitForTimeout(200);
  one = fs.readdirSync(oneFolder);
}
console.log(`\n${oneFolder}: ${JSON.stringify(one)}`);
check('a split that makes one file is not padded', one.length === 1 && !/ - \d{2,}/.test(one[0]), JSON.stringify(one));

check('no errors in the console', errors.length === 0, errors.join(' | '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
await win.waitForTimeout(300);
await closeApp(app);
process.exit(failures ? 1 : 0);
