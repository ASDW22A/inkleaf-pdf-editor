// SPDX-License-Identifier: GPL-3.0-or-later
// Underline, Strike and Squiggly mark the words that are selected: each one
// puts its own mark on the page, and the saved file carries the annotation PDF
// itself knows for it (/Underline, /StrikeOut, /Squiggly).
//
//   node scripts/build.mjs && xvfb-run -a node tests/ribbon-markup.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-markup-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const file = path.join(out, 'words.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('The quick brown fox jumps over the lazy dog', { x: 60, y: 760, size: 16, font });
  fs.writeFileSync(file, await pdf.save());
}

const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(out, 'p-')) } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1440, height: 960 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(800);

for (const [command, kind, marker] of [
  ['underline-text', 'underline', '/Underline'],
  ['strike-text', 'strike', '/StrikeOut'],
  ['squiggly-text', 'squiggly', '/Squiggly'],
]) {
  console.log(`Review > Mark up > ${kind}`);
  // the words on the page are selected the way a person selects them: over the
  // page's own text layer, then the ribbon's command is pressed
  const kinds = await win.evaluate(async (cmd) => {
    const layer = document.querySelector('.page-text-layer');
    const span = layer?.querySelector('span');
    if (!span) return 'no-text-layer';
    const range = document.createRange();
    range.selectNodeContents(span);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await new Promise((r) => setTimeout(r, 250));
    await window.__inkleaf.run(cmd);
    const doc = window.__inkleaf.getDoc();
    return (doc.state.annots[doc.pages[0].id] ?? []).map((a) => a.kind);
  }, command);
  check('the mark lands on the words', Array.isArray(kinds) && kinds.includes(kind), JSON.stringify(kinds));
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const saved = path.join(out, `${kind}.pdf`);
  fs.writeFileSync(saved, Buffer.from(bytes));
  // read the marks back the way a reader sees them: the annotation's own
  // subtype on the page, not a byte pattern (the file is compressed)
  const raw = execFileSync('python3', ['-c', `
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1])
found = []
for page in pdf.pages:
    if '/Annots' not in page: continue
    for a in page['/Annots']:
        if '/Subtype' in a: found.append(str(a['/Subtype']).lstrip('/'))
print(','.join(found))
`, saved], { encoding: 'utf8' }).trim();
  check(`the file carries ${marker}`, raw.split(',').includes(marker.slice(1)), `annots: ${raw || 'none'}`);
}

check('no page errors', errors.length === 0, errors.join(', '));
await app.close().catch(() => {});
console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
