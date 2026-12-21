// SPDX-License-Identifier: GPL-3.0-or-later
// What Translate hands its model.
//
// Translate reads a page's lines itself, through joinLines, and that reading
// put a right-to-left line together from the left, so the model was sent every
// Arabic word backwards and translated the backwards text. It now reads each
// line from the end it starts at, by the same rule the AI tools use.
//
//   node scripts/build.mjs && xvfb-run -a node tests/translate-reading.mjs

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

const arabic = fs.readFileSync(path.join(root, 'tests/fixtures/chrome-arabic.pdf'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/chrome-arabic.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-translate-read-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 780 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
await win.waitForTimeout(1200);

const lines = await win.evaluate(async (bytes) => window.__inkleaf.translateLines(new Uint8Array(bytes)), [...arabic]);
const text = lines.join('\n');
console.log(`  ${lines.length} lines`);
check('the page comes through as lines, not one letter each', lines.length >= 3 && lines.length <= 6, JSON.stringify(lines));
check('the title line is in reading order', lines.some((l) => l.includes('عقد إيجار شقة سكنية بين الطرفين')), JSON.stringify(lines[0]?.slice(0, 80)));
check('no line is its own mirror', !lines.some((l) => l.trim() && l.trim() === [...l.trim()].reverse().join('')), JSON.stringify(lines));
check('the words are whole, not one letter each', !lines.some((l) => /(^|\s)[\u0621-\u064A](\s|$)/.test(l)), JSON.stringify(lines));
check('the bidi marks are gone', !/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text), JSON.stringify(text.slice(0, 120)));
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
