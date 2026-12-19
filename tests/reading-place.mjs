// SPDX-License-Identifier: GPL-3.0-or-later
// Where the reader is, read directly rather than through the smoke section that
// found it: a jump names a page, the page under the view follows it, and the
// place never comes back as -1. That number is what a restored document showed
// when a jump was held and never let go.
//
//   node scripts/build.mjs
//   xvfb-run -a node tests/reading-place.mjs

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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-place-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.waitForFunction(() => !!window.__inkleaf?.viewer && document.querySelectorAll('.page canvas').length > 1, null, { timeout: 20000 });
await win.waitForTimeout(900);

const pageNow = () => win.evaluate(() => {
  const { getDoc, viewer } = window.__inkleaf;
  return getDoc() && viewer.currentPageId ? getDoc().pageIndex(viewer.currentPageId) : -1;
});
const onPage = (n) => win.waitForFunction((want) => {
  const { getDoc, viewer } = window.__inkleaf;
  return !!(getDoc() && viewer.currentPageId && getDoc().pageIndex(viewer.currentPageId) === want);
}, n, { timeout: 6000 }).then(() => true, () => false);
const goTo = (n) => win.evaluate((i) => window.__inkleaf.viewer.scrollToPage(window.__inkleaf.getDoc().pages[i].id, false), n);
const closeTab = () => win.evaluate(() => window.__inkleaf.run('close-tab'));

check('the document opens with a page named, not -1', (await pageNow()) === 0, String(await pageNow()));

const count = await win.evaluate(() => window.__inkleaf.getDoc().pages.length);
for (const n of [1, Math.min(2, count - 1), 0].filter((v, i, a) => a.indexOf(v) === i)) {
  await goTo(n);
  check(`a jump to page ${n + 1} names it`, await onPage(n), String(await pageNow()));
  await win.waitForTimeout(800);
  check(`and still names it a second later`, (await pageNow()) === n, String(await pageNow()));
}

// the sequence that produced the -1: read to the start, close the tab, open the
// same file again - the page has to be named again, not held by the last jump
await goTo(0);
await win.waitForTimeout(100);
await closeTab();
await win.waitForFunction(() => window.__inkleaf.allDocs().length === 0, null, { timeout: 8000 });
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), path.join(root, 'tests/fixtures/sample.pdf'));
await win.waitForTimeout(900);
check('reopening after a jump names the first page again', await onPage(0), String(await pageNow()));
check('and never -1', (await pageNow()) !== -1, String(await pageNow()));
check('no page errors', errors.length === 0, errors.join(' | '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
process.exit(failures ? 1 : 0);
