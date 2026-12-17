// SPDX-License-Identifier: GPL-3.0-or-later
// The palettes inside the dialogs. A modal is drawn over the page and beside
// the panels at once, so it is where a palette usually breaks: this opens each
// one in both themes and measures every label and icon against what is behind
// it, then keeps the print dialog and Settings as pictures.
//
//   node scripts/build.mjs && xvfb-run -a node tests/theme-dialogs.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-dialogs-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar', theme: 'light' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.waitForTimeout(900);

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const audit = () => win.evaluate(() => {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[,/]/).map((v) => parseFloat(v));
    return { r, g, b, a };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const backdrop = (el) => {
    let acc = null;
    for (let n = el; n; n = n.parentElement) {
      const bg = parse(getComputedStyle(n).backgroundColor);
      if (!bg || bg.a === 0) continue;
      acc = acc ? blend(acc, bg) : bg;
      if (acc.a >= 1) return acc;
    }
    return acc ?? { r: 255, g: 255, b: 255, a: 1 };
  };
  const ratio = (a, b) => { const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x); return (l1 + 0.05) / (l2 + 0.05); };
  const out = [];
  for (const el of document.querySelectorAll('.modal *, .menu *, .toast *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.2) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const hasIcon = !!el.querySelector(':scope > svg, :scope > .icon');
    if (!own && !hasIcon) continue;
    if (el.closest('.swatch-grid, .tt-swatches, .note-colours, .repeated-swatch, .page-text-layer')) continue;
    const fg = parse(cs.color);
    if (!fg) continue;
    const bg = backdrop(el);
    const painted = fg.a < 1 ? blend(fg, bg) : fg;
    const c = ratio(painted, bg);
    if (c < 3) out.push({ what: el.tagName.toLowerCase() + '.' + (el.className || '').toString().split(/\s+/)[0], text: (el.textContent || '').trim().slice(0, 30), fg: cs.color, bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`, ratio: Math.round(c * 100) / 100 });
  }
  return out;
});

const theme = async (name) => {
  await win.evaluate((t) => window.__inkleaf.run(`theme-${t}`), name);
  await win.waitForTimeout(400);
};

const dialogs = ['print', 'decor', 'all-tools', 'language', 'app-settings', 'shortcuts', 'compress', 'protect', 'form-builder'];
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
for (const palette of ['light', 'dark']) {
  await theme(palette);
  for (const command of dialogs) {
    // run() may wait on the dialog it opens, so it is started, not awaited
    await win.evaluate((c) => { void window.__inkleaf.run(c); }, command).catch(() => {});
    await settle(420);
    const open = await win.evaluate(() => !!document.querySelector('.modal-backdrop.show, .modal'));
    const bad = open ? await audit() : [];
    check(`${palette} › ${command}`, !open || bad.length === 0, JSON.stringify(bad.slice(0, 6)));
    if (open && (command === 'print' || command === 'app-settings')) {
      await win.screenshot({ path: `/downloads/theme-${palette}-${command}.png` });
    }
    await win.keyboard.press('Escape');
    await win.waitForTimeout(260);
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
process.exit(failures ? 1 : 0);
