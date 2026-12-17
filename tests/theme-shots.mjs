// SPDX-License-Identifier: GPL-3.0-or-later
// The two palettes, side by side on the same document: the tool rail and the
// ribbon, a panel open, and a highlight on the page, in Arabic. Also a colour
// audit, because "the text disappears" is the one fault a screenshot taken on
// one machine can hide: every visible piece of text and every icon is measured
// against the surface it sits on, in both themes.
//
//   node scripts/build.mjs && xvfb-run -a node tests/theme-shots.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-theme-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar', theme: 'light' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1500, height: 1000 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.waitForTimeout(1200);

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- the classic rail first, so both the rail and the ribbon are seen ------
const inRibbon = await win.evaluate(() => document.getElementById('app').classList.contains('ribbon'));
if (inRibbon) await win.evaluate(() => window.__inkleaf.run('toggle-ribbon'));
await win.waitForTimeout(600);

// --- a highlight across the page's own words, then Select so its properties
// show in the panel (the same gesture a person makes) -----------------------
const lines = await win.evaluate(() => {
  const spans = [...document.querySelectorAll('.page-text-layer span')]
    .map((s) => ({ s, r: s.getBoundingClientRect() }))
    .filter((x) => x.r.width > 2 && x.r.height > 2 && x.r.top > 0 && x.r.bottom < innerHeight);
  const rows = new Map();
  for (const { r } of spans) {
    const key = Math.round(r.top);
    const row = rows.get(key) ?? { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    row.left = Math.min(row.left, r.left);
    row.right = Math.max(row.right, r.right);
    row.top = Math.min(row.top, r.top);
    row.bottom = Math.max(row.bottom, r.bottom);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.top - b.top).slice(0, 2);
});
await win.evaluate(() => window.__inkleaf.editor.setTool('highlight'));
await win.waitForTimeout(300);
const first = lines[0], second = lines[1] ?? lines[0];
await win.mouse.move(first.left + 4, (first.top + first.bottom) / 2);
await win.mouse.down();
await win.mouse.move(second.right - 4, (second.top + second.bottom) / 2, { steps: 16 });
await win.mouse.up();
await win.waitForTimeout(900);
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
await win.waitForTimeout(400);

// --- the audit ------------------------------------------------------------
const audit = () => win.evaluate(() => {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[,/]/).map((v) => parseFloat(v));
    return { r, g, b, a };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });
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
  const ratio = (a, b) => {
    const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const label = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = (el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => `.${c}`).join('');
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.2) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const hasIcon = !!el.querySelector(':scope > svg, :scope > .icon');
    if (!own && !hasIcon) continue;
    // the page's own words are a transparent layer laid over the picture
    if (el.closest('.page-text-layer')) continue;
    // a swatch or a coloured chip is a picture, not text
    if (el.closest('.swatch-grid, .tt-swatches, .note-colours, .repeated-swatch')) continue;
    const fg = parse(cs.color);
    if (!fg) continue;
    const bg = backdrop(el);
    const painted = fg.a < 1 ? blend(fg, bg) : fg;
    const c = ratio(painted, bg);
    if (c < 3) out.push({ what: label(el), text: (el.textContent || '').trim().slice(0, 28), fg: cs.color, bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`, ratio: Math.round(c * 100) / 100 });
  }
  return out;
});

const rtl = await win.evaluate(() => document.documentElement.dir);
check('the interface is right to left', rtl === 'rtl', rtl);

const shot = async (name) => {
  await win.waitForTimeout(450);
  await win.screenshot({ path: `/downloads/${name}.png` });
  const bad = await audit();
  check(`${name}: every label and icon reads on its surface`, bad.length === 0, JSON.stringify(bad.slice(0, 8)));
};

const theme = async (name) => {
  await win.evaluate((t) => window.__inkleaf.run(`theme-${t}`), name);
  await win.waitForTimeout(700);
  const seen = await win.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return { theme: document.documentElement.dataset.theme ?? 'system', panel: cs.getPropertyValue('--panel').trim(), desk: cs.getPropertyValue('--desk').trim() };
  });
  const dark = seen.panel.toLowerCase() === '#24272c';
  check(`${name}: the window is painted in the ${name} palette`, seen.theme === name && dark === (name === 'dark'), JSON.stringify(seen));
};

await theme('light');
await shot('theme-light-rail');

// --- the card that appears beside a tool, over the chrome and the page -----
const tip = await win.evaluate(() => {
  const b = document.querySelector('#rail [data-tool="highlight"]');
  const r = b.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await win.mouse.move(tip.x, tip.y);
await win.waitForTimeout(900);
const tipBad = await audit();
check('light: the tool card reads over the chrome', tipBad.length === 0, JSON.stringify(tipBad.slice(0, 6)));
await win.mouse.move(10, 500);
await win.evaluate(() => document.getElementById('brand').click());
await win.waitForTimeout(500);
await shot('theme-light-menu');
await win.keyboard.press('Escape');
await win.waitForTimeout(300);
await win.evaluate(() => window.__inkleaf.run('toggle-ribbon'));
await win.waitForTimeout(900);
// the View tab, where the theme is chosen: the ribbon's own way in
await win.evaluate(() => [...document.querySelectorAll('.rb-tab')].find((b) => (b.textContent ?? '').includes('عرض'))?.click());
await win.waitForTimeout(600);
await shot('theme-light-ribbon');
await win.evaluate(() => window.__inkleaf.run('toggle-ribbon'));
await win.waitForTimeout(700);

await theme('dark');
await shot('theme-dark-rail');
await win.mouse.move(tip.x, tip.y);
await win.waitForTimeout(900);
const tipDark = await audit();
check('dark: the tool card reads over the chrome', tipDark.length === 0, JSON.stringify(tipDark.slice(0, 6)));
await win.mouse.move(10, 500);
await win.evaluate(() => document.getElementById('brand').click());
await win.waitForTimeout(500);
await shot('theme-dark-menu');
await win.keyboard.press('Escape');
await win.waitForTimeout(300);
await win.evaluate(() => window.__inkleaf.run('toggle-ribbon'));
await win.waitForTimeout(900);
await win.evaluate(() => [...document.querySelectorAll('.rb-tab')].find((b) => (b.textContent ?? '').includes('عرض'))?.click());
await win.waitForTimeout(600);
await shot('theme-dark-ribbon');
await win.evaluate(() => window.__inkleaf.run('toggle-ribbon'));
await win.waitForTimeout(700);

// --- "System setting", the default: with no theme named, the palette follows
// the operating system's own light or dark mode ---------------------------
await win.evaluate(() => window.__inkleaf.run('theme-system'));
for (const scheme of ['dark', 'light']) {
  await win.emulateMedia({ colorScheme: scheme });
  await win.waitForTimeout(500);
  const seen = await win.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return { attr: document.documentElement.dataset.theme ?? '', panel: cs.getPropertyValue('--panel').trim() };
  });
  const want = scheme === 'dark' ? '#24272c' : '#ffffff';
  const bad = await audit();
  check(`system setting: the window follows a ${scheme} system`, seen.attr === '' && seen.panel.toLowerCase() === want && bad.length === 0, JSON.stringify({ ...seen, bad: bad.slice(0, 4) }));
}
await win.emulateMedia({ colorScheme: null });

if (errors.length) {
  check('no page errors', false, errors.join(' | '));
} else check('no page errors', true);

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log('Screenshots in /downloads: theme-{light,dark}-{rail,ribbon,menu}.png');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
