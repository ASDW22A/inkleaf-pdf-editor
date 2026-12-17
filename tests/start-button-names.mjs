// SPDX-License-Identifier: GPL-3.0-or-later
// The names of the buttons on the start screen and in the All tools hub. Each
// one shows a label with a second line under it - a shortcut, or what the tool
// does - and the two runs of text sit in the markup with nothing between them.
// Anything that reads the button's name (a hover, a screen reader, the Quick
// Access Toolbar's list of commands) got "New blank PDFCtrl+N" out of that, so
// every one of them has to carry a name of its own now.
//
//   node scripts/build.mjs && xvfb-run -a node tests/start-button-names.mjs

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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-start-names-'));
const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
// no document: the app opens on its start screen, which is what this looks at
await win.waitForFunction(() => !!document.querySelector('.start-action'), null, { timeout: 20000 });
await win.waitForTimeout(900);

/** Every button the Quick Access Toolbar could take its name from. */
const names = () => win.evaluate(() => {
  const rows = [];
  for (const el of document.querySelectorAll('button[data-command], button[data-tool], button[data-menu]')) {
    if (el.closest('#qat') || el.closest('#menus')) continue;
    const label = el.querySelector('strong');
    const under = label?.nextElementSibling;
    rows.push({
      id: el.dataset.command ?? el.dataset.tool ?? el.dataset.menu,
      title: el.getAttribute('title'),
      aria: el.getAttribute('aria-label'),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      glued: label && under ? `${label.textContent}${under.textContent}`.trim() : null,
      label: label?.textContent?.trim() ?? null,
    });
  }
  return rows;
});

const start = await names();
console.log(`  (buttons on the start screen: ${start.length})`);

const twoLines = start.filter((r) => r.glued);
check('the start screen has buttons with a second line under the label', twoLines.length >= 4, JSON.stringify(twoLines.map((r) => r.id)));
check('every one of them carries a name of its own',
  twoLines.every((r) => !!r.title || !!r.aria),
  JSON.stringify(twoLines.filter((r) => !r.title && !r.aria).map((r) => r.id)));
const gluedNames = twoLines.filter((r) => (r.title ?? r.aria ?? '') === r.glued);
check('and that name is not the two lines run together',
  gluedNames.length === 0, JSON.stringify(gluedNames.map((r) => ({ id: r.id, name: r.title ?? r.aria }))));
const noSpace = twoLines.filter((r) => {
  const name = r.title ?? r.aria ?? '';
  const at = name.indexOf(r.label ?? '');
  if (at !== 0) return true;
  return !/^[\s:,(]/.test(name.slice((r.label ?? '').length));
});
check('with the label followed by a separator, not by the next word',
  noSpace.length === 0, JSON.stringify(noSpace.map((r) => ({ id: r.id, name: r.title ?? r.aria }))));

// and the list the Quick Access Toolbar shows, where the bug was first seen
await win.click('.qat-customize');
await win.waitForTimeout(400);
await win.click('#menus .menu-item');
await win.waitForTimeout(700);
const listed = await win.evaluate(() => [...document.querySelectorAll('.qat-customize-label')].map((n) => n.textContent.trim()));
console.log(`  (commands the toolbar lists: ${listed.length})`);
const runTogether = listed.filter((name) => /\p{L}(?:Ctrl|Shift|Alt)\+/u.test(name));
check('no name in that list has a shortcut run into a word', runTogether.length === 0, JSON.stringify(runTogether));
const asIds = listed.filter((name) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(name));
check('and none of them is a command id', asIds.length === 0, JSON.stringify(asIds));
await win.screenshot({ path: '/downloads/qat-list-names.png' });

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log('Screenshot in /downloads: qat-list-names.png');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
