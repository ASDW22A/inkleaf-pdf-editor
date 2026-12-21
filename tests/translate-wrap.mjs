// SPDX-License-Identifier: GPL-3.0-or-later
// A translation longer than the line it replaces stays inside that line.
//
// Translate lays each translated line over the words it replaces, on a white
// cover the size of the original run. Squeezing the type was the only thing
// keeping it in: a short Arabic line turned into a long English one ran off the
// cover and across the page beside it. Now such a line wraps inside the
// original width, and the cover grows down to the last wrapped line.
//
//   node scripts/build.mjs && xvfb-run -a node tests/translate-wrap.mjs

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

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-wrap-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 780 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
await win.waitForTimeout(1200);

// the original line: 96 points wide, 11pt type, sitting at (100, 700)
const run = { str: 'عقد إيجار شقة سكنية بين الطرفين', x: 100, y: 700, width: 96, size: 11, angle: 0, font: 'sans', bold: false, italic: false };
const long = 'Lease for a residential flat between the two parties, drawn up for the year to come and signed by both of them.';

const out = await win.evaluate(async ({ run, long }) => window.__inkleaf.overlayFor(run, long), { run, long });
const a = out.annot;
check('a long translation is wrapped', typeof a.wrap === 'number' && a.wrap > 0, JSON.stringify(a.wrap));
check('and it wraps inside the line it replaces', a.wrap <= run.width + 0.5, `wrap ${a.wrap} against the original width ${run.width}`);
check('the block is no wider than the cover', out.block.width <= a.cover.w + 0.5, `block ${out.block.width.toFixed(1)} against cover ${a.cover.w.toFixed(1)}`);
check('the cover reaches the last wrapped line', a.cover.h > run.size * 2, `cover height ${a.cover.h.toFixed(1)}, one line is about ${run.size.toFixed(1)}`);

// a short translation still sits on one line, with no wrap and the original cover
const short = await win.evaluate(async ({ run }) => window.__inkleaf.overlayFor(run, 'Lease'), { run });
check('a short translation is left alone', short.annot.wrap === undefined && short.block.height <= run.size * 1.5, JSON.stringify({ wrap: short.annot.wrap, h: short.annot.cover.h, block: short.block }));

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
