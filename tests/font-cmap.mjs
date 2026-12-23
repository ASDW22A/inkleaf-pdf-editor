// SPDX-License-Identifier: GPL-3.0-or-later
// A subsetted font in a real PDF has no cmap, so fontkit cannot read it as
// letters. The letters and glyphs are in the program; only the map is missing.
// This proves the map can be written back: a real font, its cmap removed, read
// as nothing; the same font with the map rebuilt from glyph ids, read as words.
//
//   node --experimental-strip-types tests/font-cmap.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fontkit from '@pdf-lib/fontkit';
import { hasUnicodeCmap, withCmap, withoutCmap } from '../src/renderer/font-cmap.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const bytes = new Uint8Array(fs.readFileSync(path.join(root, 'src/renderer/assets/fonts/DejaVuSans.ttf')));
const whole = fontkit.create(bytes);
const word = 'Hello, world';
const gids = new Map([...word].map((ch) => [ch.codePointAt(0), whole.glyphForCodePoint(ch.codePointAt(0)).id]));
// one glyph per letter, in the word's order: the map itself is per codepoint,
// so a letter that repeats appears once in it and twice in the word
const expected = [...word].map((ch) => whole.glyphForCodePoint(ch.codePointAt(0)).id).join(',');

check('the whole font has a cmap', hasUnicodeCmap(bytes));
check('and reads the word', whole.layout(word, { features: { kern: false } }).glyphs.map((g) => g.id).join(',') === expected);

const subset = withoutCmap(bytes);
check('a subset with no cmap says so', !hasUnicodeCmap(subset));
let read = null;
try {
  const face = fontkit.create(subset);
  read = face.characterSet?.length ?? 0;
} catch {
  read = -1;
}
check('and fontkit cannot read it as letters', read === -1 || read === 0, `characterSet: ${read}`);

const fixed = withCmap(subset, gids);
check('the rebuilt program has a cmap', hasUnicodeCmap(fixed));
const face = fontkit.create(fixed);
const laid = face.layout(word, { features: { kern: false } }).glyphs.map((g) => g.id).join(',');
check('and reads the word with the same glyphs', laid === expected, `${laid} vs ${expected}`);
check('the glyphs are the font\'s own', [...gids.values()].every((id) => id > 0), JSON.stringify([...gids.values()]));

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
