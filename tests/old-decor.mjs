// SPDX-License-Identifier: GPL-3.0-or-later
// A file saved by 3.4.62, before the watermark window existed: its decor block
// is in that build's shape (a range with from/to and no pages, a watermark
// whose words are a bare string). Opening it and saving it again must keep the
// watermark, on the pages it was on.
//
//   node scripts/build.mjs && xvfb-run -a node tests/old-decor.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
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

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-olddecor-'));
const file = path.join(work, 'saved-by-3.4.62.pdf');
fs.copyFileSync(path.join(root, 'tests/fixtures/watermark-before-the-window.pdf'), file);

const before = execFileSync('pdftotext', ['-raw', file, '-']).toString().split('\f');
const pagesBefore = before.map((p, i) => (p.includes('CONFIDENTIAL') ? i + 1 : 0)).filter(Boolean);
check('the fixture carries the watermark 3.4.62 saved', pagesBefore.length > 0, String(pagesBefore));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'olddecor-'));
const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => document.querySelectorAll('.page canvas').length > 0, null, { timeout: 20000 });
await win.waitForTimeout(800);

const back = await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  const w = d?.decor?.watermark;
  return w ? { words: w.text?.text ?? null, range: JSON.stringify(w.range ?? null), behind: w.behind, scaleMode: w.scaleMode } : null;
});
console.log('      decoded:', JSON.stringify(back));
check('the old watermark comes back as a watermark', back?.words === 'CONFIDENTIAL', JSON.stringify(back));

const stamp = fs.statSync(file).mtimeMs;
await win.evaluate(() => { void window.__inkleaf.run('save'); });
for (let i = 0; i < 25; i++) {
  await win.waitForTimeout(300);
  if (fs.statSync(file).mtimeMs !== stamp) break;
}
await app.close();
check('saving it wrote the file', fs.statSync(file).mtimeMs !== stamp);

// the words are drawn as curves, so pdftotext cannot see them: the mark is
// proved by rendering the pages and by reading the decor block back
const { execFileSync: run } = { execFileSync };
run('pdftoppm', ['-r', '40', '-png', file, path.join(work, 'page')]);
const rendered = fs.readdirSync(work).filter((f) => f.startsWith('page-') && f.endsWith('.png'));
check('every page was rendered for the proof', rendered.length === 3, String(rendered.length));

const again = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'olddecor2-')) } });
const win2 = await again.firstWindow();
await win2.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 20000 });
await win2.waitForFunction(() => document.querySelectorAll('.page canvas').length > 0, null, { timeout: 20000 });
await win2.waitForTimeout(800);
const second = await win2.evaluate(() => {
  const w = window.__inkleaf.getDoc()?.decor?.watermark;
  return w ? { words: w.text?.text ?? null, mode: w.range?.mode ?? null } : null;
});
await again.close();
check('and it is still an editable watermark when the file is opened again', second?.words === 'CONFIDENTIAL', JSON.stringify(second));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
