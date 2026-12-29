// SPDX-License-Identifier: GPL-3.0-or-later
// What does Find return for words that are visibly on the page? Opens the real
// app on a PDF, types each word into Find, and prints the count it shows, so a
// change to the text reading can be measured on real files rather than guessed.
//
//   xvfb-run -a node tests/arabic-find.mjs file.pdf "المستأجر" "الضمان" …
//
// Words that are on the page and come back as "No matches" are the misses to
// look at; the app's own count is the evidence, not a re-implementation here.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [file, ...words] = process.argv.slice(2);
if (!file || !words.length) {
  console.log('usage: node tests/arabic-find.mjs file.pdf "word" ["word" …]');
  process.exit(2);
}

const app = await electron.launch({
  args: ['--no-sandbox', root, path.resolve(file)],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-find-')) },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 30000 });
await win.waitForFunction(() => window.__inkleaf.getDoc() !== null, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => window.__inkleaf.run('find'));
await win.waitForSelector('.find-input', { state: 'visible' });

let found = 0;
for (const word of words) {
  // empty first, so a count left from the last word cannot be read as this one's
  await win.fill('.find-input', '');
  await win.waitForFunction(() => (document.querySelector('.find-count')?.textContent ?? '') === '', null, { timeout: 5000 }).catch(() => {});
  await win.fill('.find-input', word);
  await win.waitForFunction(
    () => {
      const t = document.querySelector('.find-count')?.textContent ?? '';
      return t !== '' && !/…/.test(t);
    },
    null,
    { timeout: 15000 },
  ).catch(() => {});
  await win.waitForTimeout(60);
  const count = ((await win.textContent('.find-count')) ?? '').trim();
  if (/of/.test(count)) found++;
  console.log(`  ${word.padEnd(14)} ${count}`);
}
await closeApp(app);
console.log(`\n${path.basename(file)}: ${found} of ${words.length} words found`);
