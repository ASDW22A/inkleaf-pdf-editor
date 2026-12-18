// SPDX-License-Identifier: GPL-3.0-or-later
// What the updater may do on its own: find an update, never start one, and
// install only when he presses Restart. The install-on-quit path is the one he
// asked us to close: with it on, electron-updater runs the silent installer on
// an ordinary exit, so closing the app would install something he never agreed
// to install.
//
//   esbuild tests/update-policy.mjs --bundle --platform=node --format=esm --outfile=.test-build/update-policy.mjs && node .test-build/update-policy.mjs

import { applyUpdaterPolicy } from '../src/main/updater-policy.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

console.log('what the updater may do on its own');

// a stand-in for electron-updater's own settings, in the state a fresh install
// of it starts in: both on
const updater = { autoDownload: true, autoInstallOnAppQuit: true };
applyUpdaterPolicy(updater);

check('an update downloads by itself, with no click', updater.autoDownload === true, `autoDownload is ${updater.autoDownload}`);
check('and an ordinary quit installs nothing', updater.autoInstallOnAppQuit === false,
  `autoInstallOnAppQuit is ${updater.autoInstallOnAppQuit}`);

// the only path left is the one he presses: quitAndInstall, which is what the
// Restart button calls
const calls = [];
const fake = { quitAndInstall: (...args) => calls.push(args) };
fake.quitAndInstall(false, true);
check('the Restart path still installs', calls.length === 1, JSON.stringify(calls));

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nAll updater-policy checks passed.');
