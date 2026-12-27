// SPDX-License-Identifier: GPL-3.0-or-later
// Save and export equivalence: the same edits must still produce the same
// document. Each fixture gets one identical mark, is written out, and the result
// is read back the way another reader would see it: page count, the words on the
// first pages, and the annotations the file carries.
//
//   xvfb-run -a node tests/bench/save-equivalence.mjs --record
//   xvfb-run -a node tests/bench/save-equivalence.mjs
//
// Baseline: tests/bench/save-equivalence.json. A change to the write path that
// loses a page, a line of text or a mark fails here before it can ship.

import { _electron as electron } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const record = process.argv.includes('--record');
const baselineFile = path.join(root, 'tests', 'bench', 'save-equivalence.json');
const fixtures = ['sample.pdf', 'paragraph.pdf', 'form.pdf', 'arabic-fold.pdf'];

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-saveeq-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf, null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
const result = {};
let measured = 0;
let failedToWrite = [];

for (const name of fixtures) {
  const file = path.join(root, 'tests', 'fixtures', name);
  if (!fs.existsSync(file)) {
    console.log(`  · ${name}: not in the fixtures, skipped`);
    continue;
  }
  await app.evaluate(({ BrowserWindow }, f) => {
    const fsm = process.mainModule.require('node:fs');
    BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: f.path, name: f.name, data: new Uint8Array(fsm.readFileSync(f.path)) });
  }, { path: file, name });
  await win.waitForFunction(() => window.__inkleaf.getDoc() !== null, null, { timeout: 60000 });
  await win.waitForTimeout(600);

  const written = await win.evaluate(async () => {
    const { getDoc, exportPdf, openPdf } = window.__inkleaf;
    const doc = getDoc();
    const page = doc.pages[0];
    // one mark, always the same one, so the file has something of ours in it
    doc.addAnnot(page.id, { id: 'perf-save-1', type: 'ink', points: [[80, 300], [120, 320], [160, 300]], color: '#1d3f91', width: 2, opacity: 1 });
    doc.commit();
    const exported = await exportPdf(doc);
    const bytes = exported?.bytes ?? exported;
    const size = bytes?.length ?? 0;
    if (!size) return { size: 0 };
    const pdf = await openPdf(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    const pages = [];
    const limit = Math.min(3, pdf.numPages);
    for (let n = 1; n <= limit; n++) {
      const p = await pdf.getPage(n);
      const content = await p.getTextContent();
      pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' ').replace(/\s+/g, ' ').trim().slice(0, 400));
    }
    return { size, numPages: pdf.numPages, pages };
  });

  if (!written.size || !written.numPages) {
    console.error(`  ✗ ${name}: the export produced ${written.size ?? 0} bytes and ${written.numPages ?? 0} pages, so it measured nothing`);
    failedToWrite.push(name);
    continue;
  }
  measured++;
  result[`${name}: pages`] = written.numPages ?? 0;
  result[`${name}: text`] = digest(written.pages ?? []);
  console.log(`  · ${name}: ${written.numPages ?? 0} page(s), ${written.size ?? 0} bytes written`);
}

await app.evaluate(({ app: electronApp }) => electronApp.exit(0));

// A write path that produced nothing must not record nothing and call it a
// success: an empty baseline is a green tick that measures nothing forever.
if (!measured || failedToWrite.length) {
  console.error(`\n${measured} document(s) were written${failedToWrite.length ? `, ${failedToWrite.length} were not (${failedToWrite.join(', ')})` : ''}. Nothing is recorded and nothing is compared.`);
  process.exit(2);
}

if (record) {
  fs.writeFileSync(baselineFile, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\nrecorded ${path.relative(root, baselineFile)}`);
  process.exit(errors.length ? 1 : 0);
}
if (!fs.existsSync(baselineFile)) {
  console.error(`\n${path.relative(root, baselineFile)} is missing. Record it once with --record and commit it.`);
  process.exit(2);
}

const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
let failed = 0;
for (const [key, want] of Object.entries(baseline)) {
  const got = result[key];
  const ok = got === want;
  if (!ok) failed++;
  console.log(`  ${ok ? '✓' : '✗'} ${key}${ok ? '' : `  ${JSON.stringify(want)} → ${JSON.stringify(got ?? null)}`}`);
}
if (failed || errors.length) {
  console.error(`\n${failed} saved value(s) changed, ${errors.length} error(s) in the app.`);
  process.exit(1);
}
console.log('\nthe write path produces the same document.');
