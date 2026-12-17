// SPDX-License-Identifier: GPL-3.0-or-later
// The three interaction bugs the audit found in 3.4.45 (4551a87), driven in
// the real app and photographed.
//
//   node scripts/build.mjs && xvfb-run -a node /tmp/audit-shots.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = process.env.INKLEAF_ROOT || path.join(os.homedir(), 'inkleaf-pdf-editor');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-audit-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/paragraph.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1200);

const at = (ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);

const tool = () => win.evaluate(() => window.__inkleaf.editor.tool);
const annots = () => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  return d.pages.flatMap((p) => d.annots(p.id).map((a) => ({ ...a })));
});

// --- 1. Sign -----------------------------------------------------------------
console.log('\nSign');
await win.click('#rail [data-tool="sign"]');
await win.waitForTimeout(900);
const dialogUp = await win.evaluate(() => !!document.querySelector('.sig-dialog'));
check('clicking Sign opens the dialog that makes or picks a signature', dialogUp);
check('the dialog offers Draw, Type and Upload', await win.evaluate(() =>
  ['draw', 'type', 'upload'].every((k) => !!document.querySelector(`.sig-tab[data-tab="${k}"]`))));
await win.screenshot({ path: '/downloads/audit-1-sign-dialog.png' });

await win.click('.sig-tab[data-tab="type"]');
await win.waitForTimeout(300);
await win.fill('input.sig-name', 'Mezo Ash');
await win.waitForTimeout(400);
await win.screenshot({ path: '/downloads/audit-1-sign-typed.png' });
await win.click('.modal .btn-primary');
await win.waitForTimeout(900);
check('the tool arms for placement once a signature is made', (await tool()) === 'sign', await tool());
const spot = await at(300, 640);
await win.mouse.click(spot.x, spot.y);
await win.waitForTimeout(900);
const afterSign = await annots();
check('clicking the page places the signature', afterSign.some((a) => a.type === 'image'), JSON.stringify(afterSign.map((a) => a.type)));
await win.screenshot({ path: '/downloads/audit-1-sign-placed.png' });

// --- 2. Image ----------------------------------------------------------------
console.log('\nImage');
const png = '/tmp/audit-picture.png';
fs.writeFileSync(png, Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAAAWklEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAvBsYAAABXk7hAAAAAAElFTkSuQmCC',
  'base64'));
const chooser = win.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null);
await win.click('#rail [data-tool="image"]');
const picked = await chooser;
check('clicking Image opens the file picker', !!picked);
if (picked) await picked.setFiles(png);
await win.waitForTimeout(1200);
check('the tool arms for placement once a picture is chosen', (await tool()) === 'image', await tool());
const spot2 = await at(300, 560);
await win.mouse.click(spot2.x, spot2.y);
await win.waitForTimeout(900);
const afterImage = await annots();
check('clicking the page places the picture', afterImage.filter((a) => a.type === 'image').length >= 2, JSON.stringify(afterImage.map((a) => a.type)));
await win.screenshot({ path: '/downloads/audit-2-image-placed.png' });

// --- 3. Shapes ---------------------------------------------------------------
console.log('\nShapes');
await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
await win.waitForTimeout(400);
await win.click('#rail [data-shapes]');
await win.waitForTimeout(500);
const armed = await tool();
check('one click on Shapes arms the shape it is showing, with no gallery', ['rect', 'ellipse', 'line', 'arrow', 'cloud', 'polygon', 'callout'].includes(armed), armed);
check('no gallery is left open', await win.evaluate(() => !document.querySelector('#menus .menu')));
const a = await at(200, 700);
const b = await at(420, 620);
await win.mouse.move(a.x, a.y);
await win.mouse.down();
await win.mouse.move(b.x, b.y, { steps: 12 });
await win.mouse.up();
await win.waitForTimeout(800);
const shapes = (await annots()).filter((x) => ['rect', 'ellipse', 'line', 'arrow', 'cloud', 'poly'].includes(x.type));
check('click then drag draws the shape', shapes.length === 1, JSON.stringify(shapes.map((s) => s.type)));
await win.screenshot({ path: '/downloads/audit-3-shapes-drawn.png' });
// a second click, once it is the tool, still opens the gallery
await win.click('#rail [data-shapes]');
await win.waitForTimeout(500);
check('a second click opens the gallery for the other shapes', await win.evaluate(() => !!document.querySelector('#menus .menu')));
await win.screenshot({ path: '/downloads/audit-3-shapes-gallery.png' });
await win.keyboard.press('Escape');
await win.waitForTimeout(300);

// --- 4. Appending to a line of the document's own text -----------------------
console.log('\nAppending to a line of the document’s own text');
await win.evaluate(() => window.__inkleaf.run('undo'));
await win.waitForTimeout(400);
await win.evaluate(() => window.__inkleaf.editor.setTool('edit-text'));
await win.waitForTimeout(400);
const line = await at(150, 760);
await win.mouse.click(line.x, line.y);
await win.waitForTimeout(1200);
const opened = await win.evaluate(() => {
  const a = document.querySelector('textarea.text-editor');
  if (!a) return null;
  const first = 'Invoice number: INV-2041 for Hotel Aurora';
  const i = a.value.indexOf(first);
  if (i < 0) return { value: a.value.slice(0, 120), found: false };
  a.setSelectionRange(i + first.length, i + first.length);
  a.focus();
  return { value: a.value, found: true, at: i + first.length };
});
check('the line opens for typing', !!opened && opened.found, JSON.stringify(opened));
await win.keyboard.type(' EDITED');
await win.waitForTimeout(600);
await win.screenshot({ path: '/downloads/audit-4-typing.png' });
await win.keyboard.press('Escape');
await win.waitForTimeout(900);
const edited = (await annots()).filter((x) => x.type === 'replace');
const mark = edited[edited.length - 1];
check('the word stays on the line it was typed on', !!mark && mark.text.split('\n')[0].endsWith('EDITED'), mark && JSON.stringify(mark.text));
check('and the paragraph was not re-wrapped', !!mark && !mark.wrap, mark && String(mark.wrap));
await win.screenshot({ path: '/downloads/audit-4-append-same-line.png' });

// --- 4b. The ordinary case: typing in the middle of a paragraph still re-wraps --
console.log('\nTyping in the middle of a paragraph still re-wraps');
await win.evaluate(() => window.__inkleaf.run('undo'));
await win.waitForTimeout(500);
await win.evaluate(() => window.__inkleaf.editor.setTool('edit-text'));
await win.waitForTimeout(400);
await win.mouse.click(line.x, line.y);
await win.waitForTimeout(1200);
const mid = await win.evaluate(() => {
  const a = document.querySelector('textarea.text-editor');
  if (!a) return null;
  const first = 'Invoice number: INV-2041';
  const i = a.value.indexOf(first);
  if (i < 0) return null;
  a.setSelectionRange(i + first.length, i + first.length);
  a.focus();
  return { value: a.value.slice(0, 90), at: i + first.length };
});
check('the paragraph opens again', !!mid, JSON.stringify(mid));
await win.keyboard.type(' EXTRA');
await win.waitForTimeout(600);
await win.keyboard.press('Escape');
await win.waitForTimeout(900);
const edited2 = (await annots()).filter((x) => x.type === 'replace');
const mark2 = edited2[edited2.length - 1];
check('a word typed mid-line still re-flows the paragraph (wrap kept)', !!mark2 && typeof mark2.wrap === 'number', mark2 && JSON.stringify({ wrap: mark2.wrap, text: mark2.text.slice(0, 80) }));
await win.screenshot({ path: '/downloads/audit-4b-middle-reflow.png' });

console.log(errors.length ? `\npage errors: ${errors.join(' | ')}` : '\nno page errors');
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
await app.close();
process.exit(failures ? 1 : 0);
