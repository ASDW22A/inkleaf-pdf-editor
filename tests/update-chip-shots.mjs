// SPDX-License-Identifier: GPL-3.0-or-later
// The update chip, rendered by the app itself, in Arabic, in each state it can
// be in, with a long version string. The states are handed to the same
// renderer code path main drives (window.__inkleafUpdate); what is stubbed is
// main's updater, not the chip.
//
//   node scripts/build.mjs && xvfb-run -a node tests/update-chip-shots.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-chip-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// the app reads its language at start-up and restarts when it changes, so the
// setting goes in before the window opens
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
app.on('window', (w) => w.on('pageerror', (e) => errors.push(e.message)));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });

const page = win;
await page.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await page.waitForTimeout(1200);
const rtl = await page.evaluate(() => document.documentElement.dir || getComputedStyle(document.body).direction);
check('the interface is right to left', rtl === 'rtl', rtl);

const version = '3.4.35-beta.12';
const states = [
  ['offered-whole', { state: 'offered', version, size: 166567029 }],
  ['offered-patched', { state: 'offered', version, size: 708729, sizeKind: 'differential', fullSize: 166567029 }],
  ['downloading-patched', { state: 'downloading', version, percent: 42, total: 708729 }],
  ['downloading-fell-back', { state: 'downloading', version, percent: 42, total: 166567029, full: true }],
];

for (const [name, state] of states) {
  await page.evaluate((s) => window.__inkleafUpdate(s), state);
  await win.waitForTimeout(400);
  const chip = page.locator('#update-state');
  await chip.screenshot({ path: `/downloads/chip-${name}.png` });
  const shown = await chip.evaluate((el) => ({
    text: (el.textContent ?? '').trim(),
    title: el.getAttribute('title') ?? '',
    width: Math.round(el.getBoundingClientRect().width),
    height: Math.round(el.getBoundingClientRect().height),
    wrapped: el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().height > 40,
  }));
  console.log(`  ${name}: ${JSON.stringify(shown)}`);
  const withoutNames = shown.text.replace(/InkLeaf PDF/g, '').replace(/\d+(\.\d+)*(-[A-Za-z0-9.]+)?/g, '');
  check(`${name}: no English left in the chip`, !/[A-Za-z]{3,}/.test(withoutNames), shown.text);
  check(`${name}: the chip is one line, not wrapped`, shown.height <= 40, String(shown.height));
}

// the whole window, for the patched offer in place
await page.evaluate((s) => window.__inkleafUpdate(s), states[1][1]);
await win.waitForTimeout(400);
await page.screenshot({ path: '/downloads/chip-in-place.png' });
check('no errors in the renderer', errors.length === 0, errors.join('\n      '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
