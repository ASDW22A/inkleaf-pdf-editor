// SPDX-License-Identifier: GPL-3.0-or-later
// Comment threads and review states survive a save: a reply is written with
// /IRT pointing at the comment it answers, and an Accepted/Rejected mark with
// /State and /StateModel, so opening the saved file again gives back the same
// thread and the same review.
//
//   npm run test:note-replies

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { noteFromFile, replaceNotes, WrittenNotes } from '../src/renderer/own-marks.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** The comments pdf.js sees in a file: what document.ts notesIn starts from. */
async function commentsIn(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const list = await page.getAnnotations({ intent: 'display' });
      for (const a of list.filter((x) => x.subtype === 'Text')) out.push({ page: p - 1, ...a });
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** The comments the app holds after opening the file (document.ts notesIn). */
async function openedNotes(bytes) {
  return (await commentsIn(bytes)).map((a) => ({ page: a.page, note: noteFromFile(a) }));
}

/** The /Text annotations a saved file has, with what they carry. */
async function writtenComments(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const out = [];
  const text = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : '');
  pdf.getPages().forEach((page, index) => {
    const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!list) return;
    for (let i = 0; i < list.size(); i++) {
      const d = list.lookupMaybe(i, PDFDict);
      if (!d || d.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() !== 'Text') continue;
      const irt = d.get(PDFName.of('IRT'));
      const parent = irt ? pdf.context.lookup(irt) : undefined;
      out.push({
        page: index,
        id: (() => {
          const ref = list.get(i);
          return ref instanceof PDFRef ? `${ref.objectNumber}R` : '';
        })(),
        text: text(d.lookup(PDFName.of('Contents'))),
        author: text(d.lookup(PDFName.of('T'))),
        inReplyTo: parent instanceof PDFDict ? text(parent.lookup(PDFName.of('Contents'))) : null,
        state: d.lookupMaybe(PDFName.of('State'), PDFName)?.decodeText(),
        stateModel: d.lookupMaybe(PDFName.of('StateModel'), PDFName)?.decodeText(),
      });
    }
  });
  return out;
}

// --- a file from another reader: a thread, a cross-page reply, a review state

const source = await (async () => {
  const pdf = await PDFDocument.create();
  const one = pdf.addPage([600, 800]);
  const two = pdf.addPage([600, 800]);
  const ctx = pdf.context;
  const comment = (contents, author, box, extra = {}) => {
    const dict = ctx.obj({
      Type: 'Annot', Subtype: 'Text', Rect: box, Contents: PDFHexString.fromText(contents),
      T: PDFHexString.fromText(author), C: [1, 0.8, 0.4], F: 4, Name: 'Comment', ...extra,
    });
    return dict;
  };
  const first = ctx.register(comment('the first word', 'Mezo', [100, 700, 120, 720]));
  const answer = comment('a reply to it', 'Sara', [100, 670, 120, 690]);
  answer.set(PDFName.of('IRT'), first);
  one.node.addAnnot(first);
  one.node.addAnnot(ctx.register(answer));

  const marked = ctx.register(comment('check this figure', 'Mezo', [300, 700, 320, 720], { State: 'Accepted', StateModel: 'Review' }));
  const rejected = comment('not this one', 'Sara', [300, 660, 320, 680], { State: 'Rejected', StateModel: 'Review' });
  const far = comment('and a reply from the next page', 'Sara', [100, 600, 120, 620]);
  far.set(PDFName.of('IRT'), first);
  two.node.addAnnot(marked);
  two.node.addAnnot(ctx.register(rejected));
  two.node.addAnnot(ctx.register(far));
  return new Uint8Array(await pdf.save());
})();

console.log('\nthe file as another reader left it');
const seen = await writtenComments(source);
check('five comments, two of them replies', seen.length === 5 && seen.filter((c) => c.inReplyTo).length === 2,
  JSON.stringify(seen.map((c) => [c.text, c.inReplyTo])));
check('two carry a review state', seen.filter((c) => c.state).length === 2, JSON.stringify(seen.map((c) => [c.text, c.state])));

console.log('\nopened here');
const opened = await openedNotes(source);
const byText = new Map(opened.map(({ note }) => [note.text, note]));
check('a reply knows the comment it answers', byText.get('a reply to it')?.replyTo === byText.get('the first word')?.fileRef,
  `reply says ${byText.get('a reply to it')?.replyTo}, its comment is ${byText.get('the first word')?.fileRef}`);
check('and so does a reply from another page', byText.get('and a reply from the next page')?.replyTo === byText.get('the first word')?.fileRef);
check('Accepted comes back as Accepted', byText.get('check this figure')?.state === 'Accepted' && byText.get('check this figure')?.stateModel === 'Review',
  JSON.stringify([byText.get('check this figure')?.state, byText.get('check this figure')?.stateModel]));
check('Rejected comes back as Rejected', byText.get('not this one')?.state === 'Rejected');

console.log('\nsaved again');
const saved = await (async () => {
  const pdf = await PDFDocument.create();
  const out = [pdf.addPage([600, 800]), pdf.addPage([600, 800])];
  const written = new WrittenNotes();
  // the exporter's order: every page in turn, then the replies are pointed at
  // their comments once the whole file is written (exporter.ts finishPages)
  for (const index of [0, 1]) {
    const here = opened.filter((o) => o.page === index).map((o) => o.note);
    replaceNotes(out[index], here, false, written);
  }
  written.finish();
  return new Uint8Array(await pdf.save());
})();

const after = await writtenComments(saved);
check('all five comments are still there', after.length === 5, JSON.stringify(after.map((c) => c.text)));
check('every reply still points at its comment',
  after.filter((c) => c.inReplyTo).length === 2 && after.find((c) => c.text === 'a reply to it')?.inReplyTo === 'the first word'
    && after.find((c) => c.text === 'and a reply from the next page')?.inReplyTo === 'the first word',
  JSON.stringify(after.map((c) => [c.text, c.inReplyTo])));
check('and the replies are not written as comments on their own',
  after.every((c) => c.text !== 'a reply to it' || c.inReplyTo), JSON.stringify(after));
check('the review states are still written', after.find((c) => c.text === 'check this figure')?.state === 'Accepted'
  && after.find((c) => c.text === 'check this figure')?.stateModel === 'Review'
  && after.find((c) => c.text === 'not this one')?.state === 'Rejected',
  JSON.stringify(after.map((c) => [c.text, c.state, c.stateModel])));

console.log('\nopened again');
const again = await openedNotes(saved);
const againBy = new Map(again.map(({ note }) => [note.text, note]));
check('the reply still knows its comment', againBy.get('a reply to it')?.replyTo === againBy.get('the first word')?.fileRef,
  `reply says ${againBy.get('a reply to it')?.replyTo}, its comment is ${againBy.get('the first word')?.fileRef}`);
check('the reply from the next page too', againBy.get('and a reply from the next page')?.replyTo === againBy.get('the first word')?.fileRef);
check('the review state comes back', againBy.get('check this figure')?.state === 'Accepted' && againBy.get('not this one')?.state === 'Rejected',
  JSON.stringify([againBy.get('check this figure')?.state, againBy.get('not this one')?.state]));

console.log('\na reply whose comment is not in the file');
const orphan = await (async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const written = new WrittenNotes();
  replaceNotes(page, [{ ...opened[0].note, id: 'lonely', text: 'a reply to nothing', replyTo: 'goneR', fileRef: 'xR' }], false, written);
  written.finish();
  return new Uint8Array(await pdf.save());
})();
const lonely = (await writtenComments(orphan))[0];
check('is written as a comment on its own, not pointing at nothing',
  lonely?.text === 'a reply to nothing' && !lonely.inReplyTo, JSON.stringify(lonely));

console.log(failures ? `\n${failures} failed` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
