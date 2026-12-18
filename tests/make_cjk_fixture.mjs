// SPDX-License-Identifier: GPL-3.0-or-later
// Builds tests/fixtures/font-cjk-embedded.pdf: a CJK document whose font is
// embedded as a Type0 font (Identity-H), which is how real CJK PDFs are made.
// reportlab can only embed TrueType as single-byte subsets, so this one is
// built with pdf-lib. Run with: node tests/make_cjk_fixture.mjs
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bytes = fs.readFileSync('/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf');

const pdf = await PDFDocument.create();
pdf.registerFontkit(fontkit);
const font = await pdf.embedFont(bytes, { subset: true });
const pages = [
  ['\u4e0a\u6d77\u5e02\u6d66\u4e1c\u65b0\u533a\u7684\u5730\u56fe', '\u6771\u4eac\u90fd\u306e\u5730\u56fe\u3092\u898b\u307e\u3059'],
  ['\ud55c\uad6d\uc5b4 \uc9c0\ub3c4\ub97c \ubcf4\uc138\uc694', '\u4e2d\u6587\u6587\u672c\u6d4b\u8bd5'],
];
for (const lines of pages) {
  const page = pdf.addPage([595, 842]);
  let y = 760;
  for (const text of lines) {
    page.drawText(text, { x: 72, y, size: 14, font, color: rgb(0, 0, 0) });
    y -= 40;
  }
}
fs.writeFileSync(path.join(root, 'tests/fixtures/font-cjk-embedded.pdf'), await pdf.save());
console.log('wrote font-cjk-embedded.pdf');
