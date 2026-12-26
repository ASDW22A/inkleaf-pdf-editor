// SPDX-License-Identifier: GPL-3.0-or-later
// Every dialog is the same frame, and it behaves the same way: one scroller
// (its body), one primary button, Escape closes it, Enter runs the primary,
// Tab stays inside, the focus starts in a field, and a large dialog keeps the
// size and place it was left in. In Arabic the primary is the right-hand one.
//
//   node scripts/build.mjs && xvfb-run -a node tests/dialog-frame.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sample = path.join(root, 'tests/fixtures/sample.pdf');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** Launches the app in one language and opens dialogs in it. */
async function session(language, body) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `inkleaf-dialogs-${language}-`));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, sample],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 720 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(800);

  const open = async (command) => {
    await win.evaluate((c) => { void window.__inkleaf.run(c).catch(() => {}); }, command);
    await win.waitForSelector('.modal', { timeout: 8000 });
    await win.waitForTimeout(500);
  };
  const isOpen = () => win.evaluate(() => !!document.querySelector('.modal-backdrop:not(.closing)'));
  const close = async () => {
    if (await isOpen()) await win.keyboard.press('Escape');
    await win.waitForTimeout(400);
  };
  const frame = () => win.evaluate(() => {
    const m = document.querySelector('.modal');
    const footer = m?.querySelector('.modal-actions');
    const primary = footer?.querySelector('.btn-primary');
    const body = m?.querySelector('.modal-body');
    const scrolls = (el) => !!el && el.scrollHeight - el.clientHeight > 2 &&
      /auto|scroll/.test(getComputedStyle(el).overflowY);
    return m && {
      bars: [...m.querySelectorAll('*')].filter(scrolls).map((el) => el.className || el.tagName),
      frameScrolls: m.scrollHeight - m.clientHeight > 2,
      primaries: footer ? footer.querySelectorAll('.btn-primary').length : 0,
      primaryRight: primary ? Math.round(primary.getBoundingClientRect().right) : null,
      right: Math.round(m.getBoundingClientRect().right),
      left: Math.round(m.getBoundingClientRect().left),
      top: Math.round(m.getBoundingClientRect().top),
      dir: document.documentElement.dir,
    };
  });

  try {
    await body({ win, open, isOpen, close, frame });
  } finally {
    check(`no page errors (${language})`, errors.length === 0, errors.join(' | '));
    await closeApp(app);
  }
}

// The dialogs that carry the most: the two that used to scroll twice, the two
// widest, the list that is longer than any screen, and a plain confirm.
const dialogs = ['watermark', 'header-footer', 'print', 'crop', 'all-tools', 'shortcuts', 'terms', 'compress'];

await session('en', async ({ win, open, isOpen, close, frame }) => {
  console.log('the frame, in English');
  for (const command of dialogs) {
    await open(command);
    const f = await frame();
    const extra = JSON.stringify({ bars: f.bars, frameScrolls: f.frameScrolls, primaries: f.primaries });
    check(`${command}: one scroller at most, and it is the body`, !f.frameScrolls && f.bars.every((b) => b === 'modal-body'), extra);
    check(`${command}: exactly one primary button`, f.primaries === 1, extra);
    check(`${command}: the primary is the right-hand button`, f.primaryRight !== null && f.primaryRight > f.right - 60, extra);
    await win.keyboard.press('Escape');
    await win.waitForTimeout(400);
    check(`${command}: Escape closes it`, !(await isOpen()));
  }

  console.log('the keyboard');
  await open('shortcuts');
  await win.fill('.keys-search', 'print');
  await win.keyboard.press('Enter');
  await win.waitForTimeout(400);
  check('Enter in a field runs the primary action', !(await isOpen()));

  await open('decor');
  const outside = [];
  for (let i = 0; i < 14; i++) {
    await win.keyboard.press('Tab');
    if (!(await win.evaluate(() => !!document.querySelector('.modal')?.contains(document.activeElement)))) outside.push(i);
  }
  check('Tab never leaves the dialog', outside.length === 0, `left at ${outside.join(',')}`);
  await close();

  await open('compress');
  let onCancel = false;
  for (let i = 0; i < 10 && !onCancel; i++) {
    await win.keyboard.press('Tab');
    onCancel = await win.evaluate(() => {
      const a = document.activeElement;
      return !!a?.closest('.modal-actions') && !a.classList.contains('btn-primary');
    });
  }
  await win.keyboard.press('Enter');
  await win.waitForTimeout(500);
  const toast = await win.evaluate(() => document.querySelector('.toast')?.textContent ?? null);
  check('Enter on a button in the row does that button, not the primary', onCancel && !(await isOpen()) && !/ompress/i.test(toast ?? ''), `toast=${toast}`);
  await close();

  await open('protect');
  const focus = await win.evaluate(() => {
    const a = document.activeElement;
    return { tag: a?.tagName, type: a?.getAttribute('type'), inBody: !!document.querySelector('.modal-body')?.contains(a), shown: !!a?.getClientRects().length };
  });
  check('the focus starts in a field you can type into', focus.inBody && focus.shown && focus.tag !== 'BUTTON', JSON.stringify(focus));
  await close();

  console.log('a large dialog keeps its shape');
  await open('print');
  const before = await frame();
  const head = await win.locator('.modal-head').boundingBox();
  await win.mouse.move(head.x + 200, head.y + 10);
  await win.mouse.down();
  await win.mouse.move(head.x + 120, head.y - 30, { steps: 8 });
  await win.mouse.up();
  await win.waitForTimeout(400);
  const moved = await frame();
  check('its title bar moves it', moved.left !== before.left || moved.top !== before.top, JSON.stringify({ before: [before.left, before.top], moved: [moved.left, moved.top] }));
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  await open('print');
  const again = await frame();
  check('it opens where it was left', again.left === moved.left && again.top === moved.top, JSON.stringify({ moved: [moved.left, moved.top], again: [again.left, again.top] }));
  await close();
});

await session('ar', async ({ open, close, frame }) => {
  console.log('the frame, in Arabic');
  for (const command of ['print', 'compress', 'header-footer']) {
    await open(command);
    const f = await frame();
    check(`${command}: the primary is the right-hand button in Arabic`, f.dir === 'rtl' && f.primaryRight !== null && f.primaryRight > f.right - 60, JSON.stringify({ dir: f.dir, right: f.right, primary: f.primaryRight }));
    await close();
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
