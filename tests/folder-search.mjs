// SPDX-License-Identifier: GPL-3.0-or-later
// The folder search rail, driven in the real app: list a folder, search a word,
// and read the states the panel reports.
//
//   xvfb-run -a node tests/folder-search.mjs [folder]

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = process.argv[2] ?? path.join(root, 'tests', 'fixtures');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  // a document is open, as it is when someone uses the app: the sidebar, and so
  // the rail, is only on screen when there is a file to search beside
  args: ['--no-sandbox', root, path.join(root, 'tests', 'fixtures', 'arabic-fold.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-folder-')) },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 30000 });
await win.waitForFunction(() => window.__inkleaf.getDoc() !== null, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));


/** Waits until the panel has settled: a finished state and no row still waiting. */
const settle = async () => {
  await win.waitForTimeout(150);
  await win.waitForFunction(() => {
    const st = window.__inkleaf.searchState();
    return ['results', 'empty', 'error', 'stopped'].includes(st.state)
      && st.rows.every((r) => r.state !== 'waiting' && r.state !== 'reading');
  }, null, { timeout: 60000 });
};

const count = await win.evaluate((f) => window.__inkleaf.searchFolder(f, 'إيجار'), folder);
check('the folder was listed', count > 0, `${count} files`);

await win.waitForFunction(() => {
  const s = window.__inkleaf.searchState();
  return s.rows.every((r) => r.state !== 'waiting' && r.state !== 'reading');
}, null, { timeout: 60000 });

const s = await win.evaluate(() => window.__inkleaf.searchState());
console.log('   state', s.state, '|', s.progress);
for (const r of s.rows.slice(0, 8)) console.log(`   ${r.name.padEnd(28)} ${r.state.padEnd(8)} ${r.hits}`);
check('the rail ends in results', s.state === 'results' || s.state === 'empty', s.state);
check('a file with the word reports matches', s.rows.some((r) => r.state === 'found'), JSON.stringify(s.rows));
check('a file without it is counted as no matches, not as a failure',
  s.rows.some((r) => r.state === 'none' || r.state === 'notext'), JSON.stringify(s.rows.map((r) => r.state)));
check('progress line is filled in', /\d/.test(s.progress), s.progress);

// a second search of the same folder reads from the session cache and finishes at once
const t0 = Date.now();
await win.evaluate(() => window.__inkleaf.searchFolder(window.__inkleaf.searchState().folder, 'المستأجر'));
await settle();
console.log(`   second search took ${Date.now() - t0} ms`);
check('a second search of the same folder finishes quickly', Date.now() - t0 < 4000, `${Date.now() - t0} ms`);

// a row is a real control: a real click on a hit opens the file and Find
const pair = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-pair-'));
fs.copyFileSync(path.join(root, 'tests', 'fixtures', 'arabic-fold.pdf'), path.join(pair, 'a-open.pdf'));
fs.copyFileSync(path.join(root, 'tests', 'fixtures', 'arabic-fold.pdf'), path.join(pair, 'b-hit.pdf'));
await win.evaluate((f) => window.__inkleaf.searchFolder(f, 'إيجار'), pair);
await settle();
const tabsBefore = await win.evaluate(() => window.__inkleaf.tabCount());
await win.locator('.search-row.found', { hasText: 'b-hit' }).click();
await win.waitForFunction(() => {
  const doc = window.__inkleaf.getDoc();
  return !!doc && /b-hit/.test(doc.name);
}, null, { timeout: 20000 });
await win.waitForFunction(() => /of/.test(document.querySelector('.find-count')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
const opened = await win.evaluate(() => ({
  tabs: window.__inkleaf.tabCount(),
  name: window.__inkleaf.getDoc()?.name,
  words: document.querySelector('.find-input')?.value,
  count: document.querySelector('.find-count')?.textContent,
}));
check('clicking a hit opens that file in a tab', opened.tabs > tabsBefore && /b-hit/.test(opened.name ?? ''), JSON.stringify(opened));
check('and Find is there with the words that found it', opened.words === 'إيجار' && /of/.test(opened.count ?? ''), JSON.stringify(opened));
fs.rmSync(pair, { recursive: true, force: true });

// a stopped run offers a fresh search, and says where it stopped. Sixty copies
// of the fixture take long enough that the stop lands while it is still going.
const many = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-many-'));
for (let i = 0; i < 60; i++) fs.copyFileSync(path.join(root, 'tests', 'fixtures', 'arabic-fold.pdf'), path.join(many, `copy-${i}.pdf`));
await win.evaluate((f) => window.__inkleaf.searchFolder(f, 'إيجار'), many);
await win.waitForTimeout(250);
await win.evaluate(() => document.querySelector('.search-stop')?.click());
await win.waitForTimeout(300);
const stopped = await win.evaluate(() => window.__inkleaf.searchState());
const again = await win.evaluate(() => document.querySelector('.search-resume')?.textContent ?? '');
check('stopping says where it stopped', stopped.state === 'stopped' && /Stopped after/.test(stopped.progress), stopped.progress);
check('a stopped run offers a search again, not a dead control', /again/i.test(again), again);
await win.evaluate(() => document.querySelector('.search-resume')?.click());
await settle();
const after = await win.evaluate(() => window.__inkleaf.searchState());
check('searching again finishes the folder', after.state === 'results' && after.rows.every((r) => r.state !== 'waiting'), after.state);
fs.rmSync(many, { recursive: true, force: true });

// a form is named as a form, not as a failed file
await win.evaluate((f) => window.__inkleaf.searchFolder(f, 'إيجار'), path.join(root, 'tests', 'fixtures'));
await settle();
const withForms = await win.evaluate(() => window.__inkleaf.searchState());
const xfaRows = withForms.rows.filter((r) => /xfa/.test(r.name));
check('XFA forms are counted as no text, not as failures',
  xfaRows.length > 0 && xfaRows.every((r) => r.state === 'notext'), JSON.stringify(xfaRows));

// a folder that is gone says so
const gone = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-gone-'));
fs.copyFileSync(path.join(root, 'tests', 'fixtures', 'arabic-fold.pdf'), path.join(gone, 'a.pdf'));
await win.evaluate((f) => window.__inkleaf.searchFolder(f, 'إيجار'), gone);
await settle();
fs.rmSync(gone, { recursive: true, force: true });
await win.evaluate((f) => window.__inkleaf.searchFolder(f, 'إيجار'), gone);
await win.waitForTimeout(600);
const lost = await win.evaluate(() => window.__inkleaf.searchState());
check('a folder that is not there any more says so', lost.state === 'error', `${lost.state}: ${lost.progress}`);

await app.close();

// the index on disk: a second run, in a fresh app, reads the stored text
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-index-'));
const indexed = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-indexed-'));
for (let i = 0; i < 10; i++) fs.copyFileSync(path.join(root, 'tests', 'fixtures', 'arabic-fold.pdf'), path.join(indexed, `f-${i}.pdf`));
async function searchIn(profileDir, label) {
  const a = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profileDir } });
  const w = await a.firstWindow();
  await w.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 30000 });
  const started = Date.now();
  await w.evaluate((f) => window.__inkleaf.searchFolder(f, 'إيجار'), indexed);
  await w.waitForFunction(() => {
    const st = window.__inkleaf.searchState();
    return ['results', 'empty', 'error'].includes(st.state) && st.rows.every((r) => r.state !== 'waiting' && r.state !== 'reading');
  }, null, { timeout: 60000 });
  const st = await w.evaluate(() => window.__inkleaf.searchState());
  await a.close();
  return { ms: Date.now() - started, state: st.state, progress: st.progress, label };
}
const cold = await searchIn(profile, 'cold');
const warm = await searchIn(profile, 'after a restart');
check('a first search of a folder reads it', cold.state === 'results', cold.progress);
check('a search after a restart uses the stored text and is quick', warm.ms < cold.ms / 3,
  `cold ${cold.ms} ms, warm ${warm.ms} ms`);
const indexDir = path.join(profile, 'Folder Index');
check('the index is one file for the folder', fs.existsSync(indexDir) && fs.readdirSync(indexDir).length === 1,
  fs.existsSync(indexDir) ? fs.readdirSync(indexDir).join(',') : 'no index');
fs.rmSync(indexed, { recursive: true, force: true });

// the rail is reachable before any file is open
const empty = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-empty-')) } });
const ewin = await empty.firstWindow();
await ewin.setViewportSize({ width: 1280, height: 860 });
await ewin.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 30000 });
await ewin.evaluate(() => window.__inkleaf.run('search-folder'));
await ewin.waitForTimeout(300);
const emptyBox = await ewin.locator('.search-panel').boundingBox().catch(() => null);
check('the rail opens with no file open', !!emptyBox && emptyBox.width > 100,
  JSON.stringify({ box: emptyBox, doc: await ewin.evaluate(() => window.__inkleaf.getDoc() === null) }));
await empty.close();

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
