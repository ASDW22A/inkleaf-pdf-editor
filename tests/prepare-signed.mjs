// SPDX-License-Identifier: GPL-3.0-or-later
// Prepare to send on a signed original: the copy is a new file, so the
// signature in it no longer holds, and the window has to say so before it
// writes anything. Nothing about the original changes.
//
//   node scripts/build.mjs && xvfb-run -a node tests/prepare-signed.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'tests/fixtures/signed.pdf');
const sha = () => createHash('sha256').update(fs.readFileSync(fixture)).digest('hex');
const before = sha();

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, fixture],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-signed-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(800);

console.log('prepare to send on a signed original');

void win.evaluate(() => window.__inkleaf.run('prepare-to-send')).catch(() => {});
await win.waitForSelector('.modal', { timeout: 20000 });
await win.waitForTimeout(2500);

const body = await win.evaluate(() => [...document.querySelectorAll('.modal')].map((m) => m.textContent).join('\n'));
check('the window opens on a signed file', body.includes('Prepare to send') || body.includes('Removes'), body.slice(0, 120));
check('and says the signature will no longer hold',
  /digitally signed/i.test(body) && /no longer|not as valid|as the document having changed/i.test(body),
  body.match(/[^.]*signed[^.]*\./i)?.[0] ?? body.slice(0, 200));

await win.keyboard.press('Escape');
await win.waitForTimeout(800);
check('the original is untouched', sha() === before);

// and a macro that prepares a signed file says it in the row it writes
const out = await win.evaluate(async (folder) => {
  const macro = { id: 'sig-1', name: 'Send', steps: [{ kind: 'prepare', settings: { keepFormFillable: true } }] };
  const result = await window.__inkleaf.macros.run(macro, folder);
  return result.report.rows.map((r) => ({ input: r.input, note: r.note, outcome: r.outcome }));
}, path.dirname(fixture));
const signedRow = out.find((r) => r.input === 'signed.pdf');
check('a macro that prepares it says the signature no longer holds',
  /signature no longer holds/.test(signedRow?.note ?? ''), JSON.stringify(signedRow ?? out));
check('no page errors', errors.length === 0, errors.join(', '));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
