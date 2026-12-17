// SPDX-License-Identifier: GPL-3.0-or-later
// What the interface looks like in Arabic: the tool rail and ribbon, the shapes
// menu, and the properties panel with a mark selected. Not an assertion suite,
// a look at the window, so a half-translated panel cannot pass unseen.
//
//   node scripts/build.mjs && xvfb-run -a node tests/arabic-window-shots.mjs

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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arabic-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1200);
await win.screenshot({ path: '/downloads/arabic-window.png' });

// the rail's labels, as the page has them
const rail = await win.evaluate(() => [...document.querySelectorAll('.rail button, #rail button, .tools button')].map((b) => (b.textContent ?? '').trim()).filter(Boolean));
console.log('  rail labels:', JSON.stringify(rail));

// the shapes menu: the shape names, from the rail button that opens it
const shapes = await win.evaluate(() => {
  const shown = [...document.querySelectorAll('[data-shapes]')]
    .map((b) => ({ b, r: b.getBoundingClientRect() }))
    .find((x) => x.r.width > 4);
  if (!shown) return null;
  return { x: shown.r.left + shown.r.width / 2, y: shown.r.top + shown.r.height / 2, label: shown.b.getAttribute('aria-label') };
});
if (!shapes) throw new Error('the rail has no Shapes button');
await win.mouse.click(shapes.x, shapes.y);
await win.waitForTimeout(700);
await win.screenshot({ path: '/downloads/arabic-shapes-menu.png' });
const menu = await win.evaluate(() => (document.getElementById('menus')?.innerText ?? '').split('\n').map((l) => l.trim()).filter(Boolean));
console.log('  shapes menu:', JSON.stringify(menu));
await win.keyboard.press('Escape');
await win.waitForTimeout(300);

// a mark selected, so the properties panel has its labels on screen
await win.evaluate(() => window.__inkleaf.editor.setTool('rect'));
await win.waitForTimeout(400);
const from = await win.evaluate(() => {
  const r = document.querySelector('.page').getBoundingClientRect();
  return { x: r.left + 120, y: r.top + 200 };
});
await win.mouse.move(from.x, from.y);
await win.mouse.down();
await win.mouse.move(from.x + 180, from.y + 90, { steps: 8 });
await win.mouse.up();
await win.waitForTimeout(800);
await win.screenshot({ path: '/downloads/arabic-inspector.png' });
const inspector = await win.evaluate(() => (document.getElementById('inspector')?.innerText ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 26));
console.log('  inspector:', JSON.stringify(inspector));
// the two labels a small screenshot makes ambiguous: the stroke colour row and
// the line-weight row. Read them from the DOM, not from the picture.
const sections = await win.evaluate(() => [...document.querySelectorAll('#inspector .insp-section, #inspector section')].map((s) => ({
  head: (s.querySelector('.insp-head, h3, .section-title')?.textContent ?? '').trim(),
  titles: [...s.querySelectorAll('button')].map((b) => b.getAttribute('title') ?? '').filter(Boolean).slice(0, 6),
})));
console.log('  inspector sections:', JSON.stringify(sections));
const heads = sections.map((s) => s.head);
check('the line-weight row is headed Thickness, not Shape', heads.includes('السُمك') && !heads.includes('الشكل'), JSON.stringify(heads));
const widths = sections.find((s) => s.head === 'السُمك');
check('and it holds the point sizes', !!widths && widths.titles.join(' ') === '0.5 pt 1 pt 2 pt 4 pt 8 pt', JSON.stringify(widths?.titles));
check('the stroke colour row is headed Outline', heads.includes('المخطط'), JSON.stringify(heads));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log('Screenshots in /downloads: arabic-window.png, arabic-shapes-menu.png, arabic-inspector.png');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
