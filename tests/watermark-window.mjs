// SPDX-License-Identifier: GPL-3.0-or-later
// What the Add Watermark window looks like and does, in Arabic: a text
// watermark, a picture watermark, and the preview on a later page of a
// six-page document. Not an assertion suite only — it keeps the pictures, so
// a window that fits English but clips Arabic cannot pass unseen.
//
//   node scripts/build.mjs && xvfb-run -a node tests/watermark-window.mjs

import { execFileSync, spawnSync } from 'node:child_process';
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
  // the fixture is made, not stored: it is two files in /tmp, and a fresh CI
  // runner starts with neither of them
  const made = spawnSync('python3', [path.join(root, 'tests/fixtures/make-watermark-fixture.py')], { encoding: 'utf8' });
  if (made.status !== 0 || !fs.existsSync(FIXTURE) || !fs.existsSync(LOGO)) {
    console.error('Could not make the watermark fixture (tests/fixtures/make-watermark-fixture.py needs reportlab and Pillow):');
    console.error(made.stderr || made.stdout || '');
    process.exit(1);
  }
}

// the stills this test keeps: /downloads on this machine, a temp folder on a
// runner, which has no /downloads and failed on its first CI run because of it
const SHOTS = process.env.INKLEAF_SHOTS ?? path.join(os.tmpdir(), 'inkleaf-watermark-shots');
fs.mkdirSync(SHOTS, { recursive: true });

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
await win.screenshot({ path: path.join(SHOTS, 'watermark-text-arabic.png') });

// --- 2. the preview on a later page -----------------------------------------
for (let i = 0; i < 3; i++) {
  await win.click('.wm-preview-nav button:last-of-type');
  await win.waitForTimeout(350);
}
const counter = await win.textContent('.wm-page-count');
check('the preview pages through the document', /٤|4/.test(counter ?? ''), String(counter));
await win.waitForTimeout(500);
await win.screenshot({ path: path.join(SHOTS, 'watermark-preview-page-4.png') });

// --- 3. a picture watermark --------------------------------------------------
await win.click('.wm-controls .check.strong:nth-of-type(2) input, .wm-file ~ *, .wm-file button');
await win.setInputFiles('.file-picker', LOGO);
await win.waitForTimeout(1400);
await win.screenshot({ path: path.join(SHOTS, 'watermark-picture.png') });
const chosen = await win.textContent('.wm-file .file-name');
check('the picture is named in the window', /wm-logo\.png/.test(chosen ?? ''), String(chosen));

// --- 4. Arabic-Indic digits are accepted in the page range -------------------
// The control's own field takes the range as text, so ٢-٥ is pages 2 to 5. This
// used to click at selectors that do not exist and assert true, which proved
// nothing; it reads the control's own summary now.
await win.evaluate(() => {
  document.querySelector('.page-range input[value="range"]')?.click();
  const field = document.querySelector('.page-range-field');
  if (field) {
    field.value = '٢-٥';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
await win.waitForTimeout(600);
const rangeRead = await win.evaluate(() => ({
  summary: document.querySelector('.page-range-summary')?.textContent ?? '',
  error: document.querySelector('.page-range-error')?.textContent ?? '',
}));
console.log('  range:', JSON.stringify(rangeRead));
check(
  'Arabic-Indic digits are read as page numbers',
  (/2\s*-\s*5/.test(rangeRead.summary) || /٢\s*-\s*٥/.test(rangeRead.summary)) && !rangeRead.error.trim(),
  JSON.stringify(rangeRead),
);
await win.screenshot({ path: path.join(SHOTS, 'watermark-range-arabic.png') });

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

await win.screenshot({ path: path.join(SHOTS, 'watermark-applied.png') });

// --- 6. a signature as the watermark ----------------------------------------
// A signature he already has, in the window's own storage: one stroke, clear
// around it, the shape savedSignatures() reads. The mark it makes is a picture,
// so the saved file is where this is proved: pages 1 and 2 carry it, page 3 does
// not, and page 6 keeps the picture the fixture already had.
const SIGNATURE = await win.evaluate(() => {
  const c = document.createElement('canvas');
  c.width = 120; c.height = 48;
  const x = c.getContext('2d');
  x.strokeStyle = '#1d3f91'; x.lineWidth = 5; x.lineCap = 'round';
  x.beginPath();
  x.moveTo(8, 34); x.bezierCurveTo(30, 6, 46, 44, 66, 20); x.bezierCurveTo(80, 6, 96, 40, 112, 18);
  x.stroke();
  return c.toDataURL('image/png');
});
await win.evaluate((dataUrl) => localStorage.setItem('inkleaf.signatures.v1', JSON.stringify([dataUrl])), SIGNATURE);

await openWindow('watermark');
await win.click('.wm-signature-choice input');
await win.click('.wm-signature .btn');
await win.waitForSelector('.sig-dialog', { timeout: 10000 });
await win.click('.sig-saved-item');
await win.waitForTimeout(600);
// the tile answers the picker itself; if it did not, answer it here
if (await win.evaluate(() => !!document.querySelector('.sig-dialog'))) {
  await win.evaluate(() => {
    const dialogs = document.querySelectorAll('.modal');
    dialogs[dialogs.length - 1]?.querySelector('.btn-primary')?.click();
  });
  await win.waitForSelector('.sig-dialog', { state: 'detached', timeout: 8000 });
}
await win.waitForTimeout(1200);

const sigName = await win.textContent('.wm-signature .file-name');
check('the signature is named in the window', (sigName ?? '').trim() === 'توقيع', String(sigName));

const scales = await win.evaluate(() => ({
  boxes: [...document.querySelectorAll('.wm-scale input[type="checkbox"]')].map((b) => b.checked),
  numbers: [...document.querySelectorAll('.wm-scale input[type="number"]')].map((n) => n.value),
}));
check(
  'a signature starts at natural size, not half the page',
  scales.boxes[0] === false && scales.boxes[1] === true && scales.numbers[1] === '100',
  JSON.stringify(scales),
);

// pages 1 to 2 only, so the page without it proves the range was read
await win.evaluate(() => {
  document.querySelector('.page-range input[value="range"]')?.click();
  const field = document.querySelector('.page-range-field');
  if (field) {
    field.value = '1-2';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
await win.waitForTimeout(600);
const sigRange = await win.evaluate(() => document.querySelector('.page-range-summary')?.textContent ?? '');
check('the signature is asked for on pages 1 to 2', /1\s*-\s*2/.test(sigRange), JSON.stringify(sigRange));

// the opacity and the turn are the words watermark's own controls: a signature
// has to answer them too, and the saved page is where that is proved
await win.evaluate(() => {
  const turn = [...document.querySelectorAll('.wm-controls input[type="number"]')].find((i) => i.value === '0');
  if (turn) { turn.value = '45'; turn.dispatchEvent(new Event('input', { bubbles: true })); }
  const seeThrough = document.querySelector('.wm-opacity');
  seeThrough.value = '35';
  seeThrough.dispatchEvent(new Event('input', { bubbles: true }));
});
await win.waitForTimeout(700);
await win.waitForTimeout(900);
// the picture is the proof: the source chosen, the size, and the mark on the page
await win.screenshot({ path: path.join(SHOTS, 'watermark-signature-ar.png') });
await win.click('.modal-actions .btn-primary');
await win.waitForTimeout(1500);

const sigDecor = await win.evaluate(() => JSON.parse(JSON.stringify(window.__inkleaf.getDoc().decor)));
console.log('  signature decor:', JSON.stringify({
  picture: sigDecor.watermark?.picture?.name ?? null,
  scaleMode: sigDecor.watermark?.scaleMode,
  scale: sigDecor.watermark?.scale,
  rotation: sigDecor.watermark?.rotation,
  opacity: sigDecor.watermark?.opacity,
  range: sigDecor.watermark?.range,
}));
check('the signature keeps the opacity and the turn it was given', sigDecor.watermark?.opacity === 0.35 && sigDecor.watermark?.rotation === 45, JSON.stringify({ opacity: sigDecor.watermark?.opacity, rotation: sigDecor.watermark?.rotation }));
check('the document holds the signature as its mark', !!sigDecor.watermark?.picture?.asset, JSON.stringify(sigDecor.watermark ?? null));

const sigBytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const sigFile = '/tmp/wm-signature.pdf';
fs.writeFileSync(sigFile, Buffer.from(sigBytes));
const listed = execFileSync('pdfimages', ['-list', sigFile], { encoding: 'utf8' });
const images = {};
for (const line of listed.split('\n')) {
  const m = line.match(/^\s*(\d+)\s+\d+\s+(image|smask)\s/);
  if (!m || m[2] !== 'image') continue;
  images[m[1]] = (images[m[1]] ?? 0) + 1;
}
check('the saved file has the signature on page 1', images['1'] === 1, JSON.stringify(images));
check('and on page 2', images['2'] === 1, JSON.stringify(images));
check('and not on page 3', !images['3'], JSON.stringify(images));
check('and page 6 keeps the picture it already had', images['6'] === 1, JSON.stringify(images));

// the picture's opacity, read back out of the saved page: the file has to hold
// the graphics state, not only the window's slider
const { PDFDocument, PDFName, PDFDict, PDFNumber } = await import('pdf-lib');
const savedDoc = await PDFDocument.load(fs.readFileSync(sigFile));
const alphas = savedDoc.getPages().map((page) => {
  const state = page.node.Resources()?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  const found = [];
  if (state) for (const [, ref] of state.entries()) {
    const ca = savedDoc.context.lookup(ref, PDFDict)?.lookupMaybe(PDFName.of('ca'), PDFNumber);
    if (ca) found.push(Number(ca.asNumber().toFixed(2)));
  }
  return found;
});
check('the saved page draws the signature watermark see-through, at 35%', alphas[0].includes(0.35) && alphas[1].includes(0.35), JSON.stringify(alphas));
check('and a page it does not mark has no such state', !alphas[2].includes(0.35), JSON.stringify(alphas));

// the document carries marks this test never saved, so the window would ask
// before closing, and CI waits out the whole step for a close that never comes.
// Marked saved, and the close is not waited on past a few seconds.
await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); }).catch(() => {});
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
