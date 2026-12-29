// SPDX-License-Identifier: GPL-3.0-or-later
// The page slider stays inside the window.
//
// The slider ran the full width of the preview pane, so its thumb sat on the
// dialog's own edge and read as if it had been pushed out of it - the two pixels
// he saw. It now stops short of the pane on both sides.
//
// What is measured here:
//  - the slider's box sits inside the pane, with room on both sides;
//  - and inside the dialog itself, not on its edge;
//  - the same in the Arabic window, where the sides are the other way round.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-slider-edge.mjs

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
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-slider-edge-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-slider-edge-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** The least room the slider must leave on each side, in pixels. */
const ROOM = 2;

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

/** How much room the slider leaves inside the pane and inside the dialog. */
const room = (win) => win.evaluate(() => {
  const slider = document.querySelector('.print-slider');
  const pane = document.querySelector('.print-pane');
  const dialog = document.querySelector('.modal[role="dialog"]');
  if (!slider || !pane || !dialog) return null;
  const s = slider.getBoundingClientRect();
  const p = pane.getBoundingClientRect();
  const d = dialog.getBoundingClientRect();
  return {
    insidePane: { left: Math.round(s.left - p.left), right: Math.round(p.right - s.right) },
    insideDialog: { left: Math.round(s.left - d.left), right: Math.round(d.right - s.right) },
    width: Math.round(s.width),
    paneWidth: Math.round(p.width),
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

await section('The slider leaves room inside the pane', async () => {
  const { app, win, errors } = await launch(file);
  try {
    const r = await room(win);
    note('room inside the pane', JSON.stringify(r?.insidePane));
    note('room inside the dialog', JSON.stringify(r?.insideDialog));
    note('widths', `${r?.width}px slider in a ${r?.paneWidth}px pane`);
    check('the slider is narrower than the pane', !!r && r.width < r.paneWidth, JSON.stringify(r));
    check('it leaves room on the left', (r?.insidePane.left ?? -1) >= ROOM, JSON.stringify(r?.insidePane));
    check('and on the right', (r?.insidePane.right ?? -1) >= ROOM, JSON.stringify(r?.insidePane));
    check('and it is nowhere near the dialog edge', (r?.insideDialog.left ?? -1) > ROOM && (r?.insideDialog.right ?? -1) > ROOM, JSON.stringify(r?.insideDialog));
    await win.screenshot({ path: path.join(shots, 'print-slider-edge.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The Arabic window has the same room', async () => {
  const { app, win, errors } = await launch(file, 'ar');
  try {
    const r = await room(win);
    note('room inside the pane', JSON.stringify(r?.insidePane));
    check('room on both sides, whichever way the window reads', (r?.insidePane.left ?? -1) >= ROOM && (r?.insidePane.right ?? -1) >= ROOM, JSON.stringify(r?.insidePane));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
