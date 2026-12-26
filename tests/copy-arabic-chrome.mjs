// SPDX-License-Identifier: GPL-3.0-or-later
// The acceptance for copying a shaped Arabic line: a file printed by Chromium
// itself (tests/fixtures-src/chrome-arabic), whose runs arrive one character at
// a time in visual left-to-right order - the reverse of how the line reads -
// and whose copy has to come out the way the page shows it. Finding a word in
// the same run is the second half: the same text, read two ways.
//
// The fixture is regenerated with `node tests/fixtures-src/chrome-arabic/make.mjs`;
// the run order above is why it is worth having, and it is checked here too, so
// a regenerated file that happens to come out in reading order fails loudly
// rather than quietly proving nothing.
//
//   node scripts/build.mjs && xvfb-run -a node tests/copy-arabic-chrome.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/chrome-arabic.pdf');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-chromear-'));
const app = await electron.launch({ args: ['--no-sandbox', root, fixture], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 25000 });
await win.waitForTimeout(1500);

console.log('a Chromium-made Arabic page');

// the point of the fixture: the runs arrive in visual order, not reading order
const runs = await win.evaluate(async () => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  const proxy = await doc.sources.get(page.src).pdf.getPage(page.index + 1);
  const all = await window.__inkleaf.pageRuns(proxy);
  const first = all.filter((r) => Math.abs(r.y - all[0].y) < 6);
  return first.map((r) => ({ s: r.str, x: Math.round(r.x) }));
});
const xs = runs.map((r) => r.x);
const ascending = xs.every((x, i) => i === 0 || x >= xs[i - 1]);
check('the runs arrive in visual order, not reading order', runs.length > 3 && ascending, JSON.stringify(runs.slice(0, 6)));

// the copy comes out the way the page shows it
const copied = await win.evaluate(() => {
  const layer = document.querySelector('.page-text-layer');
  if (!layer) return '';
  const range = document.createRange();
  range.selectNodeContents(layer);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const ev = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
  layer.dispatchEvent(ev);
  return ev.clipboardData.getData('text/plain');
});
check('a copied line reads the way the page shows it', copied.includes('عقد إيجار شقة سكنية'), JSON.stringify(copied.slice(0, 80)));
check('and the Latin words keep their place', copied.includes('Rent for the flat 2026'), JSON.stringify(copied.slice(-80)));

// and a word from that line is found
await win.evaluate(() => window.__inkleaf.run('find'));
await win.waitForSelector('.find-input', { timeout: 8000 });
await win.fill('.find-input', 'إيجار');
await win.waitForTimeout(1200);
const count = await win.textContent('.find-count');
check('and a word in it is found', /\d/.test(count ?? '') && !/No matches/.test(count ?? ''), count);

check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
