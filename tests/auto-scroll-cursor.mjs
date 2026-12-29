// SPDX-License-Identifier: GPL-3.0-or-later
// What the pointer shows while the middle-button scroll is running: an open
// hand from the click, so it says the page is in your hand before anything
// moves, the fist while the page is actually moving, and the tool's own
// pointer again once a click or Escape stops it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/auto-scroll-cursor.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// the pictures are for whoever is looking at the run; a machine with no
// /downloads (a CI runner) keeps them in a temporary folder instead of dying
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-cursor-shots-'));
  }
})();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-cursor-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? `${ok ? ' — ' : '\n      '}${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/photo.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.waitForTimeout(1200);
// zoomed in, so the page is longer than the window and there is somewhere to go
await win.evaluate(() => window.__inkleaf.viewer.setScale(3));
await win.waitForTimeout(900);

/** The pointer the element under (x, y) actually shows. */
const cursorAt = (x, y) => win.evaluate(([x, y]) => {
  const el = document.elementFromPoint(x, y);
  return el ? getComputedStyle(el).cursor : '(nothing there)';
}, [x, y]);
const scrollTop = () => win.evaluate(() => document.getElementById('viewport').scrollTop);
const autoScrolling = () => win.evaluate(() => document.getElementById('viewport').classList.contains('auto-scrolling'));
const middleClick = async (x, y) => {
  await win.mouse.move(x, y);
  await win.mouse.down({ button: 'middle' });
  await win.mouse.up({ button: 'middle' });
};

const mid = { x: 640, y: 430 };
console.log('\nThe pointer during a middle-button scroll');

// --- the click turns the scroll on, and the page says so before it moves
await middleClick(mid.x, mid.y);
await win.waitForTimeout(200);
check('the middle click turns the scroll on', await autoScrolling());
const waiting = await cursorAt(mid.x, mid.y);
check('the page shows an open hand as soon as the scroll is on', waiting === 'grab', waiting);
if (shots) await win.screenshot({ path: path.join(shots, 'cursor-auto-scroll-holding.png') });

// --- moving the pointer away starts the page moving, and the hand closes
await win.mouse.move(mid.x, mid.y + 140, { steps: 4 });
await win.waitForTimeout(400);
const moved = await scrollTop();
const moving = await cursorAt(mid.x, mid.y + 140);
check('the page moves towards the pointer', moved > 40, `scrollTop ${moved}`);
check('the moving page shows the fist, not the open hand', moving === 'grabbing', moving);
if (shots) await win.screenshot({ path: path.join(shots, 'cursor-auto-scroll-moving.png') });

// --- back at the press it is still on, still not moving, and open again
await win.mouse.move(mid.x, mid.y, { steps: 4 });
await win.waitForTimeout(300);
const heldStill = await cursorAt(mid.x, mid.y);
const before = await scrollTop();
await win.waitForTimeout(300);
check('back at the press the scroll is still on but not moving', Math.abs((await scrollTop()) - before) < 3, `scrollTop ${before}`);
check('and the pointer is an open hand again', heldStill === 'grab', heldStill);

// --- a click stops it and the tool's own pointer comes back
await win.mouse.down();
await win.mouse.up();
await win.waitForTimeout(250);
check('a click turns the scroll off', !(await autoScrolling()));
const afterClick = await cursorAt(mid.x, mid.y);
check('the pointer is the Select tool\'s own again', afterClick === 'default', afterClick);
const stoppedAt = await scrollTop();
await win.waitForTimeout(300);
check('and nothing moves any more', Math.abs((await scrollTop()) - stoppedAt) < 2, `scrollTop ${stoppedAt}`);

// --- Escape stops it the same way
await middleClick(mid.x, mid.y);
await win.waitForTimeout(150);
await win.mouse.move(mid.x, mid.y + 140, { steps: 4 });
await win.waitForTimeout(300);
check('Escape has something to stop', await autoScrolling());
await win.keyboard.press('Escape');
await win.waitForTimeout(250);
check('Escape turns the scroll off', !(await autoScrolling()));
check('and gives the pointer back', (await cursorAt(mid.x, mid.y + 140)) === 'default', await cursorAt(mid.x, mid.y + 140));

// --- the Pan tool's own drag keeps its hand, which is what it had already
await win.evaluate(() => window.__inkleaf.editor.setTool('hand'));
await win.waitForTimeout(200);
await win.mouse.move(mid.x, mid.y);
check('the Pan tool shows an open hand over the page', (await cursorAt(mid.x, mid.y)) === 'grab', await cursorAt(mid.x, mid.y));
await win.mouse.down();
await win.mouse.move(mid.x, mid.y - 80, { steps: 5 });
check('and the fist while it drags the page', (await cursorAt(mid.x, mid.y - 80)) === 'grabbing', await cursorAt(mid.x, mid.y - 80));
await win.mouse.up();
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));

check('no errors in the renderer', errors.length === 0, errors.join(' | '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await app.close();
process.exit(failures ? 1 : 0);
