// SPDX-License-Identifier: GPL-3.0-or-later
// The marker the middle-button scroll leaves where the click landed: Foxit's
// ring, hub and four arrows, with the arrows that point the way the page is
// travelling lit and the rest faint. It sits over the pages and belongs to
// none of them, so it is never a mark, never saved, never printed, and it goes
// the moment a click or Escape ends the mode.
//
//   node scripts/build.mjs && xvfb-run -a node tests/auto-scroll-marker.mjs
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
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-marker-shots-'));
  }
})();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-marker-'));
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
await win.evaluate(() => window.__inkleaf.viewer.setScale(3));
await win.waitForTimeout(900);

const marker = () => win.evaluate(() => {
  const el = document.querySelector('.auto-scroll-marker');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const opacities = {};
  for (const a of el.querySelectorAll('[data-arrow]')) {
    opacities[a.dataset.arrow] = Number(getComputedStyle(a).opacity);
  }
  return {
    count: document.querySelectorAll('.auto-scroll-marker').length,
    centre: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
    size: { w: Math.round(r.width), h: Math.round(r.height) },
    dir: el.dataset.dir ?? '',
    arrows: el.querySelectorAll('[data-arrow]').length,
    ring: !!el.querySelector('.ring'),
    hub: !!el.querySelector('.hub'),
    opacities,
    insidePage: !!el.closest('.page'),
    inOverlay: !!el.closest('.page-overlay'),
  };
});
const scroll = () => win.evaluate(() => {
  const c = document.getElementById('viewport');
  return { left: c.scrollLeft, top: c.scrollTop, maxTop: c.scrollHeight - c.clientHeight, maxLeft: c.scrollWidth - c.clientWidth };
});
const middleClick = async (x, y) => {
  await win.mouse.move(x, y);
  await win.mouse.down({ button: 'middle' });
  await win.mouse.up({ button: 'middle' });
};
const annots = () => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return d.pages.reduce((n, p) => n + d.annots(p.id).length, 0);
});

const mid = { x: 640, y: 430 };
console.log('\nThe marker during a middle-button scroll');

const marksBefore = await annots();
await middleClick(mid.x, mid.y);
await win.waitForTimeout(250);

// --- it is there, it is where the click was, and it is the shape Foxit uses
const start = await marker();
check('the click leaves a marker', !!start && start.count === 1);
check('the marker sits where the click landed', !!start && Math.abs(start.centre.x - mid.x) <= 2 && Math.abs(start.centre.y - mid.y) <= 2,
  start ? `marker at ${start.centre.x},${start.centre.y}, click at ${mid.x},${mid.y}` : '');
check('it is a ring, a hub and four arrows', !!start && start.ring && start.hub && start.arrows === 4, JSON.stringify(start && { ring: start.ring, hub: start.hub, arrows: start.arrows }));
check('and it is not part of any page', !!start && !start.insidePage && !start.inOverlay);
check('nor a mark on the document', (await annots()) === marksBefore, `${marksBefore} marks before, ${await annots()} after`);
if (shots) await win.screenshot({ path: path.join(shots, 'marker-still.png') });

// --- held still: the mode is on, the page is not travelling, no arrow is lit
const stillDir = start ? start.dir : '?';
const stillLit = start ? Object.values(start.opacities).filter((o) => o > 0.5).length : -1;
check('a marker that has not started moving lights no arrow', stillDir === '' && stillLit === 0, `dir "${stillDir}", ${stillLit} lit`);

// --- below the anchor: the page travels down, and the down arrow says so
await win.mouse.move(mid.x, mid.y + 140, { steps: 4 });
await win.waitForTimeout(420);
const down = await marker();
const downScroll = await scroll();
check('the page travels down', downScroll.top > 40, `scrollTop ${downScroll.top}`);
check('the marker says down', !!down && down.dir === 'down', down ? `dir "${down.dir}"` : 'no marker');
check('the down arrow is lit and the up arrow is not', !!down && down.opacities.down > 0.9 && down.opacities.up < 0.5,
  down ? JSON.stringify(down.opacities) : '');
check('the marker stays where the click was while the page moves', !!down && Math.abs(down.centre.x - mid.x) <= 2 && Math.abs(down.centre.y - mid.y) <= 2,
  down ? `marker at ${down.centre.x},${down.centre.y}` : '');
if (shots) await win.screenshot({ path: path.join(shots, 'marker-travelling.png') });

// --- above the anchor: it turns round, and the marker turns with it
await win.mouse.move(mid.x, mid.y - 140, { steps: 4 });
await win.waitForTimeout(420);
const up = await marker();
check('the marker says up when the page travels up', !!up && up.dir === 'up', up ? `dir "${up.dir}"` : 'no marker');
check('and the up arrow is the lit one', !!up && up.opacities.up > 0.9 && up.opacities.down < 0.5, up ? JSON.stringify(up.opacities) : '');

// --- to the side, where there is room to travel
const room = await scroll();
if (room.maxLeft > 40) {
  await win.mouse.move(mid.x + 140, mid.y, { steps: 4 });
  await win.waitForTimeout(420);
  const right = await marker();
  check('the marker says right when the page travels right', !!right && right.dir === 'right', right ? `dir "${right.dir}"` : 'no marker');
  check('and the right arrow is the lit one', !!right && right.opacities.right > 0.9 && right.opacities.left < 0.5, right ? JSON.stringify(right.opacities) : '');
} else {
  check('there was room to travel sideways for the sideways check', false, `maxLeft ${room.maxLeft}`);
}

// --- a click ends the mode and takes the marker with it
await win.mouse.down();
await win.mouse.up();
await win.waitForTimeout(250);
check('a click takes the marker away', (await marker()) === null);

// --- and Escape does the same
await middleClick(mid.x, mid.y);
await win.waitForTimeout(200);
check('a second click leaves exactly one marker', (await marker())?.count === 1);
await win.mouse.move(mid.x, mid.y + 140, { steps: 3 });
await win.waitForTimeout(250);
await win.keyboard.press('Escape');
await win.waitForTimeout(250);
check('Escape takes the marker away', (await marker()) === null);

// --- a new click elsewhere puts it there, not where the last one was
await middleClick(mid.x + 60, mid.y + 40);
await win.waitForTimeout(200);
const moved = await marker();
check('the next click moves the marker to the new point', !!moved && Math.abs(moved.centre.x - (mid.x + 60)) <= 2 && Math.abs(moved.centre.y - (mid.y + 40)) <= 2,
  moved ? `marker at ${moved.centre.x},${moved.centre.y}` : 'no marker');

// --- it is a screen thing only: printing the page leaves it out
await win.emulateMedia({ media: 'print' });
const printed = await win.evaluate(() => {
  const el = document.querySelector('.auto-scroll-marker');
  return el ? getComputedStyle(el).display : 'no marker';
});
check('the marker is not printed', printed === 'none', printed);
await win.emulateMedia({ media: 'screen' });
const onScreen = await win.evaluate(() => {
  const el = document.querySelector('.auto-scroll-marker');
  return el ? getComputedStyle(el).display : 'no marker';
});
check('and it is back on the screen', onScreen !== 'none' && onScreen !== 'no marker', onScreen);

await win.keyboard.press('Escape');
check('no errors in the renderer', errors.length === 0, errors.join(' | '));
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await app.close();
process.exit(failures ? 1 : 0);
