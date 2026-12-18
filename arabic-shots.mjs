// SPDX-License-Identifier: GPL-3.0-or-later
// The signature dialog and the Shapes gallery in the Arabic interface.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '.');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ar-'));
let failures = 0;
const check = (l, ok, extra = '') => { console.log(`${ok ? '  ✓' : '  ✗'} ${l}${!ok && extra ? `\n      ${extra}` : ''}`); if (!ok) failures++; };
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({ args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1500);

check('the interface is right to left', (await win.evaluate(() => getComputedStyle(document.body).direction)) === 'rtl');

await win.click('#rail [data-tool="sign"]');
await win.waitForTimeout(1000);
const seen = await win.evaluate(() => {
  const m = document.querySelector('.modal');
  if (!m) return null;
  const latin = [];
  const walk = (el) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { const s = n.textContent.trim(); if (/[A-Za-z]{2,}/.test(s)) latin.push(s); }
      else if (n.nodeType === 1) walk(n);
    }
  };
  walk(m);
  return { latin, dir: getComputedStyle(m).direction, title: m.querySelector('h2, .modal-title')?.textContent ?? '' };
});
check('the signature dialog is open', !!seen);
check('and it reads right to left', !!seen && seen.dir === 'rtl', seen && seen.dir);
check('no English is left in it', !!seen && seen.latin.length === 0, seen && JSON.stringify(seen.latin));
await win.screenshot({ path: '/downloads/audit-6-sign-dialog-arabic.png' });
await win.keyboard.press('Escape');
await win.waitForTimeout(700);

// the first click arms the shape, the second opens the gallery
await win.click('#rail [data-shapes]');
await win.waitForTimeout(500);
await win.click('#rail [data-shapes]');
await win.waitForTimeout(800);
const gal = await win.evaluate(() => {
  const m = document.querySelector('#menus .menu');
  if (!m) return null;
  const latin = [];
  const walk = (el) => { for (const n of el.childNodes) { if (n.nodeType === 3) { const s = n.textContent.trim(); if (/[A-Za-z]{2,}/.test(s)) latin.push(s); } else if (n.nodeType === 1) walk(n); } };
  walk(m);
  return { latin, dir: getComputedStyle(m).direction, items: [...m.querySelectorAll('.menu-label')].map((x) => x.textContent) };
});
check('the Shapes gallery opens in Arabic', !!gal && gal.latin.length === 0, gal && JSON.stringify(gal && gal.latin));
check('and its names are Arabic', !!gal && gal.items.every((s) => !/[A-Za-z]{2,}/.test(s)), gal && JSON.stringify(gal && gal.items));
await win.screenshot({ path: '/downloads/audit-6-shapes-gallery-arabic.png' });
console.log(failures ? `${failures} failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
