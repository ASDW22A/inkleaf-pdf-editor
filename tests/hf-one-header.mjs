// SPDX-License-Identifier: GPL-3.0-or-later
// One header, not two. A file with a header from the older decor dialog gets a
// header from the Header and Footer window: after saving and reopening there
// must be exactly one header on the page, and it must be the window's. Two
// headers stacked on a page is the kind of thing nobody notices until it is
// printed.
//
//   node scripts/build.mjs && xvfb-run -a node tests/hf-one-header.mjs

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

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-hfone-'));
const file = path.join(work, 'one-header.pdf');
fs.copyFileSync(path.join(root, 'tests/fixtures/sample.pdf'), file);

async function open(target = file) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hfone-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en' }));
  const app = await electron.launch({ args: ['--no-sandbox', root, target], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 20000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForFunction(() => document.querySelectorAll('.page canvas').length > 0, null, { timeout: 20000 });
  await win.waitForTimeout(700);
  return { app, win };
}

// 1. a header from the older dialog, set the way that dialog sets it
let { app, win } = await open();
await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  d.setDecor({ ...d.decor, header: { left: 'OLD HEADER', center: '', right: '', size: 9 } });
});
await win.waitForTimeout(500);
const before = await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return { header: d.decor.header?.left ?? null, hf: d.decor.hf ?? null };
});
check('the file starts with an older header', before.header === 'OLD HEADER' && !before.hf, JSON.stringify(before));
await win.evaluate(() => { void window.__inkleaf.run('save'); });
await win.waitForTimeout(2500);
await app.close();

// 2. the window adds one of its own
({ app, win } = await open());
await win.evaluate(() => { void window.__inkleaf.run('header-footer'); });
await win.waitForSelector('.hf-window, .hf-dialog', { timeout: 15000 });
await win.waitForTimeout(700);
await win.locator('.hf-group .hf-slots').nth(0).locator('input').nth(0).fill('NEW HEADER');
await win.waitForTimeout(300);
await win.click('.modal .btn-primary');
await win.waitForTimeout(2500);
const after = await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return { header: d.decor.header ?? null, hf: d.decor.hf?.header?.left ?? null };
});
check('the window set its own header', (after.hf ?? '').includes('NEW HEADER'), JSON.stringify(after));
check('and the older band stepped aside', after.header === null, JSON.stringify(after));
await win.evaluate(() => { void window.__inkleaf.run('save'); });
await win.waitForTimeout(2500);
await app.close();

// 3. reopened: one header on the page, and it is the window's
const text = execFileSync('pdftotext', ['-layout', file, '-']).toString();
const firstPage = text.split('\f')[0] ?? '';
const lines = firstPage.split('\n').map((l) => l.trim()).filter(Boolean);
const headers = lines.filter((l) => l.includes('HEADER'));
check('the saved page carries one header, not two', headers.length === 1, JSON.stringify(headers));
check('and it is the window’s', headers[0]?.includes('NEW HEADER') ?? false, JSON.stringify(headers));

({ app, win } = await open());
const reopened = await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return { header: d.decor.header ?? null, hf: d.decor.hf?.header?.left ?? null };
});
check('reopened, the six slots are the header', (reopened.hf ?? '').includes('NEW HEADER') && reopened.header === null, JSON.stringify(reopened));
await app.close();

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
