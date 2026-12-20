// SPDX-License-Identifier: GPL-3.0-or-later
// The palette is one accent and two surfaces, and both have to stay readable.
// This reads the tokens straight out of styles.css - no browser, no build - and
// checks the pairs the interface actually paints: words on the accent, accent
// words on each surface, body ink on each surface, and the frame's own two
// inks. It also holds the two dark palettes (the media query and the picked
// attribute) to the same values, so they cannot drift apart, and keeps the
// accent out of the greens and blues the app used to wear.
//
//   node tests/theme-contrast.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(root, 'src/renderer/styles.css'), 'utf8');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** The declarations of the block whose selector is exactly `selector`. */
function block(selector, from = 0) {
  const at = css.indexOf(selector, from);
  if (at < 0) throw new Error(`no block for ${selector}`);
  const open = css.indexOf('{', at);
  let depth = 0, end = open;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) { end = i; break; }
  }
  const body = css.slice(open + 1, end);
  const tokens = {};
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();
  return tokens;
}

const light = block(':root {');
// the two dark palettes: the media query's, and the one a picked theme sets
const mediaAt = css.indexOf('@media (prefers-color-scheme: dark)');
const darkMedia = block(':root:not([data-theme="light"])', mediaAt);
const darkPicked = block(':root[data-theme="dark"]');

const rgb = (value) => {
  const hex = value.replace('#', '').trim();
  if (/^[0-9a-f]{6}$/i.test(hex)) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const m = value.match(/rgba?\(([^)]+)\)/);
  if (m) return m[1].split(',').slice(0, 3).map((n) => parseFloat(n));
  throw new Error(`not a colour: ${value}`);
};
const luminance = (value) => {
  const [r, g, b] = rgb(value).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const pairs = (t) => [
  ['words on the accent', t['accent-ink'], t.accent, 4.5],
  ['accent words on a panel', t.accent, t.panel, 4.5],
  ['accent words on the accent tint', t.accent, t['accent-soft'], 4.5],
  ['accent words on the second panel', t.accent, t['panel-2'], 4.5],
  ['accent marks on the frame', t.accent, t.frame, 3],
  ['body ink on a panel', t.ink, t.panel, 7],
  ['second ink on a panel', t['ink-2'], t.panel, 4.5],
  ['quiet ink on a panel', t['ink-3'], t.panel, 3],
  ['ink on the frame', t['frame-ink'], t.frame, 7],
  ['second ink on the frame', t['frame-ink-2'], t.frame, 4.5],
  ['words on a danger button', t['danger-ink'], t.danger, 4.5],
  ['danger words on a panel', t.danger, t.panel, 4.5],
];

for (const [name, tokens] of [['light', light], ['dark', darkPicked]]) {
  console.log(`\n${name}`);
  for (const [label, fg, bg, least] of pairs(tokens)) {
    const ratio = contrast(fg, bg);
    check(`${label}: ${ratio.toFixed(2)}:1 (needs ${least})`, ratio >= least, `${fg} on ${bg}`);
  }
}

console.log('\nthe two dark palettes');
const differing = Object.keys({ ...darkMedia, ...darkPicked }).filter((k) => darkMedia[k] !== darkPicked[k]);
check('the media query and the picked dark theme agree', differing.length === 0, differing.join(', '));

console.log('\nthe accent');
const hue = (value) => {
  const [r, g, b] = rgb(value).map((c) => c / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
for (const [name, tokens] of [['light', light], ['dark', darkPicked]]) {
  const h = hue(tokens.accent);
  // pink between pink and red, on the magenta side: 320-350 degrees
  check(`${name} accent ${tokens.accent} is in the pink band (${Math.round(h)}°)`, h >= 320 && h <= 350);
  check(`${name} brand mark wears the accent`, tokens.leaf === tokens.accent, `${tokens.leaf} vs ${tokens.accent}`);
  check(`${name} page marks are the accent's family`, hue(tokens.mark) >= 320 && hue(tokens.mark) <= 350, tokens.mark);
}

console.log('\nthe page stays paper');
for (const [name, tokens] of [['light', light], ['dark', darkPicked]]) {
  check(`${name} paper is white`, tokens.paper.toLowerCase() === '#ffffff', tokens.paper);
  if (name === 'dark') check('dark desk is dark', luminance(tokens.desk) < 0.05, tokens.desk);
}

console.log(failures ? `\n${failures} failed` : '\nall good');
process.exit(failures ? 1 : 0);
