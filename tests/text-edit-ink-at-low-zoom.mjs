// SPDX-License-Identifier: GPL-3.0-or-later
// A line edited at a small zoom keeps its ink colour.
//
// The colour of the words being edited is read off the page as it is drawn. At
// 30% zoom one screen pixel is mostly the paper around a letter, so the ink
// read from it was a pale wash of the real colour: a heading set in #cc0000
// was saved a washed-out pink. The page is now drawn again, off screen and
// larger, when the picture on screen is too coarse to read a letter's colour
// from, and the colours are read from that.
//
// The numbers below are the fill colour read back out of the saved file.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-edit-ink-at-low-zoom.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ink-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const SIZE = 12;
const ZOOM = 0.3;
const INK = [0.8, 0, 0];              // #cc0000, the fixture's own ink
const LINE = 'Quarterly revenue grew by a fifth this year, the board was told.';
const ADDED = ' on Tuesday';

const FIXTURE = `
import sys, os, pikepdf
from pikepdf import Pdf, Dictionary, Name
pdf = Pdf.new()
page = pdf.add_blank_page(page_size=(595, 842))
font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding))
page.obj['/Resources'] = pdf.make_indirect(Dictionary(Font=Dictionary(F1=font)))
body = ('BT /F1 ${SIZE} Tf ${INK[0]} ${INK[1]} ${INK[2]} rg 1 0 0 1 60 700 Tm (${LINE}) Tj ET\\n').encode('latin-1')
page.Contents = pdf.make_stream(body)
pdf.save(os.path.join(sys.argv[1], 'ink.pdf'))
`;
fs.writeFileSync(path.join(out, 'fixture.py'), FIXTURE);
execFileSync('python3', [path.join(out, 'fixture.py'), out]);
const source = path.join(out, 'ink.pdf');

/** Every fill colour the page's own content stream sets, in order. */
const fills = (file) => {
  const script = `
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1])
out = []
for page in pdf.pages:
    contents = page.Contents
    parts = contents if isinstance(contents, pikepdf.Array) else [contents]
    data = ''.join(part.read_bytes().decode('latin-1') for part in parts)
    words = data.split()
    for i in range(len(words) - 3):
        if words[i + 3] == 'rg':
            try:
                out.append([float(words[i]), float(words[i + 1]), float(words[i + 2])])
            except ValueError:
                pass
print(out)
`;
  fs.writeFileSync(path.join(out, 'fills.py'), script);
  const text = execFileSync('python3', [path.join(out, 'fills.py'), file], { encoding: 'utf8' });
  return JSON.parse(text.trim().replace(/'/g, '"'));
};

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForFunction(() => {
    const doc = window.__inkleaf?.getDoc();
    const viewer = window.__inkleaf?.viewer;
    const first = doc && viewer.views.get(doc.pages[0].id);
    return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
  }, null, { timeout: 30000 });
  await win.waitForTimeout(600);
  return { app, win, errors };
}

const pos = (win, x, y) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [x, y]);

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const asHex = (c) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;

console.log(`A red line edited at ${Math.round(ZOOM * 100)}% zoom`);
const { app, win, errors } = await launch(source);
await win.evaluate((z) => window.__inkleaf.viewer.setScale(z), ZOOM);
await win.waitForFunction((z) => {
  const doc = window.__inkleaf.getDoc();
  const viewer = window.__inkleaf.viewer;
  const view = viewer.views.get(doc.pages[0].id);
  return !!view?.renderedKey && view.renderedKey.startsWith(z.toFixed(4));
}, ZOOM, { timeout: 15000 });
await win.waitForTimeout(500);
const zoom = await win.evaluate(() => window.__inkleaf.viewer.scale);
check(`the page is at a small zoom (${zoom})`, Math.abs(zoom - ZOOM) < 0.01);

const at = await pos(win, 100, 703);
await win.mouse.dblclick(at.x, at.y);
await win.waitForSelector('.text-editor', { timeout: 8000 });
await win.waitForTimeout(1000);
const mark = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  return a ? { text: a.text, color: a.color, cover: a.cover?.color ?? null } : null;
});
check('the line was lifted into an edit', !!mark, JSON.stringify(mark));

await win.keyboard.press('End');
await win.keyboard.insertText(ADDED);
await win.waitForTimeout(400);
await win.keyboard.press('Escape');
await win.waitForTimeout(500);

const bytes = await win.evaluate(async () => {
  const { exportPdf, getDoc } = window.__inkleaf;
  const { bytes } = await exportPdf(getDoc());
  return Array.from(bytes);
});
const saved = path.join(out, 'edited.pdf');
fs.writeFileSync(saved, Buffer.from(bytes));
await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
await app.close();
check('no errors', errors.length === 0, errors.join('\n      '));

const colors = fills(saved);
// the paper the mark covers is painted white; everything else is the line
const inked = colors.filter((c) => !(c[0] > 0.98 && c[1] > 0.98 && c[2] > 0.98));
const off = inked.filter((c) => !(near(c[0], INK[0], 0.05) && c[1] <= 0.06 && c[2] <= 0.06));
console.log(`      fill colours in the saved file: ${colors.map(asHex).join(' ')}`);
check('the saved file paints the line in its own red, twice (original and edit)',
  inked.length >= 2, `inked: ${inked.map(asHex).join(' ')}`);
check('no fill in the saved file is a washed-out pink',
  off.length === 0, `washed: ${off.map(asHex).join(' ')}`);

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
