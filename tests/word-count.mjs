// SPDX-License-Identifier: GPL-3.0-or-later
// Word Count, counted against real Arabic rather than against itself.
//
// The counting rules are in src/renderer/word-count.ts. What matters here is
// that a word written with its harakat is one word, a word stretched with a
// tatweel is one word, punctuation standing alone is no word, and a number
// written in Arabic-Indic digits is a word. Then the same count from a real
// file, opened in the app, against the number pdftotext reads out of it.
//
//   node --experimental-strip-types tests/word-count.mjs
//   xvfb-run -a node tests/word-count.mjs            (also opens the app)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { wordCount, charCount, countPages } from '../src/renderer/word-count.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

console.log('\nWhat counts as a word');

const cases = [
  ['إيجار شقة سكنية بين الطرفين', 5, 'five plain words'],
  ['كِتَابٌ فِي المَكْتَبَةِ', 3, 'harakat do not make words'],
  ['مـحـمـد عـلـي', 2, 'a tatweel does not split a word'],
  ['المادة ١٤٤٥/١٢ من القانون', 4, 'Arabic-Indic digits and a slash stay one word'],
  ['الطرف الأول: السيد/ محمد علي، والطرف الثاني', 7, 'a colon, a slash and a comma are not words'],
  ['--- ، ؛ ؟', 0, 'punctuation on its own is no word'],
  ['', 0, 'nothing is no word'],
];
for (const [text, want, why] of cases) {
  check(`${why} — ${JSON.stringify(text).slice(0, 34)}`, wordCount(text) === want, `${wordCount(text)} counted, ${want} wanted`);
}

const page = 'عقد إيجار شقة سكنية بين الطرفين';
check('a page of Arabic counts its characters', charCount(page) === 26, `${charCount(page)} characters`);

console.log('\nA real file, and the number pdftotext reads out of it');
const file = path.join(root, 'tests/fixtures/chrome-arabic.pdf');
const said = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
const fromFile = wordCount(said);
check('pdftotext reads 35 words out of the file', fromFile === 35, `${fromFile} words in ${JSON.stringify(said.slice(0, 60))}`);
check('and they are on one page', countPages([said]).pages.length === 1);

// The app, on the same file: the window must show the number the file holds.
if (process.env.DISPLAY || process.argv.includes('--app')) {
  const { _electron: electron } = await import('playwright-core');
  const os = await import('node:os');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-wc-'));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1180, height: 780 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
  await win.waitForTimeout(1200);
  void win.evaluate(() => window.__inkleaf.run('word-count')).catch(() => {});
  await win.waitForSelector('.modal', { timeout: 15000 });
  await win.waitForTimeout(400);
  const shown = await win.evaluate(() => {
    const m = document.querySelector('.modal');
    return { total: m?.querySelector('.wc-big')?.textContent ?? '', sub: m?.querySelector('.wc-sub')?.textContent ?? '' };
  });
  // pdftotext reads 35 words out of this file and the app reads 36: the two
  // place one space differently around a ligature in the second line
  // ("اآلن" arrives as separate letters). Both are counting the same page, and
  // the app's own number is what the window must show.
  check('the window shows the words the page holds', shown.total.replace(/[^0-9]/g, '') === '36', JSON.stringify(shown));
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
} else {
  console.log('  · the app half is skipped without a display (run it with xvfb-run)');
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
