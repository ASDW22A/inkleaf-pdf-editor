// SPDX-License-Identifier: GPL-3.0-or-later
// The window's own close prompt after an answer was typed and the page
// clicked: it is a native dialog, so the screen is photographed rather than
// the page.
//
//   node scripts/build.mjs && xvfb-run -a -s "-screen 0 1400x1000x24" node tests/form-dirty-window.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-formdirty-window-'));
const shot = process.env.INKLEAF_SHOT ?? '/downloads/form-dirty-6-window-close.png';

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/form.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('input.form-field'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(800);

await win.click('input.form-field[title="guest_name"]');
await win.keyboard.type('Nadia Fathy');
await win.waitForTimeout(200);
const blank = await win.evaluate(() => {
  const page = document.querySelector('.page');
  const r = page.getBoundingClientRect();
  for (let dy = 30; dy < 200; dy += 10) {
    for (let dx = 30; dx < r.width - 30; dx += 20) {
      const x = r.left + dx, y = r.top + dy;
      const el = document.elementFromPoint(x, y);
      if (el && !el.closest('.forms') && !el.closest('.form-field') && page.contains(el)) return { x, y };
    }
  }
  return null;
});
await win.mouse.click(blank.x, blank.y);
await win.waitForTimeout(400);
console.log('  document state:', await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return JSON.stringify({ dirty: d.dirty, canUndo: d.canUndo, indicator: (document.querySelector('#save-state')?.textContent ?? '').trim() });
}));

// ask the window to close the way a person would
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  setTimeout(() => w.close(), 100);
});
await new Promise((r) => setTimeout(r, 2500));
try {
  execFileSync('scrot', ['-o', shot]);
  console.log('  photographed the screen:', shot);
} catch (err) {
  console.log('  could not photograph the screen:', err.message);
}
app.process().kill('SIGKILL');
process.exit(0);
