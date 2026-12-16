// SPDX-License-Identifier: GPL-3.0-or-later
// Middle-click auto-scroll, driven by real middle-button presses.
//
//   node scripts/build.mjs && xvfb-run -a node tests/autoscroll.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-scroll-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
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
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1200);
// zoomed in, so there is somewhere to scroll in both directions: no fixture
// bigger than the ones in the repository is needed for that
await win.evaluate(() => window.__inkleaf.viewer.setScale(3));
await win.waitForTimeout(900);

const scroll = () => win.evaluate(() => {
  const c = document.getElementById('viewport');
  return { left: c.scrollLeft, top: c.scrollTop, maxTop: c.scrollHeight - c.clientHeight, maxLeft: c.scrollWidth - c.clientWidth };
});

const mid = { x: 640, y: 430 };
console.log('\nMiddle-click auto-scroll');

// --- a middle press with the pointer held still does nothing
await win.mouse.move(mid.x, mid.y);
await win.mouse.down({ button: 'middle' });
await win.mouse.up({ button: 'middle' });
await win.waitForTimeout(300);
const still = await scroll();
check('a middle press with the pointer still does not scroll', Math.abs(still.top - 0) < 2, JSON.stringify(still));

// --- pointer below the press: the page scrolls down, and keeps going
await win.mouse.move(mid.x, mid.y + 140, { steps: 4 });
await win.waitForTimeout(400);
const down1 = await scroll();
await win.waitForTimeout(400);
const down2 = await scroll();
check('holding the pointer below the press scrolls down', down1.top > 40, JSON.stringify(down1));
check('and it keeps scrolling without any more input', down2.top > down1.top + 40, JSON.stringify({ down1: down1.top, down2: down2.top }));

// --- further out is faster
const rate = async (offset) => {
  await win.mouse.move(mid.x, mid.y + offset, { steps: 2 });
  await win.waitForTimeout(120);
  const a = await scroll();
  await win.waitForTimeout(400);
  const b = await scroll();
  return b.top - a.top;
};
const near = await rate(30);
const far = await rate(200);
check('further from the press scrolls faster', far > near * 2, `30 px out: ${near} px, 200 px out: ${far} px in 400 ms`);

// --- the direction follows the pointer
await win.mouse.move(mid.x, mid.y - 140, { steps: 3 });
await win.waitForTimeout(150);
const upA = await scroll();
await win.waitForTimeout(350);
const upB = await scroll();
check('moving the pointer above the press turns it round', upB.top < upA.top, JSON.stringify({ upA: upA.top, upB: upB.top }));

await win.mouse.move(mid.x + 200, mid.y, { steps: 3 });
await win.waitForTimeout(150);
const rightA = await scroll();
await win.waitForTimeout(350);
const rightB = await scroll();
check('to the side it scrolls sideways, when there is room', rightB.left >= rightA.left, JSON.stringify({ rightA: rightA.left, rightB: rightB.left }));

// --- a click stops it
await win.mouse.move(mid.x, mid.y + 160, { steps: 2 });
await win.waitForTimeout(200);
await win.mouse.down();
await win.mouse.up();
await win.waitForTimeout(200);
const stoppedA = await scroll();
await win.waitForTimeout(500);
const stoppedB = await scroll();
check('a click stops it', Math.abs(stoppedB.top - stoppedA.top) < 2 && Math.abs(stoppedB.left - stoppedA.left) < 2, JSON.stringify({ stoppedA, stoppedB }));

// --- Escape stops it too
await win.mouse.move(mid.x, mid.y);
await win.mouse.down({ button: 'middle' });
await win.mouse.up({ button: 'middle' });
await win.mouse.move(mid.x, mid.y + 160, { steps: 3 });
await win.waitForTimeout(250);
await win.keyboard.press('Escape');
await win.waitForTimeout(200);
const escapedA = await scroll();
await win.waitForTimeout(500);
const escapedB = await scroll();
check('Escape stops it', Math.abs(escapedB.top - escapedA.top) < 2, JSON.stringify({ escapedA: escapedA.top, escapedB: escapedB.top }));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
