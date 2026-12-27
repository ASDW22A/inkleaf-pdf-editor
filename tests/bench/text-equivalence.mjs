// SPDX-License-Identifier: GPL-3.0-or-later
// Text equivalence: a page's text runs, and what Find says, must read the same
// before and after the text path is cached or moved off the main thread. This
// is the instrument that lets that change be trusted, Arabic included: shaped
// text, its geometry and the order of the runs are all in the digest.
//
//   xvfb-run -a node tests/bench/text-equivalence.mjs --record   # writes the baseline
//   xvfb-run -a node tests/bench/text-equivalence.mjs            # checks against it
//
// The baseline lives in tests/bench/text-equivalence.json and is committed, so a
// change that alters a single run's text, position or font fails here.

import { _electron as electron } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const record = process.argv.includes('--record');
const baselineFile = path.join(root, 'tests', 'bench', 'text-equivalence.json');
const fixtures = ['paragraph.pdf', 'mixed.pdf', 'arabic-fold.pdf', 'font-cjk-embedded.pdf'];
const PAGES = 3;

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-texteq-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf, null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

const open = async (file) => {
  await app.evaluate(({ BrowserWindow }, f) => {
    const fsm = process.mainModule.require('node:fs');
    BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: f.path, name: f.name, data: new Uint8Array(fsm.readFileSync(f.path)) });
  }, { path: file, name: path.basename(file) });
  await win.waitForFunction((name) => window.__inkleaf.getDoc() !== null && window.__inkleaf.getDoc().name === name, path.basename(file), { timeout: 60000 }).catch(async () => {
    // the name the document carries is the file's own; if it differs, a document is still enough
    await win.waitForFunction(() => window.__inkleaf.getDoc() !== null, null, { timeout: 30000 });
  });
  await win.waitForFunction(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const first = getDoc() && viewer.views.get(getDoc().pages[0].id);
    return !!first?.renderedKey;
  }, null, { timeout: 30000 });
};

const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
const result = {};
let measured = 0;
let blank = [];

for (const name of fixtures) {
  const file = path.join(root, 'tests', 'fixtures', name);
  if (!fs.existsSync(file)) {
    console.log(`  · ${name}: not in the fixtures, skipped`);
    continue;
  }
  await open(file);
  const pages = await win.evaluate(() => window.__inkleaf.getDoc().pages.length);

  // the runs of the first pages, as selection, Find and Edit text read them
  const runs = [];
  for (let i = 0; i < Math.min(PAGES, pages); i++) {
    const page = await win.evaluate(async (index) => {
      const { getDoc, pageRuns, viewer } = window.__inkleaf;
      const doc = getDoc();
      const id = doc.pages[index].id;
      viewer.scrollToPage(id);
      await new Promise((done) => setTimeout(done, 120));
      const view = viewer.views.get(id);
      const proxy = view?.pdfPage ?? doc.pages[index].pdfPage;
      if (!proxy) return null;
      const found = await pageRuns(proxy);
      return found.map((r) => [r.str, Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.size * 10) / 10, r.font, r.bold ? 1 : 0, r.italic ? 1 : 0]);
    }, i);
    runs.push(page);
  }
  const runsSeen = runs.flat().filter(Boolean).length;
  if (!runsSeen) {
    console.error(`  ✗ ${name}: the page had no text runs at all, so it measured nothing`);
    blank.push(name);
    continue;
  }
  measured++;
  result[`${name}: runs`] = digest(runs);

  // three real words off the page, so Find is asked for something the file has
  const words = [...new Set((runs[0] ?? []).flatMap((r) => String(r[0]).split(/\s+/)).filter((w) => w.length >= 4))].slice(0, 3);
  await win.evaluate(() => window.__inkleaf.run('find'));
  await win.waitForSelector('.find-input', { state: 'visible' });
  const counts = [];
  for (const word of words) {
    await win.fill('.find-input', '');
    await win.waitForTimeout(80);
    await win.fill('.find-input', word);
    await win.waitForFunction(() => {
      const t = document.querySelector('.find-count')?.textContent ?? '';
      return t !== '' && !/…/.test(t);
    }, null, { timeout: 15000 }).catch(() => {});
    await win.waitForTimeout(80);
    counts.push([word, ((await win.textContent('.find-count')) ?? '').trim()]);
  }
  result[`${name}: find`] = digest(counts);
  console.log(`  · ${name}: ${runs.flat().filter(Boolean).length} runs over ${Math.min(PAGES, pages)} page(s), find ${counts.map(([w, c]) => `"${w}" ${c || '—'}`).join(', ')}`);

}

await app.evaluate(({ app: electronApp }) => electronApp.exit(0));

// A run that measured nothing must not record nothing and call it a success.
if (!measured || blank.length) {
  console.error(`\n${measured} fixture(s) produced text${blank.length ? `, ${blank.length} produced none (${blank.join(', ')})` : ''}. Nothing is recorded and nothing is compared.`);
  process.exit(2);
}

if (errors.length) {
  console.error(`\nthe app reported ${errors.length} error(s):`);
  for (const e of errors.slice(0, 5)) console.error(`  - ${e}`);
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
  console.log(`  ${ok ? '✓' : '✗'} ${key}${ok ? '' : `  ${want} → ${got ?? 'missing'}`}`);
}
if (failed || errors.length) {
  console.error(`\n${failed} text digests changed, ${errors.length} error(s) in the app.`);
  process.exit(1);
}
console.log('\nthe text path reads the same.');
