// SPDX-License-Identifier: GPL-3.0-or-later
// Two-page view and the current page, and turning a page without losing the
// words off the side of the window. Drives the real app.
//
//   node tests/spread-view.mjs
//   (on Linux without a display: xvfb-run -a node tests/spread-view.mjs)
//
// Set INKLEAF_SHOTS to a folder to keep the screenshots it takes.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'tests', 'fixtures');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-spread-'));
const shots = process.env.INKLEAF_SHOTS ?? out;
fs.mkdirSync(shots, { recursive: true });

let failures = 0;
function check(label, ok, extra = '') {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
}

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, ...(file ? [file] : [])],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.evaluate(() => {
    if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon');
  });
  return { app, win, errors };
}

async function settle(win) {
  // wait until every page on screen has been drawn at the current zoom
  await win.waitForFunction(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const doc = getDoc();
    if (!doc) return false;
    return doc.pages.every((p) => {
      const v = viewer.views.get(p.id);
      if (!v || v.el.hidden) return true;
      const seen = v.el.getBoundingClientRect();
      const box = viewer.container.getBoundingClientRect();
      const onScreen = seen.bottom > box.top && seen.top < box.bottom;
      return !onScreen || (!!v.renderedKey && v.renderedKey.startsWith(viewer.scale.toFixed(4)));
    });
  }, null, { timeout: 20000 });
  await win.waitForTimeout(250);
}

const state = (win) => win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  return {
    mode: viewer.mode,
    scale: +viewer.scale.toFixed(4),
    pager: document.querySelector('#page-input').value,
    current: doc.pageIndex(viewer.currentPageId) + 1,
    currentThumbs: [...document.querySelectorAll('.thumb.current')].map((el) => doc.pageIndex(el.dataset.pageId) + 1),
    selectedThumbs: [...document.querySelectorAll('.thumb.selected')].map((el) => doc.pageIndex(el.dataset.pageId) + 1),
    scrollTop: Math.round(viewer.container.scrollTop),
    scrollLeft: Math.round(viewer.container.scrollLeft),
    rotations: doc.pages.map((p) => p.rotation),
    pages: doc.pages.length,
  };
});

/** Client coordinates of a point inside page `index`, without scrolling. */
const pos = (win, index, fx = 0.5, fy = 0.3) => win.evaluate(([index, fx, fy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const r = viewer.views.get(getDoc().pages[index].id).el.getBoundingClientRect();
  return { x: r.left + r.width * fx, y: r.top + r.height * fy };
}, [index, fx, fy]);

/** Client coordinates of a page's thumbnail (on its label, clear of the buttons that appear on hover). */
const thumbAt = (win, index) => win.evaluate((index) => {
  const el = document.querySelectorAll('.thumb')[index];
  const label = el.querySelector('.thumb-label').getBoundingClientRect();
  return { x: label.left + label.width / 2, y: label.top + label.height / 2 };
}, index);

/**
 * How much of the page that is on screen carries ink, read off the page's own
 * pixels: 0 is blank paper, 1 is solid black. Null when the page isn't on screen.
 */
const ink = (win) => win.evaluate(() => {
  const { viewer } = window.__inkleaf;
  const view = viewer.views.get(viewer.currentPageId);
  if (!view?.viewport) return null;
  const source = view.base.width ? view.base : view.preview;
  if (!source.width) return null;
  const r = view.el.getBoundingClientRect();
  const box = viewer.container.getBoundingClientRect();
  const per = source.width / view.viewport.width; // device pixels per CSS pixel
  const x0 = Math.max(0, Math.round((box.left - r.left) * per));
  const y0 = Math.max(0, Math.round((box.top - r.top) * per));
  const w = Math.min(source.width - x0, Math.round(box.width * per));
  const h = Math.min(source.height - y0, Math.round(box.height * per));
  if (w <= 0 || h <= 0) return null;
  const data = source.getContext('2d').getImageData(x0, y0, w, h).data;
  let dark = 0, total = 0;
  for (let i = 0; i < data.length; i += 4 * 7) {
    total++;
    if (data[i] + data[i + 1] + data[i + 2] < 600) dark++;
  }
  return +(dark / total).toFixed(4);
});

const { app, win, errors } = await launch(path.join(fixtures, 'sample.pdf'));
await settle(win);

// --- two pages side by side ---------------------------------------------------
console.log('\nTwo pages side by side');
await win.evaluate(() => window.__inkleaf.run('mode-spread'));
await win.evaluate(() => window.__inkleaf.viewer.fitWidth());
await settle(win);

let s = await state(win);
check('the spread is on screen', s.mode === 'spread' && s.current === 1 && s.currentThumbs.length === 1 && s.currentThumbs[0] === 1, JSON.stringify(s));
check('the pager reads 1, not 2', s.pager === '1', `pager "${s.pager}"`);
await win.screenshot({ path: path.join(shots, 'spread-pager.png') });

// the page box
const before = s;
await win.fill('#page-input', '1');
await win.press('#page-input', 'Enter');
await settle(win);
s = await state(win);
check('typing 1 in the page box leaves it on 1', s.pager === '1' && s.current === 1, JSON.stringify(s));
check('typing 1 in the page box does not move the view', s.scrollTop === before.scrollTop, `${before.scrollTop} → ${s.scrollTop}`);

// a press on the right-hand page
await win.mouse.click(...Object.values(await pos(win, 1)).slice(0, 2));
await settle(win);
s = await state(win);
check('pressing the right-hand page makes it the current one', s.current === 2 && s.pager === '2', JSON.stringify(s));
check('and one thumbnail carries the mark', s.currentThumbs.length === 1 && s.currentThumbs[0] === 2, JSON.stringify(s.currentThumbs));

// and on the left-hand one
const left = await pos(win, 0);
await win.mouse.click(left.x, left.y);
await settle(win);
s = await state(win);
check('pressing the left-hand page makes it the current one', s.current === 1 && s.pager === '1', JSON.stringify(s));
check('and one thumbnail carries the mark', s.currentThumbs.length === 1 && s.currentThumbs[0] === 1, JSON.stringify(s.currentThumbs));

// a thumbnail
const th = await thumbAt(win, 1);
await win.mouse.click(th.x, th.y);
await settle(win);
s = await state(win);
check('picking thumbnail 2 makes page 2 the current one', s.current === 2 && s.pager === '2', JSON.stringify(s));
check('the picked thumbnail is the only one marked current', s.currentThumbs.length === 1 && s.currentThumbs[0] === 2, JSON.stringify(s.currentThumbs));
check('the picked thumbnail is the only one marked selected', s.selectedThumbs.length === 1 && s.selectedThumbs[0] === 2, JSON.stringify(s.selectedThumbs));

// rotate current page
await win.evaluate(() => window.__inkleaf.run('rotate-right'));
await settle(win);
s = await state(win);
check('Rotate current page turns page 2, the page picked', s.rotations[1] === 90 && s.rotations[0] === 0 && s.rotations[2] === 0, JSON.stringify(s.rotations));
await win.evaluate(() => window.__inkleaf.run('rotate-left'));
await settle(win);

// back to the left page: rotate turns that one
const th1 = await thumbAt(win, 0);
await win.mouse.click(th1.x, th1.y);
await settle(win);
await win.evaluate(() => window.__inkleaf.run('rotate-right'));
await settle(win);
s = await state(win);
check('Rotate current page turns the page the spread is on', s.rotations[0] === 90 && s.rotations[1] === 0, JSON.stringify(s.rotations));
await win.evaluate(() => window.__inkleaf.run('rotate-left'));
await settle(win);

// insert a blank page after the current one
await win.evaluate(() => window.__inkleaf.run('insert-blank'));
await settle(win);
s = await state(win);
check('Insert blank page puts the new page right after the current one', s.pages === 4 && s.current === 2 && s.pager === '2', JSON.stringify(s));

// the last page of an odd-length document, alone in the spread
await win.evaluate(() => window.__inkleaf.run('mode-continuous'));
await settle(win);
await win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  viewer.scrollToPage(doc.pages[doc.pages.length - 1].id, false);
});
await settle(win);
await win.evaluate(() => window.__inkleaf.run('mode-spread'));
await win.evaluate(() => window.__inkleaf.viewer.fitWidth());
await settle(win);
await win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  viewer.container.scrollTop = viewer.container.scrollHeight;
  viewer.updateCurrentPage();
});
await settle(win);
s = await state(win);
check('a last page alone in the spread is the current page', s.current === s.pages && s.pager === String(s.pages), JSON.stringify(s));

// --- one page at a time --------------------------------------------------------
console.log('\nOne page at a time');
await win.evaluate(() => window.__inkleaf.run('mode-single'));
await win.evaluate(() => window.__inkleaf.viewer.setScale(2));
await win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  viewer.scrollToPage(getDoc().pages[0].id, false);
});
await settle(win);
await win.evaluate(() => window.__inkleaf.run('next-page'));
await settle(win);
s = await state(win);
check('next page moves to page 2 and the pager says so', s.current === 2 && s.pager === '2', JSON.stringify(s));
await win.evaluate(() => window.__inkleaf.run('prev-page'));
await settle(win);
s = await state(win);
check('previous page comes back to page 1', s.current === 1 && s.pager === '1', JSON.stringify(s));

// --- turning a page keeps its words on screen ---------------------------------
console.log('\nTurning a page at the default zoom');
await win.evaluate(() => window.__inkleaf.run('mode-continuous'));
await win.evaluate(() => window.__inkleaf.viewer.setScale(1.25));
await win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  viewer.scrollToPage(getDoc().pages[0].id, false);
});
await settle(win);
const inkBefore = await ink(win);
await win.screenshot({ path: path.join(shots, 'rotate-before.png') });
await win.evaluate(() => window.__inkleaf.run('rotate-right'));
await settle(win);
const inkAfter = await ink(win);
s = await state(win);
await win.screenshot({ path: path.join(shots, 'rotate-after.png') });
check('the page is wider than the window, so it can scroll sideways', await win.evaluate(() => window.__inkleaf.viewer.container.scrollWidth > window.__inkleaf.viewer.container.clientWidth + 4));
check('the words are still on screen after turning the page', inkAfter !== null && inkAfter > inkBefore * 0.5, `ink ${inkBefore} → ${inkAfter} at zoom ${s.scale}`);
check('turning the page kept the zoom', s.scale === 1.25, String(s.scale));

// and in two-page view
await win.evaluate(() => window.__inkleaf.run('rotate-left'));
await settle(win);
await win.evaluate(() => window.__inkleaf.run('mode-spread'));
await win.evaluate(() => window.__inkleaf.viewer.fitWidth());
await settle(win);
const spreadBefore = await ink(win);
await win.evaluate(() => window.__inkleaf.run('rotate-right'));
await settle(win);
const spreadAfter = await ink(win);
await win.screenshot({ path: path.join(shots, 'spread-rotate.png') });
check('the words are still on screen after turning a page in the spread', spreadAfter !== null && spreadAfter > spreadBefore * 0.5, `ink ${spreadBefore} → ${spreadAfter}`);

check('no errors in the console', errors.length === 0, errors.join(' | '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
await win.waitForTimeout(300);
await app.close();
process.exit(failures ? 1 : 0);
