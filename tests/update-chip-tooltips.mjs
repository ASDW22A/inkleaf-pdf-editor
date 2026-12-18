// SPDX-License-Identifier: GPL-3.0-or-later
// The update chip's tooltip, in Arabic, in the states a person can land in: the
// quiet version, a check that did not go through, and an update that failed.
// The picture is the hover itself, taken from the window rather than read out of
// the DOM, so it shows what he sees. The two rail tools that carry a shortcut in
// their name are captured the same way.
//
//   node scripts/build.mjs
//   xvfb-run -a --server-args="-screen 0 1600x1200x24" node tests/update-chip-tooltips.mjs
//
// The screen is bigger than the window so the chip and the tooltip above it are
// both in the picture. Needs scrot for that; without it the checks still run and
// only the window screenshots are skipped.

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-tip-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const hasScrot = (() => {
  try {
    execFileSync('scrot', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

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
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.waitForTimeout(800);

const rtl = await win.evaluate(() => document.documentElement.dir || getComputedStyle(document.body).direction);
check('the interface is right to left', rtl === 'rtl', rtl);

// The app's own text with the names and numbers taken out: what is left must be
// Arabic, so an English sentence in a tooltip shows up here.
const leftovers = (text) => text.replace(/InkLeaf PDF/g, '').replace(/Ctrl\+[A-Z]/g, '').replace(/[\d.,%]+/g, '');

const states = [
  ['idle', { state: 'idle' }],
  ['check-failed', { state: 'check-failed', message: 'net::ERR_INTERNET_DISCONNECTED' }],
  ['error', { state: 'error', message: 'net::ERR_NAME_NOT_RESOLVED' }],
];

for (const [name, state] of states) {
  await win.evaluate((s) => window.__inkleafUpdate(s), state);
  await win.waitForTimeout(400);
  const chip = win.locator('#update-state');
  const shown = await chip.evaluate((el) => ({ text: (el.textContent ?? '').trim(), title: el.getAttribute('title') ?? '' }));
  console.log(`  ${name}: ${JSON.stringify(shown)}`);
  check(`${name}: the chip says it in Arabic`, !/[A-Za-z]{3,}/.test(leftovers(shown.text)), shown.text);
  check(`${name}: the tooltip is in Arabic`, shown.title.length > 0 && !/[A-Za-z]{3,}/.test(leftovers(shown.title)), shown.title);
  if (state.message) {
    check(`${name}: the updater's own error text is not in the tooltip`, !shown.title.includes(state.message), shown.title);
    check(`${name}: the updater's own error text is not in the chip`, !shown.text.includes(state.message), shown.text);
  }
  // the hover, as drawn by the window
  await chip.hover();
  await win.waitForTimeout(1600);
  if (hasScrot) {
    execFileSync('scrot', ['-o', `/downloads/chip-tooltip-${name}.png`]);
    console.log(`  ${name}: /downloads/chip-tooltip-${name}.png`);
  } else {
    console.log(`  ${name}: scrot is not installed, so no picture`);
  }
  await win.mouse.move(10, 400);
  await win.waitForTimeout(300);
}

// A tool that names itself with its shortcut: the ribbon button's tooltip is
// where that name is read, and the hover is where it is seen.
await win.evaluate(() => window.__inkleafUpdate({ state: 'idle' }));
await win.waitForTimeout(300);
const objectTool = win.locator('.rb-btn[data-tool="object"]').first();
if (!(await objectTool.count())) {
  console.log('  (the Edit object tool is not in this layout)');
} else {
  await objectTool.hover();
  await win.waitForTimeout(1600);
  // the ribbon draws its own card now, and the words it shows live in data-tip
  const head = ((await objectTool.getAttribute('data-tip')) ?? '').split('\n')[0];
  check('object: the tooltip names it in Arabic', !/[A-Za-z]{3,}/.test(leftovers(head.replace(/\s*\([A-Z]\)$/, ''))), head);
  check('object: the tooltip keeps its shortcut', /\([A-Z]\)$/.test(head), head);
  console.log(`  object: ${JSON.stringify(head)}`);
  if (hasScrot) execFileSync('scrot', ['-o', '/downloads/tool-tooltip-object.png']);
  await win.mouse.move(10, 400);
  await win.waitForTimeout(300);
}

// The Shading tool is on the tool rail, which this layout keeps out of sight;
// the name it is read by is still there to check.
const shadeName = await win.evaluate(() => document.querySelector('#rail [data-tool="shade"]')?.getAttribute('aria-label') ?? null);
if (shadeName === null) {
  console.log('  (no Shading tool on the rail)');
} else {
  check('shade: the tool is named in Arabic', !/[A-Za-z]{3,}/.test(shadeName), shadeName);
}

// The Quick Access Toolbar is named for a screen reader, so that name is the
// one thing an Arabic app cannot leave in English.
const qat = await win.evaluate(() => document.getElementById('qat')?.getAttribute('aria-label') ?? null);
if (qat === null) {
  console.log('  (no Quick Access Toolbar in this window)');
} else {
  check('the Quick Access Toolbar is named in Arabic', !/[A-Za-z]{3,}/.test(qat), qat);
}

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
