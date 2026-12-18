// SPDX-License-Identifier: GPL-3.0-or-later
// Writes tests/fixtures/arabic-fold.pdf: one Arabic line whose text layer says
// what it shows (إيجار with U+0625, شقة with U+0634), an English line, and a
// drawing, so a save can be compared with the file it started from.
//
//   node tests/fixtures-src/arabic-fold.mjs

import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const ARABIC = 'عقد إيجار شقة سكنية';
export const ENGLISH = 'Rent for the flat 2026';

export async function arabicFold() {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  // DejaVu Sans covers Arabic, and its text layer is written from the code
  // points of the letters drawn, so the fixture reads back as it was written
  const font = await pdf.embedFont(fs.readFileSync(path.join(root, 'src/renderer/assets/fonts/DejaVuSans.ttf')), { subset: true });
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const ink = rgb(0.1, 0.1, 0.1);
  page.drawText(ARABIC, { x: 80, y: 700, size: 14, font, color: ink });
  page.drawText(ENGLISH, { x: 80, y: 660, size: 14, font: helvetica, color: ink });
  // a filled rectangle and a rule: what a save must leave alone
  page.drawRectangle({ x: 80, y: 540, width: 200, height: 40, color: rgb(0.2, 0.4, 0.9) });
  page.drawLine({ start: { x: 80, y: 520 }, end: { x: 300, y: 520 }, thickness: 2, color: rgb(0.8, 0.1, 0.1) });
  return pdf.save();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const out = path.join(root, 'tests/fixtures/arabic-fold.pdf');
  fs.writeFileSync(out, await arabicFold());
  console.log(`wrote ${path.relative(root, out)}`);
}
