// SPDX-License-Identifier: GPL-3.0-or-later
// Set Page Dimensions, in Arabic: the box and the margin fields moving each
// other, the units, the page size, the four boxes, the range with its preview
// strip, and the crop landing on a range of pages of different shapes.
//
//   node scripts/build.mjs && xvfb-run -a node tests/crop-window.mjs
//
// The Arabic expected here is written out, not looked up: a string that falls
// back to English fails rather than passes.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-crop-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/mixed.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.waitForTimeout(600);

const frame = () => win.evaluate(() => {
  const r = document.querySelector('.crop-frame').getBoundingClientRect();
  return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) };
});
const field = (label) => win.getByLabel(label, { exact: true });
const settle = () => win.waitForTimeout(220);

// --- the window opens --------------------------------------------------------
await win.evaluate(() => { void window.__inkleaf.run('crop'); });
await win.waitForSelector('.crop-window', { timeout: 10000 });
await win.waitForFunction(() => document.querySelectorAll('.crop-thumb canvas').length >= 6, null, { timeout: 15000 });
await settle();

const title = await win.textContent('.modal-title');
check('the window is Foxit’s, in Arabic', title === 'تعيين أبعاد الصفحة', title);

// rule 6: every numeric field is an LTR run, whatever the interface language
const ltr = await win.evaluate(() => [...document.querySelectorAll('.crop-num')]
  .every((i) => i.getAttribute('dir') === 'ltr' && i.style.direction !== 'rtl'));
check('every number field is an LTR run', ltr);

// nothing English left in the chrome, bar the PDF's own box names and paper sizes
const latin = await win.evaluate(() => {
  const allowed = new Set(['CropBox', 'ArtBox', 'TrimBox', 'BleedBox', 'A3', 'A4', 'A5', 'Letter', 'Legal', 'Tabloid']);
  const text = `${document.querySelector('.crop-controls').innerText} ${document.querySelector('.crop-preview').innerText}`;
  return (text.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []).filter((w) => !allowed.has(w));
});
check('the chrome is Arabic throughout', latin.length === 0, latin.join(' '));

// the preview is a page, with the crop box on it, and the strip behind it
const strip = await win.evaluate(() => document.querySelectorAll('.crop-thumb').length);
check('the range has a preview of every page', strip === 6, String(strip));

// --- the box and the fields are two views of one number -----------------------
const before = await frame();
// typed in Arabic-Indic digits (rule 8): ١٠ mm
await field('أعلى').fill('١٠');
await field('أعلى').blur();
await settle();
const after = await frame();
check('typing a margin moves the box', after.top > before.top + 8, `${before.top} → ${after.top}`);
check('and the box keeps the page’s other edges', (await field('أسفل').inputValue()) === '0', await field('أسفل').inputValue());
check('the top margin reads back in the unit', (await field('أعلى').inputValue()) === '10', await field('أعلى').inputValue());

// dragging a grip writes the number back
const grip = await win.evaluate(() => {
  const r = document.querySelector('.crop-grip-s').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await win.mouse.move(grip.x, grip.y);
await win.mouse.down();
await win.mouse.move(grip.x, grip.y - 70, { steps: 8 });
await settle();
await win.screenshot({ path: '/downloads/crop-dragging.png' });
await win.mouse.up();
await settle();
const bottom = Number(await field('أسفل').inputValue());
check('dragging the box writes the margin back', bottom > 5, String(bottom));
const shrunk = await frame();
check('and the box on screen followed', shrunk.h < before.h - 20, `${before.h} → ${shrunk.h}`);

// --- units, and the page size that follows the box ---------------------------
await win.getByLabel('الوحدات', { exact: true }).selectOption('in');
await settle();
const inches = Number(await field('أعلى').inputValue());
check('the units change every field at once', Math.abs(inches - 10 / 25.4) < 0.02, String(inches));
const width = await win.evaluate(() => [...document.querySelectorAll('.crop-field')]
  .find((f) => f.textContent.includes('العرض'))?.querySelector('input').value);
check('the page size is the box, in the same unit', Number(width) > 7 && Number(width) < 9, String(width));
await win.getByLabel('الوحدات', { exact: true }).selectOption('mm');
await settle();

// rule 4: the tab order follows the mirrored visual order, right to left
await win.getByLabel('الصندوق الذي تُقاس منه الهوامش', { exact: true }).focus();
const order = [];
for (let i = 0; i < 5; i++) {
  await win.keyboard.press('Tab');
  order.push(await win.evaluate(() => {
    const el = document.activeElement;
    return el?.getAttribute('aria-label') ?? el?.closest('label')?.textContent?.trim() ?? el?.className ?? '';
  }));
}
check('tab goes through the margins right to left, top to bottom',
  order.join('|') === 'إظهار كل الصناديق|أعلى|أسفل|اليسار|اليمين', order.join('|'));

// --- constrain proportions ---------------------------------------------------
await win.getByLabel('حفظ النسب').check();
const square = await frame();
const east = await win.evaluate(() => {
  const r = document.querySelector('.crop-grip-e').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await win.mouse.move(east.x, east.y);
await win.mouse.down();
await win.mouse.move(east.x - 40, east.y, { steps: 6 });
await win.mouse.up();
await settle();
const kept = await frame();
const ratio = (r) => r.w / r.h;
check('Constrain Proportions keeps the shape', Math.abs(ratio(kept) - ratio(square)) < 0.02, `${ratio(square).toFixed(3)} → ${ratio(kept).toFixed(3)}`);
await win.getByLabel('حفظ النسب').uncheck();

// --- the four boxes ----------------------------------------------------------
const boxesOff = await win.evaluate(() => document.querySelectorAll('.crop-boxes rect').length);
await win.getByLabel('إظهار كل الصناديق').check();
// page 5 carries CropBox, ArtBox, TrimBox and BleedBox
await win.evaluate(() => document.querySelector('.crop-thumb[data-page="5"]').click());
await settle();
const boxesOn = await win.evaluate(() => [...document.querySelectorAll('.crop-boxes rect')].map((r) => r.getAttribute('stroke')));
check('Show All Boxes draws all four, in Foxit’s colours',
  boxesOff === 0 && boxesOn.length === 4 && boxesOn.join(' ') === '#1d3f91 #1f8a5b #c4314b #14201b', `${boxesOff} → ${boxesOn.join(' ')}`);

// --- white margins -----------------------------------------------------------
await win.getByLabel('إزالة الهوامش البيضاء').check();
await win.evaluate(() => document.querySelector('.crop-thumb[data-page="1"]').click());
await settle();
const white = Number(await field('أعلى').inputValue());
check('Remove White Margins crops to the artwork', white > 5, String(white));
await win.getByLabel('إزالة الهوامش البيضاء').uncheck();
await settle();

// --- the range, with a subset ------------------------------------------------
await win.getByLabel('من صفحة إلى صفحة').check();
await field('الصفحة الأولى').fill('2');
await field('الصفحة الأخيرة').fill('3');
await field('الصفحة الأخيرة').blur();
await win.getByLabel('أي الصفحات', { exact: true }).selectOption('landscape');
await settle();
const counter = await win.evaluate(() => document.querySelector('.crop-counter').innerText.replace(/\s+/g, ' ').trim());
check('the range and its subset pick the landscape page', counter === 'صفحة 1 من 1', counter);
await win.screenshot({ path: '/downloads/crop-range.png' });

// --- a crop for every page in the range --------------------------------------
await win.getByLabel('كل الصفحات').check();
await win.getByLabel('أي الصفحات', { exact: true }).selectOption('all');
await settle();
for (const side of ['أعلى', 'أسفل', 'اليسار', 'اليمين']) {
  await field(side).fill('15');
  await field(side).blur();
  await settle();
}
await win.screenshot({ path: '/downloads/crop-window-range.png' });
await win.getByRole('button', { name: 'تطبيق' }).click();
await win.waitForSelector('.crop-window', { state: 'detached', timeout: 5000 });
await win.waitForTimeout(1200);

const crops = await win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => (p.crop ? [Math.round(p.crop.w), Math.round(p.crop.h)] : null)));
check('every page in the range is cropped, each from its own edges',
  crops.length === 6 && crops.every((c) => c && c[0] > 0 && c[1] > 0), JSON.stringify(crops));
// the landscape page keeps its landscape shape; the A5 page is narrower
check('mixed orientations keep their own proportions',
  crops[1][0] > crops[1][1] && crops[0][0] < crops[0][1] && crops[2][0] < crops[0][0],
  JSON.stringify(crops));
// two pages at once, so the mixed shapes show side by side
await win.evaluate(() => { window.__inkleaf.viewer.setMode('spread'); window.__inkleaf.viewer.scrollToPage(window.__inkleaf.getDoc().pages[1].id, false); });
await win.waitForTimeout(1400);
await win.screenshot({ path: '/downloads/crop-applied.png' });
await win.evaluate(() => window.__inkleaf.viewer.setMode('continuous'));

// --- and a cancel changes nothing --------------------------------------------
const beforeCancel = JSON.stringify(crops);
await win.evaluate(() => { void window.__inkleaf.run('crop'); });
await win.waitForSelector('.crop-window');
await win.waitForTimeout(900);
await field('أعلى').fill('40');
await field('أعلى').blur();
await settle();
await win.getByRole('button', { name: 'إلغاء' }).click();
await win.waitForSelector('.crop-window', { state: 'detached', timeout: 5000 });
const afterCancel = await win.evaluate(() => JSON.stringify(window.__inkleaf.getDoc().pages.map((p) => (p.crop ? [Math.round(p.crop.w), Math.round(p.crop.h)] : null))));
check('Cancel leaves the pages as they were', afterCancel === beforeCancel);

// --- the other way in, as Foxit has it: drag a box on the page ----------------
await win.evaluate(() => { void window.__inkleaf.run('crop-drag'); });
await win.waitForTimeout(300);
const tool = await win.evaluate(() => document.querySelector('#viewport').dataset.tool);
check('the crop tool is there to drag with', tool === 'crop', String(tool));
const corner = await win.evaluate(() => {
  // the page actually on screen: the viewer may be scrolled past the first one
  const page = [...document.querySelectorAll('.page')]
    .map((el) => el.getBoundingClientRect())
    .find((r) => r.top >= 0 && r.bottom <= innerHeight && r.height > 200);
  const r = page ?? document.querySelector('.page').getBoundingClientRect();
  return { x: r.left + 90, y: Math.max(r.top, 0) + 90 };
});
await win.mouse.move(corner.x, corner.y);
await win.mouse.down();
await win.mouse.move(corner.x + 260, corner.y + 320, { steps: 8 });
await win.mouse.up();
await win.waitForSelector('.crop-window', { timeout: 8000 });
await win.waitForTimeout(1000);
const dragged = { top: Number(await field('أعلى').inputValue()), left: Number(await field('اليسار').inputValue()) };
check('a box dragged on the page opens the window on it', dragged.top > 5 && dragged.left > 5, JSON.stringify(dragged));
await win.getByRole('button', { name: 'إلغاء' }).click();
await win.waitForSelector('.crop-window', { state: 'detached', timeout: 5000 });

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log('Screenshots in /downloads: crop-dragging.png, crop-range.png, crop-window-range.png, crop-applied.png');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
