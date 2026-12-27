// SPDX-License-Identifier: GPL-3.0-or-later
// Two percents, two names.
//
// The window has a preview zoom - it makes the picture of the page bigger and
// changes nothing about the printout - and a Scale, which is what the page is
// printed at. Both were called Zoom, and both were percents, so the one that
// changes the job looked like the one that does not.
//
// What is measured here:
//  - the preview's control is called "Preview zoom", and the print scale is
//    still called "Scale";
//  - no two controls in the window share a name;
//  - the Arabic window names it in Arabic.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-zoom-label.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder), or in a
// temporary one where that folder cannot be made, which is what CI is.
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-zoom-label-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-zoom-label-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 3; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, language = 'en') {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language, theme: 'dark' }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_FAKE_PRINTER: path.join(out, 'printed.jsonl') },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(500);
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.waitForTimeout(600);
  return { app, win, errors };
}

/** The name each percent carries: its visible label, and what a screen reader hears. */
const names = (win) => win.evaluate(() => {
  const preview = document.querySelector('.print-zoom');
  const scale = document.querySelector('.print-scale');
  const percent = document.querySelector('.print-percent');
  const labelOf = (el) => {
    if (!el) return null;
    const row = el.closest('.print-row');
    const visible = row?.querySelector('.print-row-label')?.textContent.trim() ?? '';
    return { visible, spoken: el.getAttribute('aria-label') ?? '' };
  };
  return {
    preview: labelOf(preview),
    scale: labelOf(scale),
    percent: labelOf(percent),
    previewOptions: [...(preview?.options ?? [])].map((o) => o.text),
  };
});

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

const file = await fixture(path.join(out, 'three.pdf'));

await section('The preview zoom and the print scale have different names', async () => {
  const { app, win, errors } = await launch(file);
  try {
    const n = await names(win);
    note('the preview control', JSON.stringify(n.preview));
    note('the print scale', JSON.stringify(n.scale));
    check('the preview control is called Preview zoom', n.preview?.visible === 'Preview zoom', JSON.stringify(n.preview));
    check('and says so to a screen reader too', n.preview?.spoken === 'Preview zoom', JSON.stringify(n.preview));
    check('the print scale is still called Scale', n.scale?.visible === 'Scale' && n.scale?.spoken === 'Scale', JSON.stringify(n.scale));
    check('the two do not share a name', n.preview?.visible !== n.scale?.visible, JSON.stringify(n));
    check('and neither of them is the bare word Zoom', n.preview?.visible !== 'Zoom' && n.scale?.visible !== 'Zoom', JSON.stringify(n));
    await win.screenshot({ path: path.join(shots, 'print-zoom-label.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The Arabic window names it in Arabic', async () => {
  const { app, win, errors } = await launch(file, 'ar');
  try {
    const n = await names(win);
    note('the preview control', JSON.stringify(n.preview));
    check('it is Arabic', /[\u0600-\u06FF]/.test(n.preview?.visible ?? ''), JSON.stringify(n.preview));
    check('and different from the print scale', n.preview?.visible !== n.scale?.visible, JSON.stringify(n));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
