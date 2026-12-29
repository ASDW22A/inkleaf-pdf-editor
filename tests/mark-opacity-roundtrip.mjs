// SPDX-License-Identifier: GPL-3.0-or-later
// How solid a mark is, read back out of the saved file: the screen before the
// save, the file, and the mark after opening it again all carry one number.
//
//   a highlight dragged over a picture or empty space   opacity is written, not solid
//   a transparent mark                                  drawn once, not twice
//   an underline or a strike at 50%                     screen and file agree
//   a comment's icon                                    its own opacity is read back
//
//   npm run test:mark-opacity

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFStream, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { markAlpha } from '../src/renderer/mark-alpha.ts';
import {
  clearOwnMarks, contentsNow, describeMarks, flagMarks, newDrawing, readNoteOpacities, readOwnMarks, replaceMarkup, replaceNotes,
} from '../src/renderer/own-marks.ts';
import { hideAnnotations } from '../src/renderer/other-marks.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const same = (a, b) => a !== undefined && b !== undefined && Math.abs(a - b) < 0.001;
const show = (v) => (v === undefined ? 'none' : Number(v).toFixed(3));

const HIGHLIGHT_BOX = {
  id: 'hl_box', type: 'highlight', x: 80, y: 500, w: 160, h: 40, angle: 0, color: '#ffe169', opacity: 0.25,
};
const TEXT_HIGHLIGHT = {
  id: 'mk_hl', type: 'markup', kind: 'highlight', angle: 0, color: '#ffe169', opacity: 0.5,
  x: 100, y: 600, w: 120, h: 14, lines: [{ x: 100, y: 600, w: 120, h: 14 }],
};
const UNDERLINE = {
  id: 'mk_ul', type: 'markup', kind: 'underline', angle: 0, color: '#c4314b', opacity: 0.5,
  x: 100, y: 560, w: 90, h: 12, lines: [{ x: 100, y: 560, w: 90, h: 12 }],
};
const NOTE = {
  id: 'note_1', type: 'note', x: 300, y: 700, w: 20, h: 20, text: 'look here', color: '#ffd166', opacity: 0.5,
  author: 'Mezo', created: Date.UTC(2026, 11, 24),
};

/**
 * One save of a one-page file, in the order exporter.ts decoratePage does it.
 * The highlight box is drawn the way exporter.ts Writer.draw draws it (same
 * strength from markAlpha, multiplied into the page); a text mark draws
 * nothing, being an annotation.
 */
async function save(bytes, marks, adopted) {
  const pdf = await PDFDocument.load(bytes);
  const page = pdf.getPage(0);
  clearOwnMarks(page, adopted);
  newDrawing(page);
  const before = contentsNow(page);
  for (const m of marks) {
    if (m.type === 'highlight') {
      page.drawRectangle({ x: m.x, y: m.y, width: m.w, height: m.h, color: rgb(1, 0.88, 0.41), opacity: markAlpha(m), blendMode: 'Multiply' });
    }
  }
  describeMarks(page, before, marks, null, new Map());
  replaceMarkup(page, marks.filter((a) => a.type === 'markup'), adopted);
  replaceNotes(page, marks.filter((a) => a.type === 'note'), adopted);
  flagMarks(pdf, true);
  return new Uint8Array(await pdf.save());
}

/** Every graphics state the page's content streams can use. */
function pageStates(page) {
  const res = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict);
  const gs = res?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  if (!gs) return [];
  return gs.keys().map((k) => {
    const d = gs.lookupMaybe(k, PDFDict);
    return {
      name: k.decodeText(),
      ca: d?.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber(),
      CA: d?.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber(),
      blend: d?.lookupMaybe(PDFName.of('BM'), PDFName)?.decodeText(),
    };
  });
}

/** The annotations InkLeaf wrote, by subtype, with their own opacity and their appearance's. */
function writtenAnnots(pdf) {
  const out = [];
  for (const page of pdf.getPages()) {
    const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!list) continue;
    for (let i = 0; i < list.size(); i++) {
      const ref = list.get(i);
      const d = list.lookupMaybe(i, PDFDict);
      if (!(d instanceof PDFDict) || !d.get(PDFName.of('InkLeaf'))) continue;
      // the appearance stream's own resources, where the mark's strength lives
      const ap = d.get(PDFName.of('AP'));
      const n = ap instanceof PDFDict ? ap.get(PDFName.of('N')) : undefined;
      const stream = n ? page.doc.context.lookup(n) : undefined;
      const gs = (stream instanceof PDFStream ? stream.dict : undefined)?.lookupMaybe(PDFName.of('Resources'), PDFDict)?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
      const first = gs?.keys()?.[0];
      const state = first ? gs.lookupMaybe(first, PDFDict) : undefined;
      out.push({
        id: ref instanceof PDFRef ? `${ref.objectNumber}R${ref.generationNumber || ''}` : '',
        subtype: d.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() ?? '',
        ca: d.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber(),
        apCa: state?.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber(),
        apCA: state?.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber(),
      });
    }
  }
  return out;
}

/** The ids pdf.js gives the page's annotations, so a hide can be checked against them. */
async function pdfjsIds(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const list = await page.getAnnotations({ intent: 'display' });
    return list.map((a) => ({ id: a.id, subtype: a.subtype, opacity: a.opacity, title: a.titleObj?.str }));
  } finally {
    await task.destroy();
  }
}

const blank = await (async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  return new Uint8Array(await pdf.save());
})();

const MARKS = [HIGHLIGHT_BOX, TEXT_HIGHLIGHT, UNDERLINE, NOTE];
const first = await save(blank, MARKS, false);

console.log('\na highlight over a picture or empty space: the opacity it was made with');
const boxed = pageStates((await PDFDocument.load(first)).getPage(0));
check('the page draws it at 25%, not solid', boxed.some((g) => same(g.ca, 0.25)), JSON.stringify(boxed));
check('and multiplies it into the page, as the screen does', boxed.some((g) => same(g.ca, 0.25) && g.blend === 'Multiply'), JSON.stringify(boxed));

console.log('\nthe same file, read back');
const back = await readOwnMarks(first);
const backMarks = new Map((back?.pages.get(0) ?? []).map((m) => [m.id, m]));
for (const [id, what] of [['hl_box', 'the highlight box'], ['mk_hl', 'the text highlight'], ['mk_ul', 'the underline']]) {
  const mark = backMarks.get(id);
  check(`${what} comes back at the strength it was made with`,
    !!mark && same(mark.opacity, MARKS.find((m) => m.id === id).opacity) && same(markAlpha(mark), mark.opacity),
    `file says ${show(mark?.opacity)}, wanted ${show(MARKS.find((m) => m.id === id).opacity)}`);
}

console.log('\na text mark in the file: annotation and appearance agree');
const annots = writtenAnnots(await PDFDocument.load(first));
const hl = annots.find((a) => a.subtype === 'Highlight');
const ul = annots.find((a) => a.subtype === 'Underline');
check('the highlight annotation is 50%', same(hl?.ca, 0.5) && same(hl?.apCa, 0.5) && same(hl?.apCA, 0.5), JSON.stringify(hl));
check('the underline annotation is 50%', same(ul?.ca, 0.5) && same(ul?.apCa, 0.5) && same(ul?.apCA, 0.5), JSON.stringify(ul));

console.log('\na transparent mark after opening the file again: drawn once');
const ids = await pdfjsIds(first);
const ours = ids.filter((a) => a.subtype === 'Highlight' || a.subtype === 'Underline');
check('pdf.js sees both text marks in the file', ours.length === 2, JSON.stringify(ours));
check('the file’s own text marks are the ones the description read back',
  back.annotations.length === 2 && ours.every((a) => back.annotations.includes(a.id)),
  `read back ${JSON.stringify(back.annotations)}, pdf.js ${JSON.stringify(ours.map((a) => a.id))}`);
// what the screen would show with the annotation drawn and the mark drawn on
// top of it, against what it shows when the reader leaves its own out
const alpha = 0.5;
const twice = 1 - (1 - alpha) * (1 - alpha);
const fake = { annotationStorage: {} };
hideAnnotations(fake, () => new Set(back.annotations));
const hidden = [...fake.annotationStorage.modifiedIds.ids];
check('the reader is told to leave them out of its drawing',
  hidden.length === 2 && ours.every((a) => hidden.includes(a.id)), JSON.stringify(hidden));
check('so the mark is laid down once, at 50%, and not twice at about 75%',
  same(alpha, 0.5) && !same(twice, 0.5) && same(twice, 0.75), `twice would be ${show(twice)}`);

console.log('\na comment’s icon: its own opacity, read back from the file');
const noteA = (await pdfjsIds(first)).find((a) => a.subtype === 'Text');
check('the icon is written at 50%', same(annots.find((a) => a.subtype === 'Text')?.ca, 0.5),
  JSON.stringify(annots.find((a) => a.subtype === 'Text')));
const noteSolid = await readNoteOpacities(first);
check('and read back at 50%, not 100%', same(noteSolid.get(noteA.id), 0.5), `read ${show(noteSolid.get(noteA.id))} for ${noteA.id}`);

console.log('\nsaved again, and opened again: the same numbers');
// what the editor holds after opening the file: the marks from the page's
// description, and the comments from the file itself (document.ts notesIn),
// with the icon's own opacity read from /CA
const reopened = [...(back.pages.get(0) ?? []), { ...NOTE, opacity: noteSolid.get(noteA.id) }];
const second = await save(first, reopened, true);
const again = await readOwnMarks(second);
const againMarks = new Map((again?.pages.get(0) ?? []).map((m) => [m.id, m]));
for (const id of ['hl_box', 'mk_hl', 'mk_ul']) {
  check(`${id} is still ${show(MARKS.find((m) => m.id === id).opacity)}`,
    same(againMarks.get(id)?.opacity, MARKS.find((m) => m.id === id).opacity), show(againMarks.get(id)?.opacity));
}
const boxed2 = pageStates((await PDFDocument.load(second)).getPage(0));
check('the highlight box is still drawn at 25%', boxed2.some((g) => same(g.ca, 0.25)), JSON.stringify(boxed2));
const noteB = (await pdfjsIds(second)).find((a) => a.subtype === 'Text');
check('the comment is still in the file', !!noteB);
check('and its icon is still 50%', same((await readNoteOpacities(second)).get(noteB?.id), 0.5),
  `read ${show((await readNoteOpacities(second)).get(noteB?.id))} for ${noteB?.id}`);

console.log(failures ? `\n${failures} failed` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
