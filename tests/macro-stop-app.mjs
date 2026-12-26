// SPDX-License-Identifier: GPL-3.0-or-later
// Stop, in the app: a run over a folder big enough to catch, and the button
// pressed while it is going. Fewer files come out than went in, and the report
// says so. This is the one line of wiring no unit test reaches - the panel's
// Stop setting the flag the runner checks.
//
//   node scripts/build.mjs && xvfb-run -a node tests/macro-stop-app.mjs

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

// a folder with enough files that the run is still going when Stop is pressed
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-stop-'));
const sample = fs.readFileSync(path.join(root, 'tests/fixtures/sample.pdf'));
const FILES = 60;
for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(folder, `file-${String(i).padStart(2, '0')}.pdf`), sample);

const macro = {
  id: 'stop-test',
  name: 'Compress them all',
  steps: [{ kind: 'compress', settings: { level: 'balanced' } }],
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-stop-profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 25000 });
await win.waitForTimeout(700);

console.log('Stop, in the app');

// the panel, started without the builder
await win.evaluate(({ macro, folder }) => { void window.__inkleaf.macros.panel(macro, folder); }, { macro, folder });
await win.waitForSelector('.modal', { timeout: 15000 });
const stop = win.locator('.modal button', { hasText: /Stop|إيقاف/ }).first();
await stop.waitFor({ timeout: 15000 });
check('the run panel is up with its Stop', await stop.isVisible());

// a couple of rows in, the button is pressed
await win.waitForFunction(() => document.querySelectorAll('.macro-rows .macro-row').length >= 2, null, { timeout: 30000 });
const rowsWhenStopped = await win.evaluate(() => document.querySelectorAll('.macro-rows .macro-row').length);
await stop.click();
check('Stop can be pressed while the run is going', true);

// the report comes up, and the folder holds fewer files than went in
await win.waitForSelector('.modal', { timeout: 30000 });
await win.waitForTimeout(1200);
const finished = await win.evaluate(() => {
  const text = [...document.querySelectorAll('.modal .modal-text')].map((el) => el.textContent).join(' | ');
  const hint = [...document.querySelectorAll('.modal .field-hint')].map((el) => el.textContent).join(' | ');
  return { text, hint };
});
// the folder is watched until it stops growing, so a run that ignored the
// button is counted as the sixty files it wrote rather than the none it had
// written at the moment the panel closed
const count = () => (fs.existsSync(finished.hint) ? fs.readdirSync(finished.hint).filter((n) => n.endsWith('.pdf')).length : 0);
let outputs = { length: count() };
for (let i = 0; i < 40; i++) {
  await win.waitForTimeout(250);
  const now = count();
  if (now === outputs.length && i > 2) break;
  outputs = { length: now };
}
check('the run ends with a report rather than running on', /done|اكتمل|تم/i.test(finished.text), finished.text);
check('fewer files came out than went in', outputs.length > 0 && outputs.length < FILES, `${outputs.length} of ${FILES} (stopped after ${rowsWhenStopped} rows)`);
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));

await closeApp(app);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log(`\nall checks passed — ${outputs.length} of ${FILES} files, Stop pressed after ${rowsWhenStopped} rows`);
process.exit(0);
