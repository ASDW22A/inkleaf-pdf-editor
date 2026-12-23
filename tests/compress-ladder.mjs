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

// photo.pdf and scan-400.pdf have pixels to spare, so the three levels must
// really differ on them. scan.pdf is a 200 dpi page stored losslessly - smaller
// than any JPEG of it, which is why no level may touch it - and paragraph.pdf
// has no pictures at all. Asking those two to shrink would be asking the app to
// make a file bigger, so they are held to the honest answer instead.
const files = ['photo.pdf', 'paragraph.pdf', 'scan.pdf', 'scan-400.pdf'];
const moves = (name) => name === 'photo.pdf' || name === 'scan-400.pdf';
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
  if (moves(name)) {
    // a file with pixels to spare: every level really does make it smaller
    check(`${name}: the gentlest level makes it smaller`, r.light < r.before, JSON.stringify(r));
    check(`${name}: the middle level is smaller again`, r.balanced < r.light, JSON.stringify(r));
    check(`${name}: the strongest is smallest`, r.strong < r.balanced, JSON.stringify(r));
  } else {
    // a file with nothing to take out: equal is the honest answer, and the
    // window has to say so in words instead of printing the number three times
    check(`${name}: no level pretends to make it smaller`, r.light <= r.before && r.balanced <= r.light && r.strong <= r.balanced, JSON.stringify(r));
    check(`${name}: and every level gives the same file`, r.light === r.balanced && r.balanced === r.strong, JSON.stringify(r));
  }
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

// a file with nothing to take out says so in words, once, instead of printing
// the same number three times with no explanation
const scanBytes = Array.from(fs.readFileSync(path.join(root, 'tests/fixtures/scan.pdf')));
await win.evaluate(async (bytes) => {
  await window.__inkleaf.openFile({ name: 'scan.pdf', path: null, data: Uint8Array.from(bytes) });
}, scanBytes);
await win.waitForFunction(() => window.__inkleaf.getDoc()?.name === 'scan.pdf', null, { timeout: 15000 });
void win.evaluate(() => window.__inkleaf.run('compress')).catch(() => {});
await win.waitForSelector('.modal', { timeout: 15000 });
let said = '';
for (let i = 0; i < 120; i++) {
  await win.waitForTimeout(250);
  said = await win.evaluate(() => document.querySelector('.modal .estimate')?.textContent ?? '');
  if (/already as small as it can be/.test(said)) break;
}
const saidTimes = await win.evaluate(() => (document.body.innerText.match(/already as small as it can be/g) ?? []).length);
check('a file with nothing to take out says so in words', /already as small as it can be/.test(said), said);
check('and says it once, not once for each setting', saidTimes === 1, String(saidTimes));
await win.keyboard.press('Escape');
await win.waitForFunction(() => !document.querySelector('.modal'), null, { timeout: 8000 }).catch(() => {});

await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); }).catch(() => {});
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
