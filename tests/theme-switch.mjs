// SPDX-License-Identifier: GPL-3.0-or-later
// The palette switch: by default the window follows the computer's own light or
// dark setting; picking one in the app overrides it, takes effect at once, and
// is remembered the next time the app starts. The page itself stays white paper
// in both palettes.
//
//   node scripts/build.mjs && xvfb-run -a node tests/theme-switch.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sample = path.join(root, 'tests/fixtures/sample.pdf');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-theme-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ theme: 'system' }));
const settings = () => JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));

const launch = async () => {
  const app = await electron.launch({
    args: ['--no-sandbox', root, sample],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 800 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(500);
  return { app, win };
};

/** What the window is actually painted with, read back from the page. */
const painted = (win) => win.evaluate(() => {
  const style = getComputedStyle(document.documentElement);
  const page = document.querySelector('.page');
  return {
    picked: document.documentElement.dataset.theme ?? null,
    desk: style.getPropertyValue('--desk').trim(),
    paper: style.getPropertyValue('--paper').trim(),
    accent: style.getPropertyValue('--accent').trim(),
    body: getComputedStyle(document.body).backgroundColor,
    pageBackground: page ? getComputedStyle(page).backgroundColor : null,
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
  };
});

{
  console.log('\nthe computer decides, until a theme is picked');
  const { app, win } = await launch();
  await win.emulateMedia({ colorScheme: 'dark' });
  await win.waitForTimeout(400);
  const dark = await painted(win);
  check('system dark paints the dark palette', dark.dark && dark.desk === '#17191c', JSON.stringify(dark));
  check('nothing is pinned on the document', dark.picked === null, String(dark.picked));

  await win.emulateMedia({ colorScheme: 'light' });
  await win.waitForTimeout(400);
  const light = await painted(win);
  check('system light paints the light palette', !light.dark && light.desk === '#e8eaed', JSON.stringify(light));
  check('the sheet is white paper either way', light.paper === '#ffffff' && dark.paper === '#ffffff', `${light.paper}/${dark.paper}`);

  console.log('\npicking one in the app');
  await win.evaluate(() => window.__inkleaf.run('theme-dark'));
  await win.waitForTimeout(400);
  const pickedDark = await painted(win);
  check('dark is on at once, against a light system', pickedDark.picked === 'dark' && pickedDark.desk === '#17191c', JSON.stringify(pickedDark));
  check('and it is written down', settings().theme === 'dark', JSON.stringify(settings()));
  check('the accent came with it', pickedDark.accent === '#ff7ba8', pickedDark.accent);

  await win.evaluate(() => window.__inkleaf.run('theme-light'));
  await win.waitForTimeout(400);
  const pickedLight = await painted(win);
  check('light is on at once, against a dark system', pickedLight.picked === 'light' && pickedLight.desk === '#e8eaed', JSON.stringify(pickedLight));
  check('and it is written down', settings().theme === 'light', JSON.stringify(settings()));
  check('the page is white paper, not grey', pickedLight.pageBackground === 'rgb(255, 255, 255)', String(pickedLight.pageBackground));

  await win.evaluate(() => window.__inkleaf.run('theme-system'));
  await win.waitForTimeout(300);
  check('back to the system leaves nothing pinned', (await painted(win)).picked === null);
  await app.close();
}

{
  console.log('\nthe choice is remembered');
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ theme: 'dark' }));
  const { app, win } = await launch();
  const again = await painted(win);
  check('a new launch opens in the palette it was left in', again.picked === 'dark' && again.desk === '#17191c', JSON.stringify(again));
  check('and the sheet is still white paper', again.pageBackground === 'rgb(255, 255, 255)', String(again.pageBackground));
  await app.close();
}

console.log(failures ? `\n${failures} failed` : '\nall good');
process.exit(failures ? 1 : 0);
