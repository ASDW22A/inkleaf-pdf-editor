// SPDX-License-Identifier: GPL-3.0-or-later
// The three compress methods, on the same bytes, in the order they promise:
// each one smaller than the one before, and the window's number equal to what
// the app then produces. Also: the copy never touches the open document.
//
//   node scripts/build.mjs && xvfb-run -a node tests/compress-ladder.mjs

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

const files = ['photo.pdf', 'paragraph.pdf', 'scan.pdf'];
const saveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ladder-out-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/photo.pdf')],
  cwd: root,
  env: {
    ...process.env,
    INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ladder-')),
    // Compress asks where the copy goes, and a native dialog cannot be answered
    // from here: an unpackaged build writes into this folder instead
    INKLEAF_SAVE_COPY_TO: saveDir,
  },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

// the levels as the core compresses them, on the file's own bytes: one input,
// three outputs, so the sizes are comparable by construction
const results = {};
for (const name of files) {
  const bytes = Array.from(fs.readFileSync(path.join(root, 'tests/fixtures', name)));
  results[name] = await win.evaluate(async (bytes) => {
    const core = await window.__inkleaf.core();
    const input = Uint8Array.from(bytes);
    const out = {};
    for (const level of ['light', 'balanced', 'strong']) out[level] = (await core.compress(input, level)).pdf.length;
    out.before = input.length;
    return out;
  }, bytes);
  const r = results[name];
  console.log(`  ${name}: ${r.before} -> light ${r.light}, balanced ${r.balanced}, strong ${r.strong}`);
  // never larger than the step before it; equal is honest on a file with no
  // pictures to touch, and the window says so in words there
  check(`${name}: lossless is no larger than the file`, r.light <= r.before, JSON.stringify(r));
  check(`${name}: balanced is no larger than lossless`, r.balanced <= r.light, JSON.stringify(r));
  check(`${name}: smallest is no larger than balanced`, r.strong <= r.balanced, JSON.stringify(r));
}

// the window's number is the file the app then makes, and the open document is
// not touched by any of it
const opened = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return { dirty: doc.dirty, undos: doc.canUndo, name: doc.name };
});
void win.evaluate(() => window.__inkleaf.run('compress')).catch(() => {});
await win.waitForSelector('.modal', { timeout: 15000 });
const line = await (async () => {
  for (let i = 0; i < 100; i++) {
    await win.waitForTimeout(250);
    const t = await win.evaluate(() => document.querySelector('.modal .estimate')?.textContent ?? '');
    if (/The copy would be|comes out at/.test(t)) return t;
  }
  return '';
})();
await win.click('.modal button:has-text("Compress")');
// the window closes, the save happens, and the copy lands where the save went
await win.waitForFunction(() => !document.querySelector('.modal'), null, { timeout: 30000 });
await win.waitForTimeout(1500);
const outDir = saveDir;
const madeFile = fs.readdirSync(outDir).filter((f) => f.toLowerCase().endsWith('.pdf')).map((f) => path.join(outDir, f))[0];
const made = madeFile ? { length: fs.statSync(madeFile).size, name: path.basename(madeFile) } : { length: 0, name: '' };
check('the copy was written where the save dialog was pointed', made.length > 0, JSON.stringify({ outDir, made }));
// the original, looked up by name: opening the copy in a tab makes the copy the
// document in front, and the question is what happened to the one that was open
const after = await win.evaluate((name) => {
  const doc = window.__inkleaf.allDocs().find((d) => d.name === name);
  return doc ? { dirty: doc.dirty, undos: doc.canUndo, name: doc.name } : null;
}, opened.name);
const promised = Number((line.match(/([\d.]+)\s*(KB|MB)/) ?? [])[1]) * ((line.match(/([\d.]+)\s*(KB|MB)/) ?? [])[2] === 'MB' ? 1024 * 1024 : 1024);
check('the window promised the size the app then made', Math.abs(made.length - promised) / made.length < 0.02, `${promised} promised, ${made.length} made`);
check('the document that was open is still open', !!after && after.name === opened.name, `${opened.name} -> ${after && after.name}`);
check('and it is not dirty from compressing', !!after && after.dirty === false, `dirty ${opened.dirty} -> ${after && after.dirty}`);
check('and no undo step was added to it', !!after && after.undos === opened.undos, `undo ${opened.undos} -> ${after && after.undos}`);
check('no errors', errors.length === 0, errors.join('\n      '));

await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); }).catch(() => {});
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
