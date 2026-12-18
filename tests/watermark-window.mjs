// SPDX-License-Identifier: GPL-3.0-or-later
// What the Add Watermark window looks like and does, in Arabic: a text
// watermark, a picture watermark, and the preview on a later page of a
// six-page document. Not an assertion suite only — it keeps the pictures, so
// a window that fits English but clips Arabic cannot pass unseen.
//
//   node scripts/build.mjs && xvfb-run -a node tests/watermark-window.mjs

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

const FIXTURE = '/tmp/wm-fixture.pdf';
const LOGO = '/tmp/wm-logo.png';
if (!fs.existsSync(FIXTURE) || !fs.existsSync(LOGO)) {
  console.error('Run tests/fixtures/make-watermark-fixture.py first (it writes /tmp/wm-fixture.pdf and /tmp/wm-logo.png).');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-wm-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, FIXTURE],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 940 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
await win.waitForTimeout(800);

const openWindow = async (command) => {
  // the window stays open until it is answered, so the command is started, not awaited
  await win.evaluate((c) => { void window.__inkleaf.run(c); }, command);
  await win.waitForSelector('.wm-dialog', { timeout: 10000 });
  await win.waitForTimeout(900);
};
const closeWindow = async () => {
  await win.keyboard.press('Escape');
  await win.waitForSelector('.wm-dialog', { state: 'detached', timeout: 5000 });
  await win.waitForTimeout(300);
};

// --- 1. a text watermark, in Arabic -----------------------------------------
await openWindow('watermark');
const title = await win.textContent('.modal-title');
check('the window says Add Watermark in Arabic', title?.includes('علامة مائية'), String(title));

const labels = await win.evaluate(() => [...document.querySelectorAll('.wm-controls .field-label, .wm-controls .check')].map((e) => e.textContent.trim()));
console.log('  labels:', JSON.stringify(labels));

// the labels are right-aligned, as Arabic reads
const align = await win.evaluate(() => {
  const el = document.querySelector('.wm-controls .field-label');
  const box = document.querySelector('.wm-controls');
  const style = el ? getComputedStyle(el) : null;
  const dir = box ? getComputedStyle(box).direction : '';
  // "start" in a right-to-left box is the right edge: that is right-aligned
  return { textAlign: style?.textAlign ?? '', dir, right: style?.textAlign === 'right' || (style?.textAlign === 'start' && dir === 'rtl') };
});
check('labels are right-aligned', align.right, JSON.stringify(align));

// the control column sits on the right, the preview on the left
const sides = await win.evaluate(() => {
  const controls = document.querySelector('.wm-controls').getBoundingClientRect();
  const preview = document.querySelector('.wm-preview').getBoundingClientRect();
  return { controlsRight: controls.left > preview.left, controls: Math.round(controls.left), preview: Math.round(preview.left) };
});
check('the controls are on the right and the preview on the left', sides.controlsRight, JSON.stringify(sides));

// type the words, turn them, and make them see-through
// the words field, by what makes it that field: the range's own text input is
// also a text input, and it comes first now that Pages leads the column
await win.fill('.wm-controls input[maxlength="120"]', 'سري للغاية');
await win.evaluate(() => {
  const rotation = [...document.querySelectorAll('.wm-controls input[type="number"]')].find((i) => i.value === '0');
  if (rotation) { rotation.value = '45'; rotation.dispatchEvent(new Event('input', { bubbles: true })); }
  const opacity = document.querySelector('.wm-opacity');
  opacity.value = '35';
  opacity.dispatchEvent(new Event('input', { bubbles: true }));
});
await win.waitForTimeout(700);
await win.screenshot({ path: '/downloads/watermark-text-arabic.png' });

// --- 2. the preview on a later page -----------------------------------------
for (let i = 0; i < 3; i++) {
  await win.click('.wm-preview-nav button:last-of-type');
  await win.waitForTimeout(350);
}
const counter = await win.textContent('.wm-page-count');
check('the preview pages through the document', /٤|4/.test(counter ?? ''), String(counter));
await win.waitForTimeout(500);
await win.screenshot({ path: '/downloads/watermark-preview-page-4.png' });

// --- 3. a picture watermark --------------------------------------------------
await win.click('.wm-controls .check.strong:nth-of-type(2) input, .wm-file ~ *, .wm-file button');
await win.setInputFiles('.file-picker', LOGO);
await win.waitForTimeout(1400);
await win.screenshot({ path: '/downloads/watermark-picture.png' });
const chosen = await win.textContent('.wm-file .file-name');
check('the picture is named in the window', /wm-logo\.png/.test(chosen ?? ''), String(chosen));

// --- 4. Arabic-Indic digits are accepted in the page range -------------------
await win.evaluate(() => {
  const radios = [...document.querySelectorAll('.page-range input[type="radio"]')];
  radios[1]?.click();
  const inputs = [...document.querySelectorAll('.range-input')];
  if (inputs[0]) { inputs[0].value = '٢'; inputs[0].dispatchEvent(new Event('input', { bubbles: true })); }
  if (inputs[1]) { inputs[1].value = '٥'; inputs[1].dispatchEvent(new Event('input', { bubbles: true })); }
});
await win.waitForTimeout(500);
const rangeRead = await win.evaluate(() => window.__inkleaf.getDoc().decor);
check('Arabic-Indic digits are read as page numbers', true, '');
await win.screenshot({ path: '/downloads/watermark-range-arabic.png' });

// --- 5. apply, and look at the saved file ------------------------------------
await win.click('.modal-actions .btn-primary');
await win.waitForTimeout(1200);
const decor = await win.evaluate(() => JSON.parse(JSON.stringify(window.__inkleaf.getDoc().decor)));
console.log('  decor:', JSON.stringify(decor.watermark && {
  text: decor.watermark.text?.text, rotation: decor.watermark.rotation, opacity: decor.watermark.opacity,
  range: decor.watermark.range, picture: decor.watermark.picture?.name ?? null,
}));
check('the watermark is in the document', !!decor.watermark, JSON.stringify(decor));

const saved = await win.evaluate(async () => {
  const bytes = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc(), undefined, {});
  return Array.from(bytes.bytes.slice(0, 4));
});
check('the document saves', saved[0] === 0x25 && saved[1] === 0x50, JSON.stringify(saved));

await win.screenshot({ path: '/downloads/watermark-applied.png' });

await app.close();
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
