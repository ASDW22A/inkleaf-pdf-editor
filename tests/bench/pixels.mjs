// SPDX-License-Identifier: GPL-3.0-or-later
// Pixel equivalence: a page drawn from the render cache must be the same page a
// fresh draw produces. Each page is reduced to a 32x32 grey fingerprint, which
// survives antialiasing noise but not a missing picture, a shifted line or a
// blank page.
//
//   xvfb-run -a node tests/bench/pixels.mjs --record
//   xvfb-run -a node tests/bench/pixels.mjs
//
// Baseline: tests/bench/pixels.json. A change that alters what a page looks like
// has to say so by re-recording, which is the point: it cannot happen quietly.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const record = process.argv.includes('--record');
const baselineFile = path.join(root, 'tests', 'bench', 'pixels.json');
const fixtures = ['sample.pdf', 'photo.pdf', 'mixed.pdf', 'rotated.pdf'];
const MEAN_TOLERANCE = 1.5; // grey levels, averaged over the 1024 cells
const MAX_TOLERANCE = 48;   // one cell may move this much before it counts

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-pixels-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf, null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

const result = {};
const measured = [];
let empty = false;
for (const name of fixtures) {
  const file = path.join(root, 'tests', 'fixtures', name);
  if (!fs.existsSync(file)) {
    console.log(`  · ${name}: not in the fixtures, skipped`);
    continue;
  }
  await app.evaluate(({ BrowserWindow }, f) => {
    const fsm = process.mainModule.require('node:fs');
    BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: f.path, name: f.name, data: new Uint8Array(fsm.readFileSync(f.path)) });
  }, { path: file, name });
  await win.waitForFunction(() => window.__inkleaf.getDoc() !== null, null, { timeout: 60000 });
  await win.waitForFunction(() => {
    const { viewer, getDoc } = window.__inkleaf;
    const first = getDoc() && viewer.views.get(getDoc().pages[0].id);
    return !!first?.renderedKey;
  }, null, { timeout: 30000 });

  // A page carries four canvases and they are not interchangeable: the preview
  // is the first child and is freed (0 by 0) as soon as the sharp render lands,
  // so asking for "the first canvas" finds nothing. The drawn one is whichever
  // canvas has pixels, which is the largest.
  await win.waitForFunction(() => [...document.querySelectorAll('.page')].some((el) => [...el.querySelectorAll('canvas')].some((c) => c.width > 0 && c.height > 0)), null, { timeout: 30000 }).catch(() => {});
  await win.waitForTimeout(400);

  const prints = await win.evaluate(() => {
    const out = [];
    for (const el of [...document.querySelectorAll('.page')].slice(0, 3)) {
      const canvases = [...el.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0);
      if (!canvases.length) continue;
      const canvas = canvases.reduce((a, b) => (a.width * a.height >= b.width * b.height ? a : b));
      const off = document.createElement('canvas');
      off.width = 32;
      off.height = 32;
      const ctx = off.getContext('2d');
      ctx.drawImage(canvas, 0, 0, 32, 32);
      const data = ctx.getImageData(0, 0, 32, 32).data;
      const grey = [];
      for (let i = 0; i < data.length; i += 4) grey.push(Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]));
      out.push(grey);
    }
    return out;
  });
  if (!prints.length) {
    console.error(`\n  ✗ ${name}: no page had pixels to fingerprint. The page element carries canvases, but every one of them was empty, so this fixture measured nothing.`);
    empty = true;
    continue;
  }
  prints.forEach((grey, i) => { result[`${name}: page ${i + 1}`] = grey; });
  measured.push(name);
  console.log(`  · ${name}: ${prints.length} page(s) fingerprinted`);
}

// An instrument that measures nothing must not record nothing and call it a
// success: an empty baseline is a green tick that measures nothing forever.
if (empty || !measured.length) {
  console.error(`\nno fixture produced a page fingerprint${empty ? ' (a fixture was blank)' : ''}. Nothing is recorded and nothing is compared.`);
  process.exit(2);
}

await app.evaluate(({ app: electronApp }) => electronApp.exit(0));

if (record) {
  if (!Object.keys(result).length) {
    console.error('\nnothing was fingerprinted, so nothing is written.');
    process.exit(2);
  }
  fs.writeFileSync(baselineFile, `${JSON.stringify(result)}\n`);
  console.log(`\nrecorded ${path.relative(root, baselineFile)}`);
  process.exit(errors.length ? 1 : 0);
}
if (!fs.existsSync(baselineFile)) {
  console.error(`\n${path.relative(root, baselineFile)} is missing. Record it once with --record and commit it.`);
  process.exit(2);
}

const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
let failed = 0;
for (const [key, want] of Object.entries(baseline)) {
  const got = result[key];
  if (!got || got.length !== want.length) {
    console.log(`  ✗ ${key}: not drawn`);
    failed++;
    continue;
  }
  const diffs = got.map((v, i) => Math.abs(v - want[i]));
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const worst = Math.max(...diffs);
  const ok = mean <= MEAN_TOLERANCE && worst <= MAX_TOLERANCE;
  if (!ok) failed++;
  console.log(`  ${ok ? '✓' : '✗'} ${key.padEnd(22)} mean ${mean.toFixed(2)} worst ${worst}`);
}
if (failed || errors.length) {
  console.error(`\n${failed} page(s) changed, ${errors.length} error(s) in the app.`);
  process.exit(1);
}
console.log('\nevery page draws as it did.');
