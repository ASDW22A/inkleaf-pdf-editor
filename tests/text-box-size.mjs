// SPDX-License-Identifier: GPL-3.0-or-later
// A text box carries its own size. Everything that needs the box - the bar
// above it, the checks on a save - reads that size instead of measuring the
// words its own way. So the size must be there, and must follow the box as it
// is created, grown, wrapped and dragged.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-box-size-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const file = path.join(out, 'blank.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([595, 842]).drawText('Rent agreement', { x: 60, y: 780, size: 18, font, color: rgb(0, 0, 0) });
  fs.writeFileSync(file, await pdf.save());
}

const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(out, 'profile-')) } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 780 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
await win.waitForTimeout(1100);

const box = () => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  const a = d.annots(d.pages[0].id).find((x) => x.type === 'text');
  return a ? { x: a.x, y: a.y, w: a.w, h: a.h, wrap: a.wrap, text: a.text } : null;
});

const pb = await win.locator('.page').first().boundingBox();
await win.evaluate(() => window.__inkleaf.editor.setTool('text'));
await win.mouse.click(pb.x + pb.width * 0.30, pb.y + pb.height * 0.30);
await win.waitForSelector('textarea.text-editor', { timeout: 8000 });
await win.keyboard.insertText('إيجار شقة');
await win.waitForTimeout(400);

const grown = await box();
check('a typed box has a width and a height', grown && grown.w > 10 && grown.h > 10, JSON.stringify(grown));
const first = grown.w;

await win.keyboard.insertText(' سكنية بين الطرفين في القاهرة الكبرى والمحافظات');
await win.waitForTimeout(500);
const wider = await box();
check('the box grows with the words', wider.w > first, `${first} -> ${wider.w}`);
check('a wrapped box keeps its width and gains height', wider.wrap ? wider.w <= wider.wrap + 0.5 && wider.h > grown.h : true, JSON.stringify(wider));

await win.keyboard.press('Escape');
await win.waitForTimeout(400);
const before = await box();
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
await win.waitForTimeout(200);
// The fourth path: the box is dragged and its size goes with it. The press is
// aimed through the viewer's own transform at the middle of the box - a text
// mark's y is the top of its box, so the middle is half a height below it.
const at = await win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  const page = d.pages[0];
  const a = d.annots(page.id).find((x) => x.type === 'text');
  const view = window.__inkleaf.viewer.views.get(page.id);
  const r = view.overlay.getBoundingClientRect();
  const [lx, ly] = window.__inkleaf.viewer.toLocal(view, a.x + a.w / 2, a.y - a.h / 2);
  return { x: Math.round(r.left + lx), y: Math.round(r.top + ly) };
});
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
await win.mouse.move(at.x, at.y);
await win.mouse.down();
await win.mouse.move(at.x + 50, at.y + 30, { steps: 10 });
await win.mouse.up();
await win.waitForTimeout(400);
const after = await box();
check('a dragged box moves and keeps its size',
  after && Math.abs(after.x - before.x) > 5 && Math.abs(after.w - before.w) < 0.5 && Math.abs(after.h - before.h) < 0.5,
  `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
