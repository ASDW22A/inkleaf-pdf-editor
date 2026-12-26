// SPDX-License-Identifier: GPL-3.0-or-later
// The box a paragraph is edited in opens on the paragraph's own edge: an
// Arabic paragraph at the right, a centred one in the middle, a left-aligned
// one at the left. How the words are drawn on the page does not change.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-align-edit.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/chrome-arabic.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-align-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(900);

console.log('where the words sit while they are edited');

// three paragraphs, each with the alignment the page would have given it, put
// on the page through the document itself and then opened in the editor
const cases = [
  { align: 'right', text: 'عقد إيجار شقة سكنية', want: 'right' },
  { align: 'center', text: 'عقد إيجار شقة سكنية', want: 'center' },
  { align: 'left', text: 'A paragraph in English', want: 'left' },
];

for (const [i, c] of cases.entries()) {
  const seen = await win.evaluate(async ({ i, c }) => {
    const { getDoc, viewer } = window.__inkleaf;
    const doc = getDoc();
    const page = doc.pages[0];
    const annot = {
      id: `align-${i}`, type: 'text', pageId: page.id,
      x: 60, y: 120 + i * 40, size: 14, text: c.text,
      font: 'sans', family: 'sans', bold: false, italic: false, underline: false,
      color: '#000000', opacity: 1, angle: 0, align: c.align,
    };
    doc.addAnnot(page.id, annot);
    const view = viewer.views.get(page.id);
    const editor = window.__inkleaf.editor.text;
    editor.start(view, doc.annots(page.id).find((a) => a.id === annot.id), {});
    await new Promise((r) => setTimeout(r, 250));
    const area = document.querySelector('textarea.text-editor');
    const css = area ? getComputedStyle(area) : null;
    const out = { align: css?.textAlign, dir: css?.direction, text: area?.value.slice(0, 30) };
    editor.finish();
    return out;
  }, { i, c });
  check(`a ${c.align ?? 'script-decided'} paragraph is edited ${c.want}`, seen.align === c.want, JSON.stringify(seen));
}

check('no page errors', errors.length === 0, errors.join(', '));
await closeApp(app);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
