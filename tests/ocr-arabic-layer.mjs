// SPDX-License-Identifier: GPL-3.0-or-later
// The text layer OCR leaves on an Arabic page has to read the way the page
// does: the words the right way up, each in its place, and in reading order.
//
//   node --experimental-strip-types tests/ocr-arabic-layer.mjs
//
// The page is a picture, so it is read the way the app reads a scan: the
// picture goes to Tesseract, and what comes back is laid over the page. Two
// layers are laid: the one Tesseract writes itself, which is what the app used
// to ship and is read here to show the fault, and the one the app writes now
// (src/renderer/ocr-layer.ts). Both are read back through pdf.js with the
// rules text-finder.ts readRuns uses, because that is what the app's own Edit
// text, Find and selection see.
//
// The Arabic data comes with the app (BUILT_IN_OCR holds eng and ara).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker, OEM } from 'tesseract.js';
import { PDFDocument, degrees } from 'pdf-lib';
import { textLayerPdf } from '../src/renderer/ocr-layer.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ocr-arabic-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** The pages the app is given: a picture of a page, and what it says. */
const PAGES = [
  { name: 'one Arabic line', png: 'ocr-arabic-line.png', langs: ['ara'], lines: ['هذا نص عربي جديد'] },
  { name: 'Arabic with Latin and numbers', png: 'ocr-arabic-mixed.png', langs: ['ara', 'eng'], lines: ['تقرير PDF رقم 12 للعام 2026'] },
  { name: 'two Arabic lines', png: 'ocr-arabic-lines.png', langs: ['ara'], lines: ['المستند العربي', 'يحتاج إلى ترتيب صحيح'] },
];

/** The Arabic data and the English one, in one folder the way the app holds them. */
const langPath = path.join(work, 'lang');
fs.mkdirSync(langPath);
for (const lang of ['ara', 'eng']) {
  const pack = path.join(root, 'node_modules', '@tesseract.js-data', lang, '4.0.0_best_int', `${lang}.traineddata.gz`);
  fs.copyFileSync(pack, path.join(langPath, `${lang}.traineddata.gz`));
}

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

/** A page as the app has a scan: one picture on a page of its own. */
async function scannedPage(png) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const picture = await doc.embedPng(fs.readFileSync(path.join(root, 'tests', 'fixtures', png)));
  page.drawImage(picture, { x: 0, y: 0, width: 595, height: 842 });
  return doc;
}

/**
 * The runs on a page, read the way text-finder.ts readRuns reads them: the
 * angle comes from the matrix, so a mirrored run is a half turn.
 */
async function runs(bytes) {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, disableFontFace: true }).promise;
  const content = await (await pdf.getPage(1)).getTextContent();
  const found = [];
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const [a, b, c, d, e, f] = item.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b);
    if (!size || !item.width) continue;
    found.push({ str: item.str, x: e, y: f, width: item.width, size, angle: (Math.atan2(b, a) * 180) / Math.PI });
  }
  await pdf.cleanup();
  return found;
}

const clean = (s) => s.replace(/[\u202a-\u202e\u200e\u200f\u2066-\u2069]/g, '').trim();

/** A page's runs, one line per baseline, read from the side the line starts on. */
function byLineOf(found) {
  const byLine = new Map();
  for (const run of found) {
    const key = Math.round(run.y);
    if (!byLine.has(key)) byLine.set(key, []);
    byLine.get(key).push(run);
  }
  return byLine;
}

function linesOf(found) {
  return [...byLineOf(found).entries()].sort((l, r) => r[0] - l[0]).map(([, line]) => {
    const right = /[\u0590-\u06FF]/.test(line.map((r) => r.str).join(''));
    return [...line].sort((l, r) => (right ? r.x - l.x : l.x - r.x)).map((r) => clean(r.str)).join(' ');
  });
}

/** Tesseract's blocks, as the lines and words the layer is written from. */
function layerLines(blocks) {
  const lines = [];
  for (const block of blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const words = (line.words ?? []).map((w) => ({ text: w.text, ...w.bbox }));
        if (words.length) lines.push({ words, baseline: line.baseline?.y0 ?? line.bbox.y1 });
      }
    }
  }
  return lines;
}

/** The layer laid over the page, the way src/renderer/ocr.ts lays it. */
async function withLayer(png, layer) {
  const doc = await scannedPage(png);
  const [embedded] = await doc.embedPdf(layer, [0]);
  doc.getPage(0).drawPage(embedded, { x: 0, y: 0, width: 595, height: 842, rotate: degrees(0) });
  return doc.save();
}

const face = async (arabic) => fs.readFileSync(path.join(root, 'src', 'renderer', 'assets', 'fonts', arabic ? 'DejaVuSans.ttf' : 'DejaVuSans.ttf'));
/**
 * The faces the app itself writes a layer with (ocr.ts layerFaces): the symbol
 * face, which gives one letter one glyph, and the Arabic face for a letter it
 * has no glyph for. Which face is used matters twice over. Noto Sans Arabic
 * builds a letter from a base glyph and its pieces, and two letters can share
 * the base, so a layer written with it can say the wrong letter; and a piece
 * with no Unicode of its own comes back to pdf.js as a control character.
 */
const appFaces = {
  face: async () => fs.readFileSync(path.join(root, 'src', 'renderer', 'assets', 'fonts', 'DejaVuSans.ttf')),
  spare: async () => fs.readFileSync(path.join(root, 'node_modules', '@expo-google-fonts', 'noto-sans-arabic', '400Regular', 'NotoSansArabic_400Regular.ttf')),
};
let seenFault = false;

for (const page of PAGES) {
  console.log(`\n${page.name}: ${page.lines.map((l) => JSON.stringify(l)).join(' / ')}`);
  const png = path.join(root, 'tests', 'fixtures', page.png);
  const { width, height } = imageSize(png);
  const worker = await createWorker(page.langs, OEM.LSTM_ONLY, { langPath, cacheMethod: 'none', gzip: true });
  await worker.setParameters({ user_defined_dpi: '300' });
  try {
    // what Tesseract writes itself
    const old = await worker.recognize(png, { pdfTextOnly: true, pdfTitle: page.name }, { pdf: true, text: true });
    const oldRuns = await runs(await withLayer(page.png, Buffer.from(old.data.pdf)));
    const upsideDown = oldRuns.filter((r) => Math.abs(Math.abs(r.angle) - 180) < 1);
    seenFault ||= upsideDown.length > 0;
    console.log(`  Tesseract's own layer: ${oldRuns.length} runs, ${upsideDown.length} at 180 degrees`
      + `, reads ${JSON.stringify(linesOf(oldRuns))}`);

    // what the app writes now
    const now = await worker.recognize(png, {}, { text: true, blocks: true });
    const said = (now.data.text ?? '').split('\n').map(clean).filter(Boolean);
    const layer = await textLayerPdf({ width, height, lines: layerLines(now.data.blocks) }, { face });
    const found = await runs(await withLayer(page.png, layer));
    const read = linesOf(found);

    check('every run is the right way up', found.every((r) => Math.abs(r.angle) < 1), JSON.stringify(found.map((r) => r.angle)));
    // a line of Arabic is read from its right edge, so the words come in
    // falling x order: a line laid down the other way would rise instead
    const falling = [...byLineOf(found).values()].filter((line) => /[\u0590-\u06FF]/.test(line.map((r) => r.str).join('')))
      .every((line) => line.every((r, i) => i === 0 || r.x < line[i - 1].x));
    check('the words of a right-to-left line come in reading order', falling, JSON.stringify(found.map((r) => [r.str, Math.round(r.x)])));
    check('the layer says what was recognised, line for line', JSON.stringify(read) === JSON.stringify(said), `layer ${JSON.stringify(read)} vs text ${JSON.stringify(said)}`);
    check('the layer says what the page says', JSON.stringify(read) === JSON.stringify(page.lines), `layer ${JSON.stringify(read)} vs page ${JSON.stringify(page.lines)}`);

    // The app's own face, read the way the app reads a page: a glyph the
    // layer's map cannot name comes back as a control character, and the word
    // holding it can no longer be found, copied or replaced.
    const withAppFace = await runs(await withLayer(page.png, await textLayerPdf({ width, height, lines: layerLines(now.data.blocks) }, appFaces)));
    const junk = withAppFace.filter((r) => /[\u0000-\u001f\u007f]/.test(r.str));
    check('no glyph the layer cannot name (the app\'s own faces)', junk.length === 0, JSON.stringify(junk.map((r) => r.str)));
    const seen = withAppFace.map((r) => r.str).join(' ');
    const missing = said.join(' ').split(/\s+/).filter((w) => w && !seen.includes(w));
    check('every word it recognised can be found in the layer', missing.length === 0, JSON.stringify(missing));
  } finally {
    await worker.terminate();
  }
}

check('the fault this replaces was there to begin with: Tesseract\'s own layer came back upside down', seenFault);

console.log(`\nworked in ${work}`);
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');

/** The size of a PNG, from its header: the layer is sized in the picture's pixels. */
function imageSize(file) {
  const bytes = fs.readFileSync(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
