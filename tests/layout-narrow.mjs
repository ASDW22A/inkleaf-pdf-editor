// SPDX-License-Identifier: GPL-3.0-or-later
// The window's chrome at a narrow window, in the Arabic interface where the
// mirroring makes the far edge the left one. Three things must hold at every
// width the window can be: no command-bar button sits outside the bar, the rail
// shows its tools and the button that names them without cutting either, and the
// ribbon's edge says so when there are groups behind it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/layout-narrow.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-narrow-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) return window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1200);
check('the interface is right to left', (await win.evaluate(() => getComputedStyle(document.body).direction)) === 'rtl');

const bar = () => win.evaluate(() => {
  const el = document.getElementById('commandbar');
  const r = el.getBoundingClientRect();
  const outside = [];
  for (const b of el.querySelectorAll('button, .pager, .zoom')) {
    if (getComputedStyle(b).display === 'none') continue;
    const x = b.getBoundingClientRect();
    if (x.left < r.left - 0.5 || x.right > r.right + 0.5) outside.push(b.id || b.dataset.command || b.dataset.menu || b.className);
  }
  const more = document.getElementById('cmd-more');
  const folded = [...el.querySelectorAll('.is-folded')].map((b) => b.id || b.dataset.command || b.dataset.menu);
  return { outside, over: el.scrollWidth - el.clientWidth, folded, more: !!more && !more.hidden, moreLabel: more?.getAttribute('aria-label') ?? '' };
});

// --- 1. the command bar at every width -----------------------------------------
console.log('\nThe command bar');
for (const width of [1280, 1000, 900, 820, 780, 760]) {
  await win.setViewportSize({ width, height: 900 });
  await win.waitForTimeout(700);
  const got = await bar();
  check(`nothing sits outside the bar at ${width}`, got.outside.length === 0 && got.over <= 0, JSON.stringify(got));
}
const at820 = await bar();
check('at 820 the bar folds what does not fit', at820.more && at820.folded.length > 0, JSON.stringify(at820));
check('and the » speaks the interface’s language', at820.moreLabel === 'المزيد', at820.moreLabel);

// --- 2. what the » holds, and that it works ------------------------------------
console.log('\nThe » and what is behind it');
await win.click('#cmd-more');
await win.waitForTimeout(500);
const menu = await win.evaluate(() => {
  const m = [...document.querySelectorAll('#menus .menu')].pop();
  if (!m) return null;
  return {
    labels: [...m.querySelectorAll('.menu-item .menu-label')].map((x) => x.textContent),
    subs: [...m.querySelectorAll('.menu-item.has-sub .menu-label')].map((x) => x.textContent),
    dir: getComputedStyle(m).direction,
  };
});
check('the » opens a menu', !!menu);
check('with one entry for every button it took', !!menu && menu.labels.length === at820.folded.length, menu && `${menu.labels.length} entries for ${at820.folded.length} folded`);
check('in the interface’s direction', !!menu && menu.dir === 'rtl', menu && menu.dir);
// every menu button the bar has still opens its own menu, counted from the bar
// itself so the check follows the bar instead of a number written here
// a folded button is hidden on purpose (`.is-folded`), so it is counted by its class, not its display
const menuButtons = await win.evaluate(() => document.querySelectorAll('#commandbar [data-menu].is-folded').length);
check('and every menu button keeps its own menu', !!menu && menuButtons > 0 && menu.subs.length === menuButtons, menu && `${menu.subs.length} submenus for ${menuButtons} menu buttons: ${JSON.stringify(menu.subs)}`);
// a command that folded away still runs from it
const findAt = await win.evaluate(() => {
  const m = [...document.querySelectorAll('#menus .menu')].pop();
  const b = [...m.querySelectorAll('.menu-item')].find((x) => /Ctrl\+F/.test(x.textContent ?? ''));
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
if (findAt) {
  await win.mouse.click(findAt.x, findAt.y);
  await win.waitForTimeout(600);
}
check('a folded Find opens the find bar', await win.evaluate(() => !!document.querySelector('.find-bar, #findbar, .find')));
await win.keyboard.press('Escape');
await win.waitForTimeout(300);

// --- 3. the rail: every tool, and the button that names them -------------------
console.log('\nThe rail');
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForTimeout(700);
const rail900 = await win.evaluate(() => {
  const s = document.querySelector('.rail-scroll');
  const rail = document.getElementById('rail').getBoundingClientRect();
  const box = s.getBoundingClientRect();
  const tools = [...s.querySelectorAll('.rail-tool')].map((b) => b.getBoundingClientRect());
  const names = document.querySelector('.rail-expand');
  const nb = names.getBoundingClientRect();
  const label = names.querySelector('span');
  return {
    cut: tools.filter((b) => b.top < box.top - 0.5 || b.bottom > box.bottom + 0.5).length,
    overflow: s.scrollHeight - s.clientHeight,
    namesInside: nb.top >= rail.top - 0.5 && nb.bottom <= rail.bottom + 0.5,
    labelOver: label.scrollWidth - label.clientWidth,
    count: tools.length,
  };
});
check('at 900 tall every tool is on screen', rail900.cut === 0 && rail900.overflow <= 0, JSON.stringify(rail900));
check('the button that names the tools is not cut either', rail900.namesInside, JSON.stringify(rail900));
check('and its label fits its slot', rail900.labelOver <= 0, `label ${rail900.labelOver}px too wide`);

await win.setViewportSize({ width: 1280, height: 700 });
await win.waitForTimeout(700);
const rail700 = await win.evaluate(() => {
  const s = document.querySelector('.rail-scroll');
  const before = { cls: s.className, over: s.scrollHeight - s.clientHeight };
  s.scrollTop = s.scrollHeight;
  const last = document.querySelector('#rail [data-tool="image"]').getBoundingClientRect();
  const box = s.getBoundingClientRect();
  return { before, after: s.className, lastVisible: last.bottom <= box.bottom + 0.5 && last.top >= box.top - 0.5 };
});
check('a shorter window scrolls the tools and says there is more below', rail700.before.over > 0 && /more-below/.test(rail700.before.cls), JSON.stringify(rail700.before));
check('and the last tool comes into view when it is scrolled', rail700.lastVisible, JSON.stringify(rail700));

// --- 4. the ribbon: the edge with groups behind it -----------------------------
console.log('\nThe ribbon');
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForTimeout(500);
await win.evaluate(() => window.__inkleaf.run('toggle-ribbon'));
await win.waitForTimeout(1000);
const ribbon = () => win.evaluate(() => {
  const p = document.querySelector('.rb-panel');
  const t = document.querySelector('.rb-tabs');
  return { cls: p.className, over: p.scrollWidth - p.clientWidth, tabsOver: t.scrollWidth - t.clientWidth, mask: getComputedStyle(p).maskImage !== 'none' };
});
for (const width of [1000, 900, 820, 780, 760]) {
  await win.setViewportSize({ width, height: 900 });
  await win.waitForTimeout(700);
  const got = await ribbon();
  check(`at ${width} the ribbon marks the edge with more groups behind it`, got.over > 0 && /more-end/.test(got.cls) && got.mask, JSON.stringify(got));
  check(`and its tabs still fit at ${width}`, got.tabsOver <= 0, `tabs ${got.tabsOver}px over`);
}
// the chevron over that edge takes you to the groups behind it
await win.setViewportSize({ width: 1000, height: 900 });
await win.waitForTimeout(700);
const chev = () => win.evaluate(() => {
  const p = document.querySelector('.rb-panel');
  const s = document.querySelector('.rb-scroll-start');
  const e = document.querySelector('.rb-scroll-end');
  return { start: !s.hidden, end: !e.hidden, at: Math.round(Math.abs(p.scrollLeft)), max: p.scrollWidth - p.clientWidth };
});
const before = await chev();
check('at 1000 a chevron sits over the edge with more behind it', !before.start && before.end, JSON.stringify(before));
await win.click('.rb-scroll-end');
await win.waitForTimeout(900);
const after = await chev();
check('and it goes there', after.at > before.at + 20 && after.start && !after.end, JSON.stringify(after));
await win.click('.rb-scroll-start');
await win.waitForTimeout(900);

await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForTimeout(700);
const wide = await ribbon();
check('at 1280 there is nothing behind the edge and no fade', wide.over <= 0 && !/more-/.test(wide.cls) && !wide.mask, JSON.stringify(wide));
const none = await chev();
check('and no chevrons either', !none.start && !none.end, JSON.stringify(none));

check('no errors in the renderer', errors.length === 0, JSON.stringify(errors));
console.log(`\n${failures ? `${failures} failed` : 'all good'}`);
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
