// SPDX-License-Identifier: GPL-3.0-or-later
// Light leaves a photo's own pixels alone.
//
// Light's line in the Compress window says photos are left exactly as they
// are, however they were stored. It was not true: any photo bigger than 3000
// pixels on its long side, and any lossless picture over about 2.2 megapixels
// (a PNG in a Word export, a camera's own file), was re-encoded as a JPEG at
// quality 85 - a whole file's worth of damage nobody asked for. photo.pdf
// holds two identical 2800x1900 JPEGs, so the honest answer at Light is: the
// same pixels twice over, and the file half the size because the duplicate
// copy is folded away.
//
//   node scripts/build.mjs && xvfb-run -a node tests/compress-light-photo.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

/** Every image the file stores, as the bytes it stores them in. */
async function images(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const out = [];
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (obj.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') continue;
    const dict = obj.dict;
    out.push({
      bytes: Buffer.from(obj.contents),
      width: dict.get(PDFName.of('Width'))?.toString(),
      height: dict.get(PDFName.of('Height'))?.toString(),
      filter: dict.get(PDFName.of('Filter'))?.toString() ?? 'none',
    });
  }
  return out;
}

const fixture = path.join(root, 'tests/fixtures/photo.pdf');
const before = fs.readFileSync(fixture);
const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-light-')) },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 20000 });

// the same call the Compress window makes, on the same bytes
const result = await win.evaluate(async (b64) => {
  const input = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const core = await window.__inkleaf.core();
  const out = await core.compress(input, 'light');
  let binary = '';
  for (let i = 0; i < out.pdf.length; i += 0x8000) binary += String.fromCharCode(...out.pdf.subarray(i, i + 0x8000));
  return { pdf: btoa(binary), report: out.report, bytes: out.pdf.length };
}, before.toString('base64'));

const after = Buffer.from(result.pdf, 'base64');
const was = await images(before);
const is = await images(after);

console.log(`  photo.pdf: ${result.report.before} -> ${result.report.after} bytes, ${was.length} pictures in, ${is.length} out`);
check('the file is smaller', after.length < before.length, `${before.length} -> ${after.length}`);
check('no picture is re-encoded', result.report.imagesShrunk === 0, JSON.stringify(result.report));
check('the picture keeps its own bytes, pixel for pixel', is.length > 0 && is.every((image) => was.some((same) => Buffer.compare(same.bytes, image.bytes) === 0)), `${was.map((i) => `${i.width}x${i.height} ${i.filter} ${i.bytes.length}`).join(' | ')}  ->  ${is.map((i) => `${i.width}x${i.height} ${i.filter} ${i.bytes.length}`).join(' | ')}`);
check('it is still the same JPEG, not a re-encode of one', is.every((image) => was.some((same) => same.filter === image.filter)), is.map((i) => i.filter).join(', '));
check('both pages are still there', (await PDFDocument.load(after)).getPageCount() === (await PDFDocument.load(before)).getPageCount(), '');
check('the picture keeps its size on the page', was[0].width === is[0].width && was[0].height === is[0].height, `${was[0].width}x${was[0].height} -> ${is[0]?.width}x${is[0]?.height}`);
check('the saving came from folding the duplicate copy', result.report.duplicatesMerged >= 1, JSON.stringify(result.report));

await closeApp(app);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
