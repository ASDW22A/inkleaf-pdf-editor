// SPDX-License-Identifier: GPL-3.0-or-later
// The scanner has two ways in, and each says what it is for. Pages > From
// scanner inserts pages into the document you have open; File > Scan to PDF
// makes a new document. If the wording is flattened into one set of labels, the
// person who wanted the other one cannot tell which door they are in.
//
//   node scripts/build.mjs
//   xvfb-run -a node tests/scan-dialog-routes.mjs
//
// The same in Arabic, because the labels are the whole point of the check.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const open = async (language) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-scanroute-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.waitForFunction(() => !!window.__inkleaf?.run && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.waitForTimeout(500);
  return { app, win };
};

/** What the dialog says: its heading and the words on its buttons. */
const words = (win) => win.evaluate(() => {
  const dialog = document.querySelector('.modal');
  if (!dialog) return null;
  return {
    heading: (dialog.querySelector('.modal-title, h2')?.textContent ?? '').trim(),
    buttons: [...dialog.querySelectorAll('.modal-actions button')].map((b) => (b.textContent ?? '').trim()).filter(Boolean),
  };
});

const route = async (win, command) => {
  await win.evaluate((c) => { void window.__inkleaf.run(c); }, command).catch(() => {});
  await win.waitForTimeout(900);
  const said = await words(win);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(250);
  return said;
};

for (const [language, expected] of [
  ['en', { insert: { heading: 'Insert scanned pages', button: 'Insert pages' }, make: { heading: 'Scan to PDF', button: 'Make PDF' } }],
  ['ar', { insert: { heading: 'إدراج صفحات ممسوحة', button: 'إدراج الصفحات' }, make: { heading: 'المسح الضوئي إلى PDF', button: 'إنشاء PDF' } }],
]) {
  const { app, win } = await open(language);
  const insert = await route(win, 'insert-scan');
  const make = await route(win, 'scan-to-pdf');
  check(`${language}: Pages > From scanner opens “${expected.insert.heading}”`, insert?.heading === expected.insert.heading, JSON.stringify(insert));
  check(`${language}: and its button says “${expected.insert.button}”`, !!insert?.buttons.includes(expected.insert.button), JSON.stringify(insert?.buttons));
  check(`${language}: File > Scan to PDF opens “${expected.make.heading}”`, make?.heading === expected.make.heading, JSON.stringify(make));
  check(`${language}: and its button says “${expected.make.button}”`, !!make?.buttons.includes(expected.make.button), JSON.stringify(make?.buttons));
  check(`${language}: the two routes do not say the same thing`, insert?.heading !== make?.heading && JSON.stringify(insert?.buttons) !== JSON.stringify(make?.buttons));
  await closeApp(app);
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
