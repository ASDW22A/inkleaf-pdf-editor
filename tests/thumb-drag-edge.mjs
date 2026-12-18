// SPDX-License-Identifier: GPL-3.0-or-later
// Dragging a page thumbnail to the bottom of the strip, holding at the edge so
// the strip scrolls by itself, and letting go there. Drives the real app with
// the real mouse on a 240-page document.
//
//   node tests/thumb-drag-edge.mjs [file.pdf]
//   (on Linux without a display: xvfb-run -a node tests/thumb-drag-edge.mjs)
//
// Needs a long PDF: pass one in, or INKLEAF_LONG_PDF.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] ?? process.env.INKLEAF_LONG_PDF;
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-drag-'));
const shots = process.env.INKLEAF_SHOTS ?? out;
fs.mkdirSync(shots, { recursive: true });

let failures = 0;
function check(label, ok, extra = '') {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
}

if (!file || !fs.existsSync(file)) {
  console.log('thumb-drag-edge: give it a long PDF (argument or INKLEAF_LONG_PDF).');
  process.exit(0);
}

const profile = fs.mkdtempSync(path.join(out, 'profile-'));
const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.autosave);
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => {
  if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon');
});
await win.waitForFunction(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  const first = doc && viewer.views.get(doc.pages[0].id);
  return !!first?.renderedKey;
}, null, { timeout: 25000 });
await win.waitForTimeout(800);

const pages = await win.evaluate(() => window.__inkleaf.getDoc().pages.length);
const firstId = await win.evaluate(() => window.__inkleaf.getDoc().pages[0].id);
const saveState = () => win.evaluate(() => document.querySelector('#save-state').textContent.trim());
console.log(`\nDragging page 1 to the bottom edge of the strip (${pages} pages)`);

const strip = await win.evaluate(() => {
  const list = document.querySelector('#thumbs');
  const box = list.parentElement.getBoundingClientRect();
  return { top: box.top, bottom: box.bottom, left: box.left, width: box.width };
});
const thumb = await win.evaluate(() => {
  const el = document.querySelectorAll('.thumb')[0];
  const r = el.querySelector('.thumb-frame').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});

await win.mouse.move(thumb.x, thumb.y);
await win.mouse.down();
await win.mouse.move(thumb.x + 4, thumb.y + 12, { steps: 4 });
// down to the edge and hold there, without moving again
await win.mouse.move(strip.left + strip.width / 2, strip.bottom - 6, { steps: 12 });
const scrolledFrom = await win.evaluate(() => document.querySelector('#thumbs').parentElement.scrollTop);
await win.waitForTimeout(2500);
const scrolledTo = await win.evaluate(() => document.querySelector('#thumbs').parentElement.scrollTop);
const during = await win.evaluate(() => ({
  indicatorBefore: document.querySelectorAll('#thumbs > *').length,
  current: window.__inkleaf.getDoc().pages.findIndex((p) => p.id === window.__inkleaf.viewer.currentPageId) + 1,
}));
await win.screenshot({ path: path.join(shots, 'drag-held.png') });
await win.mouse.up();
await win.waitForTimeout(700);
await win.screenshot({ path: path.join(shots, 'drag-dropped.png') });

const after = await win.evaluate((id) => {
  const doc = window.__inkleaf.getDoc();
  return {
    index: doc.pages.findIndex((p) => p.id === id),
    total: doc.pages.length,
    dirty: doc.dirty,
    status: document.querySelector('#save-state').textContent.trim(),
  };
}, firstId);

check('the strip scrolled while the pointer was held at the edge', scrolledTo > scrolledFrom + 100, `${scrolledFrom} → ${scrolledTo}`);
check('the page moved on release', after.index > 0, `page 1 is now at index ${after.index + 1} of ${after.total}`);
check('the page moved a long way, to where the strip had scrolled', after.index >= 8, `index ${after.index + 1}`);
check('the document is marked changed', after.dirty === true, `dirty ${after.dirty}, status "${after.status}"`);
check('the status no longer says Saved', after.status !== 'Saved' && after.status.length > 0, `status "${after.status}"`);
check('the page count is unchanged', after.total === pages, `${pages} → ${after.total}`);
check('no errors in the console', errors.length === 0, errors.join(' | '));

// a short drag inside the strip still lands where the pointer is
const near = await win.evaluate(() => {
  // the first thumbnail the strip is showing
  const box = document.querySelector('#thumbs').parentElement.getBoundingClientRect();
  const el = [...document.querySelectorAll('.thumb')].find((t) => {
    const r = t.getBoundingClientRect();
    return r.top > box.top + 40 && r.bottom < box.bottom - 40;
  });
  const r = el.querySelector('.thumb-frame').getBoundingClientRect();
  const id = el.dataset.pageId;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, id, from: window.__inkleaf.getDoc().pages.findIndex((p) => p.id === id) };
});
await win.mouse.move(near.x, near.y);
await win.mouse.down();
await win.mouse.move(near.x + 3, near.y + 40, { steps: 5 });
await win.mouse.move(near.x + 3, near.y + 330, { steps: 12 });
await win.waitForTimeout(200);
await win.mouse.up();
await win.waitForTimeout(600);
const short = await win.evaluate((id) => window.__inkleaf.getDoc().pages.findIndex((p) => p.id === id), near.id);
check('a short drag lands where the pointer is', short > near.from && short - near.from <= 5, `${near.from + 1} → ${short + 1}`);

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
await win.waitForTimeout(300);
await app.close();
process.exit(failures ? 1 : 0);
