// SPDX-License-Identifier: GPL-3.0-or-later
// Justified text is saved justified.
//
// The screen spreads a justified block to both edges (render.ts, lineTarget),
// and the save wrote every line at its own natural width, so a paragraph that
// looked justified in the window came out of the file ragged. The numbers here
// are read back out of the saved file, not off the screen: each line's drawn
// extent, from the reopened page's own text runs.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-justify-saves-justified.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-justify-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const BLOCK = 300;
const PARAGRAPH = 'A justified paragraph has to reach both edges of its block, every line but the last one, '
  + 'and the file it is saved in has to say the same thing the window showed: '
  + 'the words spread out across the whole measure, not left ragged on the right.';

const FIXTURE = `
import sys, os, pikepdf
from pikepdf import Pdf
pdf = Pdf.new()
pdf.add_blank_page(page_size=(595, 842))
pdf.save(os.path.join(sys.argv[1], 'blank.pdf'))
`;
fs.writeFileSync(path.join(out, 'fixture.py'), FIXTURE);
execFileSync('python3', [path.join(out, 'fixture.py'), out]);
const source = path.join(out, 'blank.pdf');

const profile = fs.mkdtempSync(path.join(out, 'profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, source], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.autosave);
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => {
  const doc = window.__inkleaf?.getDoc();
  const viewer = window.__inkleaf?.viewer;
  const first = doc && viewer.views.get(doc.pages[0].id);
  return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
}, null, { timeout: 30000 });
await win.waitForTimeout(500);

const added = await win.evaluate(({ text, block }) => {
  const doc = window.__inkleaf.getDoc();
  const pageId = doc.pages[0].id;
  doc.addAnnot(pageId, {
    id: 'justified-box', type: 'text', x: 60, y: 540, w: block, h: 220, size: 11, angle: 0, opacity: 1,
    font: 'sans', bold: false, italic: false, color: '#000000',
    align: 'justify', wrap: block, text,
  });
  doc.commit();
  const box = doc.annots(pageId).find((a) => a.id === 'justified-box');
  return { lines: box.text.split('\n').length, align: box.align, wrap: box.wrap };
}, { text: PARAGRAPH, block: BLOCK });
check('the box is justified and as wide as the block', added.align === 'justify' && added.wrap === BLOCK, JSON.stringify(added));

const bytes = await win.evaluate(async () => {
  const { exportPdf, getDoc } = window.__inkleaf;
  const { bytes } = await exportPdf(getDoc());
  return Array.from(bytes);
});
const saved = path.join(out, 'justified.pdf');
fs.writeFileSync(saved, Buffer.from(bytes));
check('saved', fs.statSync(saved).size > 0);

// the numbers, out of the file itself
const lines = await win.evaluate(async () => {
  const pdf = await window.__inkleaf.openPdf(new Uint8Array(JSON.parse(localStorage.getItem('__saved') ?? '[]')));
  return null;
}, null).catch(() => null);
const measured = await win.evaluate(async (data) => {
  const pdf = await window.__inkleaf.openPdf(new Uint8Array(data));
  const page = await pdf.getPage(1);
  const runs = await window.__inkleaf.pageRuns(page);
  // one entry per line: the baseline it sits on, and how far it reaches
  const byLine = new Map();
  for (const r of runs) {
    const key = Math.round(r.y * 2) / 2;
    const now = byLine.get(key) ?? { left: Infinity, right: -Infinity, text: '' };
    now.left = Math.min(now.left, r.x);
    now.right = Math.max(now.right, r.x + r.width);
    now.text += r.str;
    byLine.set(key, now);
  }
  return [...byLine.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([y, v]) => ({ y, width: v.right - v.left, text: v.text }));
}, bytes);
void lines;
await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
await app.close();

check('no errors', errors.length === 0, errors.join('\n      '));
check('the paragraph was wrapped into several lines', measured.length >= 3, JSON.stringify(measured));
const body = measured.slice(0, -1);
const last = measured[measured.length - 1];
for (const [i, line] of body.entries()) {
  check(`line ${i + 1} reaches the block's edge in the file (${line.width.toFixed(1)} of ${BLOCK})`, Math.abs(line.width - BLOCK) <= 1.5, JSON.stringify(line));
}
check(`the last line is left at its own width (${last.width.toFixed(1)})`, last.width < BLOCK - 5, JSON.stringify(last));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
