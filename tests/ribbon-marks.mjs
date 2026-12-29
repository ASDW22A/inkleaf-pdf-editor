// SPDX-License-Identifier: GPL-3.0-or-later
// The ribbon's marks say what is on. Picking One page, Two pages or Continuous
// moves the mark to what was picked - and it is still there after the tab is
// left and come back to, because the buttons are made again each time.
//
//   node scripts/build.mjs && xvfb-run -a node tests/ribbon-marks.mjs
//
// INKLEAF_SHOTS_DIR=<folder> keeps the screenshots.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.INKLEAF_SHOTS_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ribbon-marks-'));

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ribbon-marks-profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

// a new profile starts on the ribbon; the classic bar is not what this is about
if (!(await win.evaluate(() => document.getElementById('app').classList.contains('ribbon')))) {
  await win.evaluate(() => window.__inkleaf.run('toggle-ribbon'));
}
await win.waitForSelector('#ribbon .rb-btn', { timeout: 10000 });

const shot = async (name) => {
  fs.mkdirSync(shots, { recursive: true });
  const file = path.join(shots, name);
  await win.screenshot({ path: file });
  console.log(`   shot ${file}`);
  return file;
};

/** The commands the ribbon is marking as on, in the tab that is showing. */
const marked = () => win.evaluate(() => [...document.querySelectorAll('#ribbon .rb-btn[aria-pressed="true"]')]
  .map((b) => b.dataset.command ?? b.dataset.tool ?? '?'));
/** Only the ones in a family: the ribbon marks the current tool and panels too, and this is about the mode. */
const marks = async (family) => (await marked()).filter((c) => c.startsWith(family)).sort();
const mode = () => win.evaluate(() => window.__inkleaf.viewer.mode);

const openViewTab = async () => {
  await win.click('#ribbon [data-tab="view"]');
  await win.waitForSelector('#ribbon [data-command="mode-continuous"]', { timeout: 5000 });
};
/** Picks a reading mode the way a person does: the button in the Page layout group. */
const pick = async (command) => {
  await win.click(`#ribbon [data-command="${command}"]`);
  await win.waitForTimeout(350);
};

console.log('View > Page layout');
await openViewTab();
check('the mark starts on Continuous, which is the view the app opens in',
  JSON.stringify(await marks('mode-')) === JSON.stringify(['mode-continuous']) && await mode() === 'continuous', JSON.stringify(await marked()));
await shot('0-continuous.png');

await pick('mode-single');
check('picking One page moves the mark to One page', JSON.stringify(await marks('mode-')) === JSON.stringify(['mode-single']), JSON.stringify(await marked()));
check('and the pages are really one at a time', await mode() === 'single', await mode());
await shot('1-one-page.png');

await pick('mode-spread');
check('picking Two pages moves the mark to Two pages', JSON.stringify(await marks('mode-')) === JSON.stringify(['mode-spread']), JSON.stringify(await marked()));
check('and the pages really sit side by side', await mode() === 'spread', await mode());
await shot('2-two-pages.png');

await pick('mode-continuous');
check('picking Continuous moves the mark back to it', JSON.stringify(await marks('mode-')) === JSON.stringify(['mode-continuous']), JSON.stringify(await marked()));
await shot('3-continuous-again.png');

// the buttons are made again on every tab, so the mark has to be put back on
// the new ones rather than left behind on the old
await pick('mode-single');
await win.click('#ribbon [data-tab="home"]');
await win.waitForSelector('#ribbon [data-command="save"]', { timeout: 5000 });
await openViewTab();
check('the mark survives leaving the tab and coming back', JSON.stringify(await marks('mode-')) === JSON.stringify(['mode-single']), JSON.stringify(await marked()));
check('and still says the same as the view', await mode() === 'single', await mode());
await shot('4-after-tab-switch.png');

console.log('View > the other switches in the same ribbon');
await win.click('#ribbon [data-command="theme-dark"]');
await win.waitForTimeout(300);
check('picking Dark mode marks Dark mode, and only it',
  JSON.stringify(await marks('theme-')) === JSON.stringify(['theme-dark']), JSON.stringify(await marked()));
await win.click('#ribbon [data-command="theme-light"]');
await win.waitForTimeout(300);
check('picking Light mode moves the mark again',
  JSON.stringify(await marks('theme-')) === JSON.stringify(['theme-light']), JSON.stringify(await marked()));

await win.click('#ribbon [data-command="ruler"]');
await win.waitForTimeout(300);
check('the Ruler marks itself while it is showing', (await marked()).includes('ruler'), JSON.stringify(await marked()));
await win.click('#ribbon [data-command="ruler"]');
await win.waitForTimeout(300);
check('and takes the mark away when it goes', !(await marked()).includes('ruler'), JSON.stringify(await marked()));

await win.click('#ribbon [data-command="toggle-sidebar"]');
await win.waitForTimeout(300);
check('the Pages panel marks itself off when it is closed', !(await marked()).includes('toggle-sidebar'), JSON.stringify(await marked()));
await win.click('#ribbon [data-command="toggle-sidebar"]');
await win.waitForTimeout(300);
check('and on again when it comes back', (await marked()).includes('toggle-sidebar'), JSON.stringify(await marked()));

check('no errors', errors.length === 0, errors.join('\n'));

console.log(`\nscreenshots in ${shots}`);
await app.close();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
