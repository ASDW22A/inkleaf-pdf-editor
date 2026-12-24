// SPDX-License-Identifier: GPL-3.0-or-later
// A paragraph keeps its own line spacing when one word of it is edited.
//
// The file set the paragraph at 20pt between baselines (1.667 x its 12pt), and
// editing a word used to re-lay it out at the app's usual 1.2 x size, closing
// the block up to 14.4pt. The spacing is now measured from the paragraph's own
// baselines when it is lifted and kept on the mark, and the numbers below are
// read back out of the saved file.
//
// The same test checks the other side of it: text typed fresh has no measured
// leading and must still be laid out at exactly 1.2 x its size.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-edit-keeps-leading.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-leading-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const SIZE = 12;
const STEP = 20;                       // the file's own leading, 1.6667 x size
const USUAL = SIZE * 1.2;              // 14.4, what fresh text is laid out at
const LINES = [
  'The quick brown fox jumps over the lazy dog and keeps going for a while,',
  'then stops to look at the river and the boats that pass by in the evening',
  'light, and goes home.',
];

const FIXTURE = `
import sys, os, pikepdf
from pikepdf import Pdf, Dictionary, Name
pdf = Pdf.new()
page = pdf.add_blank_page(page_size=(595, 842))
font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding))
page.obj['/Resources'] = pdf.make_indirect(Dictionary(Font=Dictionary(F1=font)))
lines = ${JSON.stringify(LINES)}
body = b''
for i, line in enumerate(lines):
    body += ('BT /F1 12 Tf 1 0 0 1 60 %d Tm (%s) Tj ET\\\\n' % (700 - i * ${STEP}, line)).encode('latin-1')
page.Contents = pdf.make_stream(body)
pdf.save(os.path.join(sys.argv[1], 'paragraph.pdf'))
`;
fs.writeFileSync(path.join(out, 'fixture.py'), FIXTURE);
execFileSync('python3', [path.join(out, 'fixture.py'), out]);
const source = path.join(out, 'paragraph.pdf');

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

/** Baselines of the saved file's lines, top to bottom, read from its own runs. */
const baselines = (win, data) => win.evaluate(async (bytes) => {
  const pdf = await window.__inkleaf.openPdf(new Uint8Array(bytes));
  const page = await pdf.getPage(1);
  const runs = await window.__inkleaf.pageRuns(page);
  const ys = [...new Set(runs.map((r) => Math.round(r.y * 10) / 10))].sort((a, b) => b - a);
  return { ys, runs: runs.map((r) => ({ str: r.str, y: r.y })) };
}, data);

console.log('A paragraph with its own leading, one word edited');
const { app, win, errors } = await launch(source);
const at = await pos(win, 100, 703);
await win.mouse.dblclick(at.x, at.y);
await win.waitForSelector('.text-editor', { timeout: 8000 });
await win.waitForTimeout(1200);
const mark = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  return a ? { text: a.text, leading: a.leading ?? null } : null;
});
check('the paragraph was lifted with its own leading (1.667 x size)',
  !!mark && typeof mark.leading === 'number' && Math.abs(mark.leading - STEP / SIZE) < 0.02, JSON.stringify(mark));

await win.keyboard.press('End');
await win.keyboard.insertText(' today');
await win.waitForTimeout(500);
await win.keyboard.press('Escape');
await win.waitForTimeout(600);

const bytes = await win.evaluate(async () => {
  const { exportPdf, getDoc } = window.__inkleaf;
  const { bytes } = await exportPdf(getDoc());
  return Array.from(bytes);
});
fs.writeFileSync(path.join(out, 'edited.pdf'), Buffer.from(bytes));

// and a paragraph typed fresh, which must keep the usual spacing
const fresh = await win.evaluate(async ({ text, size }) => {
  const { getDoc } = window.__inkleaf;
  const doc = getDoc();
  const pageId = doc.pages[0].id;
  doc.addAnnot(pageId, {
    id: 'fresh-box', type: 'text', x: 60, y: 500, w: 300, h: 120, size, angle: 0, opacity: 1,
    font: 'sans', bold: false, italic: false, color: '#000000', align: 'left', wrap: 300, text,
  });
  doc.commit();
  const { bytes } = await window.__inkleaf.exportPdf(doc);
  return Array.from(bytes);
}, { text: LINES.join(' '), size: SIZE });
fs.writeFileSync(path.join(out, 'fresh.pdf'), Buffer.from(fresh));

const edited = await baselines(win, bytes);
const typed = await baselines(win, fresh);
await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
await app.close();
check('no errors', errors.length === 0, errors.join('\n      '));

const steps = edited.ys.slice(0, -1).map((y, i) => y - edited.ys[i + 1]);
check('the edited paragraph still has its lines', steps.length >= 2, JSON.stringify(edited.ys));
for (const [i, step] of steps.entries()) {
  check(`line ${i + 1} to ${i + 2} still sits ${STEP}pt below (${step.toFixed(2)})`, Math.abs(step - STEP) <= 1, JSON.stringify(edited.ys));
}
const freshYs = typed.ys.filter((y) => y < 600);
const freshSteps = freshYs.slice(0, -1).map((y, i) => y - freshYs[i + 1]);
check('text typed fresh is still laid out at the usual 1.2 x size', freshSteps.length >= 2 && freshSteps.every((s) => Math.abs(s - USUAL) <= 1), JSON.stringify({ ys: freshYs, steps: freshSteps }));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
