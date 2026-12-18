// SPDX-License-Identifier: GPL-3.0-or-later
// The pages the crop window is tested on: a portrait page, a landscape one, a
// small one, a turned one, one carrying ArtBox/TrimBox/BleedBox, and one that
// already has a CropBox. Between them they cover the four box types, mixed
// orientations and a page that isn't the same size as its neighbours.
//
//   node tests/fixtures-src/crop-pages.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'fixtures', 'mixed.pdf');

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
const arabic = await pdf.embedFont(StandardFonts.Helvetica); // only Latin here; the point is the boxes

/** A page with a title, a paragraph block and a footer, so "white margins" has something to find. */
function fill(page, title, width, height) {
  const draw = (text, x, y, size = 12) => page.drawText(text, { x, y, size, font, color: rgb(0.08, 0.12, 0.1) });
  draw(title, 60, height - 80, 18);
  for (let i = 0; i < 6; i++) draw(`Line ${i + 1} of body text on this page.`, 60, height - 120 - i * 20);
  draw('footer', width / 2 - 18, 48, 9);
}

const sizes = [
  ['Portrait A4', 595.28, 841.89, {}],
  ['Landscape A4', 841.89, 595.28, {}],
  ['Small A5', 419.53, 595.28, {}],
  ['Turned 90', 595.28, 841.89, { rotate: 90 }],
];

for (const [title, width, height, extra] of sizes) {
  const page = pdf.addPage([width, height]);
  fill(page, title, width, height);
  if (extra.rotate) page.setRotation({ type: 'degrees', angle: extra.rotate });
}

// a page whose printer boxes are all set, smaller than the paper
{
  const page = pdf.addPage([595.28, 841.89]);
  fill(page, 'With printer boxes', 595.28, 841.89);
  page.node.set(PDFName.of('MediaBox'), pdf.context.obj([0, 0, 595.28, 841.89]));
  page.node.set(PDFName.of('CropBox'), pdf.context.obj([20, 30, 575.28, 811.89]));
  page.node.set(PDFName.of('TrimBox'), pdf.context.obj([36, 46, 559.28, 795.89]));
  page.node.set(PDFName.of('BleedBox'), pdf.context.obj([28, 38, 567.28, 803.89]));
  page.node.set(PDFName.of('ArtBox'), pdf.context.obj([50, 60, 545.28, 781.89]));
}

// a page already cropped in the file
{
  const page = pdf.addPage([595.28, 841.89]);
  fill(page, 'Already cropped', 595.28, 841.89);
  page.node.set(PDFName.of('CropBox'), pdf.context.obj([72, 72, 523.28, 769.89]));
}

fs.writeFileSync(out, await pdf.save());
console.log(`wrote ${path.relative(process.cwd(), out)}`);
