// SPDX-License-Identifier: GPL-3.0-or-later
// A page whose only marks are text marks keeps them: saved, opened, saved
// again.
//
// A highlight is a real PDF annotation, so nothing is drawn into the page for
// it. That made the page look as if it had no marks of its own: the
// description wasn't written, the annotation came back as another app's, and
// the next save took every one of them out of the file. The page here holds
// one highlight and one underline and nothing else, and is put through the
// same steps a save does (exporter.ts decoratePage) twice.
//
//   npm run test:markup-roundtrip

import { PDFArray, PDFDict, PDFDocument, PDFName, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  clearOwnMarks, contentsNow, describeMarks, flagMarks, newDrawing, readOwnMarks, replaceMarkup,
} from '../src/renderer/own-marks.ts';
import { otherMarksIn } from '../src/renderer/other-marks.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const HIGHLIGHT = {
  id: 'mk_highlight', type: 'markup', kind: 'highlight', angle: 0, color: '#ffe066',
  x: 100, y: 600, w: 120, h: 14, lines: [{ x: 100, y: 600, w: 120, h: 14 }],
};
const UNDERLINE = {
  id: 'mk_underline', type: 'markup', kind: 'underline', angle: 0, color: '#c4314b',
  x: 100, y: 560, w: 90, h: 12, lines: [{ x: 100, y: 560, w: 90, h: 12 }],
};
const RECT = { id: 'mk_rect', type: 'rect', x: 100, y: 300, w: 80, h: 40, angle: 0, color: '#c4314b', width: 2, fill: null };

/**
 * One save of a one-page file, in the order exporter.ts decoratePage does it:
 * the last drawing gives way, the marks are drawn (a text mark draws nothing),
 * the page is described, and its own annotations are written again.
 */
async function save(bytes, marks, adopted) {
  const pdf = await PDFDocument.load(bytes);
  const page = pdf.getPage(0);
  clearOwnMarks(page, adopted);
  newDrawing(page);
  const before = contentsNow(page);
  // the marks that are page content, drawn as exporter.ts Writer.draw draws
  // them; a text mark draws nothing, being an annotation instead
  for (const m of marks) {
    if (m.type === 'rect') page.drawRectangle({ x: m.x, y: m.y, width: m.w, height: m.h, borderColor: rgb(0.77, 0.19, 0.29), borderWidth: m.width });
  }
  describeMarks(page, before, marks, null, new Map());
  replaceMarkup(page, marks.filter((a) => a.type === 'markup'), adopted);
  flagMarks(pdf, true);
  return new Uint8Array(await pdf.save());
}

/** The annotations InkLeaf wrote on the file's pages, by subtype. */
async function ownAnnotations(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const found = [];
  for (const page of pdf.getPages()) {
    const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!list) continue;
    for (let i = 0; i < list.size(); i++) {
      const dict = list.lookupMaybe(i, PDFDict);
      if (dict?.get(PDFName.of('InkLeaf'))) found.push(dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() ?? '?');
    }
  }
  return found.sort();
}

/** What another app would see in the file: its annotations, read through pdf.js. */
async function othersSee(bytes) {
  const task = pdfjs.getDocument({
    data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false, disableFontFace: true, verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const found = await otherMarksIn(doc);
    return [...found.values()].flat();
  } finally {
    await task.destroy();
  }
}

const blank = await (async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  return new Uint8Array(await pdf.save());
})();

console.log('\none highlight and one underline, and nothing else on the page');
const MARKS = [HIGHLIGHT, UNDERLINE];
const first = await save(blank, MARKS, false);

check('nothing is drawn into the page for them', await (async () => {
  const pdf = await PDFDocument.load(first);
  const contents = pdf.getPage(0).node.lookupMaybe(PDFName.of('Contents'));
  return !contents;
})(), 'the page has page content of its own');

check('both are in the file as annotations', (await ownAnnotations(first)).join(',') === 'Highlight,Underline',
  (await ownAnnotations(first)).join(','));

console.log('\nopened again');
const back = await readOwnMarks(first);
check('the page describes its marks', !!back);
check('both marks come back, and are the same marks',
  back?.pages.get(0)?.map((a) => `${a.kind}:${a.id}`).sort().join(',') === 'highlight:mk_highlight,underline:mk_underline',
  JSON.stringify(back?.pages.get(0)?.map((a) => `${a.kind}:${a.id}`)));
const adopted = await othersSee(first);
check('they are not picked up as another app’s marks', adopted.length === 0,
  adopted.map((a) => `${a.subtype} by ${a.author ?? '?'}`).join(', '));

console.log('\nsaved again');
const second = await save(first, back.pages.get(0), true);
const after = await ownAnnotations(second);
check('both annotations are still in the file, and only those', after.join(',') === 'Highlight,Underline', after.join(','));
const again = await readOwnMarks(second);
check('and both are still marks of ours', again?.pages.get(0)?.length === 2,
  JSON.stringify(again?.pages.get(0)?.map((a) => a.kind)));

console.log('\nsaved a third time, to be sure nothing doubles or drifts');
const third = await save(second, again.pages.get(0), true);
const after3 = await ownAnnotations(third);
check('still one highlight and one underline', after3.join(',') === 'Highlight,Underline', after3.join(','));
check('still read back as two marks', (await readOwnMarks(third))?.pages.get(0)?.length === 2);

console.log('\na page with a drawn mark as well');
const drawn = await save(blank, [RECT, HIGHLIGHT], false);
const drawnBack = await readOwnMarks(drawn);
check('the shape and the highlight both come back', drawnBack?.pages.get(0)?.length === 2,
  JSON.stringify(drawnBack?.pages.get(0)?.map((a) => a.type)));
check('the shape is still drawn into the page', await (async () => {
  const pdf = await PDFDocument.load(drawn);
  const contents = pdf.getPage(0).node.lookupMaybe(PDFName.of('Contents'), PDFArray);
  return !!contents && contents.size() > 0;
})());

console.log('\na description whose drawing another app merged into the page');
const orphan = await (async () => {
  const pdf = await PDFDocument.load(blank);
  const page = pdf.getPage(0);
  newDrawing(page);
  // described, but nothing drawn: the drawing is gone, so the marks must stay
  // as the page has them rather than be read back and drawn a second time
  describeMarks(page, contentsNow(page), [RECT], null, new Map());
  return new Uint8Array(await pdf.save());
})();
check('is left alone', (await readOwnMarks(orphan)) === null);

console.log(failures ? `\n${failures} failed` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
