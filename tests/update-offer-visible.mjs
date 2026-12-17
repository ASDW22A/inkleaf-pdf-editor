// SPDX-License-Identifier: GPL-3.0-or-later
// The offer has to be on screen in every state the window can be in. The chip
// lives in the command bar, and that bar is hidden with no document open and in
// the ribbon layout, so with nothing open the offer is drawn where nobody can
// see it - which is how a copy sat three versions behind with a clean log and
// nothing on screen. This drives the real renderer in both states.
//
//   node scripts/build.mjs && xvfb-run -a node tests/update-offer-visible.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const OFFER = { state: 'offered', version: '9.9.9', size: 166587340 };

async function launch(args) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-offer-'));
  const app = await electron.launch({ args: ['--no-sandbox', root, ...args], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf, null, { timeout: 20000 });
  return { app, win };
}

const look = (win) => win.evaluate(() => {
  const strip = document.getElementById('update-strip');
  const chip = document.getElementById('update-state');
  const bar = document.getElementById('commandbar');
  // offsetParent is null for anything fixed, so the strip has to be judged by
  // its own box and its ancestors' visibility instead
  const seen = (el) => {
    if (!el || el.hasAttribute('hidden')) return false;
    for (let p = el; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.display === 'none' || s.visibility === 'hidden') return false;
    }
    return el.getBoundingClientRect().width > 0;
  };
  return {
    noDoc: document.getElementById('app').classList.contains('no-doc'),
    ribbon: document.getElementById('app').classList.contains('ribbon'),
    barSeen: seen(bar),
    chipSeen: seen(chip),
    chipText: (chip?.textContent ?? '').trim(),
    stripSeen: seen(strip),
    stripText: (strip?.textContent ?? '').trim(),
    stripButtons: [...(strip?.querySelectorAll('button') ?? [])].map((b) => (b.textContent ?? '').trim()),
  };
});

// --- 1. nothing open: the welcome screen, which is where a check is pressed --
{
  const { app, win } = await launch([]);
  await win.waitForTimeout(1500);
  await win.evaluate(() => window.__inkleaf.run('toggle-ribbon')).catch(() => {});
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForTimeout(600);
  await win.evaluate((s) => window.__inkleafUpdate(s), OFFER);
  await win.waitForTimeout(300);
  const seen = await look(win);
  check('with nothing open the command bar is hidden', !seen.barSeen, JSON.stringify(seen));
  check('the offer is on screen anyway, in the strip', seen.stripSeen, JSON.stringify(seen));
  check('and it names the version', seen.stripText.includes('9.9.9'), seen.stripText);
  check('with a Download and a Not now', seen.stripButtons.length === 2, JSON.stringify(seen.stripButtons));
  await win.screenshot({ path: '/downloads/offer-no-document.png' });
  await app.close();
}

// --- 2. a document open in the classic layout: the chip, as before ----------
{
  const { app, win } = await launch([path.join(root, 'tests/fixtures/paragraph.pdf')]);
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForTimeout(800);
  await win.evaluate((s) => window.__inkleafUpdate(s), OFFER);
  await win.waitForTimeout(300);
  const seen = await look(win);
  check('with a document open the chip is there', seen.chipSeen && seen.chipText.includes('9.9.9'), JSON.stringify(seen));
  check('and the strip stays out of the way', !seen.stripSeen, JSON.stringify(seen));
  await app.close();
}

// --- 3. the ribbon layout, which hides the command bar too ------------------
{
  const { app, win } = await launch([path.join(root, 'tests/fixtures/paragraph.pdf')]);
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.evaluate(() => { if (!document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForTimeout(800);
  await win.evaluate((s) => window.__inkleafUpdate(s), OFFER);
  await win.waitForTimeout(300);
  const seen = await look(win);
  check('the ribbon layout hides the command bar', !seen.barSeen, JSON.stringify(seen));
  // the ribbon takes the chip into itself, so the offer is already on screen
  // there: the strip must not say the same thing twice
  check('the offer rides in the ribbon, and the strip stays out of it', seen.chipSeen && !seen.stripSeen, JSON.stringify(seen));
  await win.screenshot({ path: '/downloads/offer-ribbon.png' });
  await app.close();
}

// --- 4. the version on the welcome screen asks for him ----------------------
{
  const { app, win } = await launch([]);
  await win.waitForTimeout(1500);
  const version = win.locator('.home-foot [data-command="check-updates"]');
  check('the version on the welcome screen is a press', (await version.count()) === 1, String(await version.count()));
  check('and it says what pressing it does', ((await version.getAttribute('title')) ?? '').length > 0);
  // a check that fails with nothing open has no chip to sit in: it comes down
  await win.evaluate(() => window.__inkleafUpdate({ state: 'check-failed', message: 'net::ERR_INTERNET_DISCONNECTED' }));
  await win.waitForTimeout(300);
  const seen = await look(win);
  check('a failed check is on screen with nothing open', seen.stripSeen, JSON.stringify(seen));
  check('in the same words as the chip', /check for updates/i.test(seen.stripText), seen.stripText);
  check('with a Try again', seen.stripButtons.some((b) => /try again/i.test(b)), JSON.stringify(seen.stripButtons));
  await win.screenshot({ path: '/downloads/offer-check-failed-welcome.png' });
  await app.close();
}

console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
