// SPDX-License-Identifier: GPL-3.0-or-later
// What the comments panel shows is what the file says: the same file read
// through the app's own reader (own-marks.ts noteFromFile) and listed the way
// the panel lists it (comment-threads.ts) gives one row per comment in the
// file, each reply under the comment it answers, and each review state beside
// it. The panel renders those rows as they come; this proves the rows.
//
//   npm run test:comment-threads

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { commentThreads, stateLabel } from '../src/renderer/comment-threads.ts';
import { noteFromFile } from '../src/renderer/own-marks.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** The comments the app holds after opening the file, in page order (document.ts notesIn). */
async function openedNotes(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const notes = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      for (const a of (await page.getAnnotations({ intent: 'display' })).filter((x) => x.subtype === 'Text')) notes.push(noteFromFile(a));
    }
    return notes;
  } finally {
    await task.destroy();
  }
}

/** The file's own comments, straight from the bytes: words, the comment each answers, its state. */
async function fromBytes(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const out = [];
  const text = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : '');
  for (const page of pdf.getPages()) {
    const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!list) continue;
    for (let i = 0; i < list.size(); i++) {
      const d = list.lookupMaybe(i, PDFDict);
      if (!d || d.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() !== 'Text') continue;
      const irt = d.get(PDFName.of('IRT'));
      const parent = irt ? pdf.context.lookup(irt) : undefined;
      out.push({
        text: text(d.lookup(PDFName.of('Contents'))),
        answers: parent instanceof PDFDict ? text(parent.lookup(PDFName.of('Contents'))) : null,
        state: d.lookupMaybe(PDFName.of('State'), PDFName)?.decodeText() ?? null,
      });
    }
  }
  return out;
}

// --- a file from another reader: two threads, two states, and a reply whose
// --- comment was taken away

const file = await (async () => {
  const pdf = await PDFDocument.create();
  const one = pdf.addPage([600, 800]);
  const two = pdf.addPage([600, 800]);
  const ctx = pdf.context;
  const comment = (contents, author, box, extra = {}) => ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: box, Contents: PDFHexString.fromText(contents),
    T: PDFHexString.fromText(author), C: [1, 0.8, 0.4], F: 4, Name: 'Comment', ...extra,
  });
  const first = ctx.register(comment('the first word', 'Mezo', [100, 700, 120, 720]));
  const answer = comment('a reply to it', 'Sara', [100, 670, 120, 690]);
  answer.set(PDFName.of('IRT'), first);
  one.node.addAnnot(first);
  one.node.addAnnot(ctx.register(answer));
  one.node.addAnnot(ctx.register(comment('check this figure', 'Mezo', [300, 700, 320, 720], { State: 'Accepted', StateModel: 'Review' })));
  const back = comment('and a reply from the next page', 'Sara', [100, 600, 120, 620]);
  back.set(PDFName.of('IRT'), first);
  two.node.addAnnot(ctx.register(back));
  two.node.addAnnot(ctx.register(comment('not this one', 'Sara', [300, 660, 320, 680], { State: 'Rejected', StateModel: 'Review' })));
  // a reply whose comment is not in the file at all
  const lost = ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [400, 560, 420, 580], Contents: PDFHexString.fromText('a reply to a comment that was deleted'),
    T: PDFHexString.fromText('Mezo'), C: [1, 0.8, 0.4], F: 4, Name: 'Comment',
  });
  lost.set(PDFName.of('IRT'), ctx.register(comment('gone', 'Mezo', [0, 0, 1, 1])));
  two.node.addAnnot(ctx.register(lost));
  return new Uint8Array(await pdf.save());
})();

const bytes = await fromBytes(file);
const notes = await openedNotes(file);
const rows = commentThreads(notes);

console.log('\nthe file');
check('six comments in the bytes', bytes.length === 6, JSON.stringify(bytes.map((c) => c.text)));
check('three of them answer another comment', bytes.filter((c) => c.answers).length === 3,
  JSON.stringify(bytes.map((c) => [c.text, c.answers])));

console.log('\nthe list the panel draws');
check('one row for every comment in the file, none dropped or doubled', rows.length === bytes.length,
  `${rows.length} rows for ${bytes.length} comments`);
const shape = rows.map((r) => `${'  '.repeat(r.depth)}${r.note.text}`);
check('a reply sits under the comment it answers', shape[0] === 'the first word' && shape[1] === '  a reply to it',
  JSON.stringify(shape));
check('a reply from another page sits under it too, and says which page it is on',
  rows.find((r) => r.note.text === 'and a reply from the next page')?.depth === 1,
  JSON.stringify(shape));
check('a comment that nobody answers stays at the top level',
  rows.filter((r) => r.depth === 0).length === 4, JSON.stringify(shape));
check('the reply whose comment is gone is still listed, marked as such',
  rows.some((r) => r.orphan && r.note.text === 'a reply to a comment that was deleted'), JSON.stringify(rows.map((r) => [r.note.text, r.orphan])));

console.log('\nthe review states beside the rows');
const shown = new Map(rows.map((r) => [r.note.text, r.note.state ? stateLabel(r.note.state) : null]));
const inFile = new Map(bytes.map((c) => [c.text, c.state]));
check('what each row shows is the state in the bytes',
  bytes.every((c) => (shown.get(c.text) ?? null) === (c.state ? stateLabel(c.state) : null)),
  JSON.stringify([...shown].map(([k, v]) => [k, v, inFile.get(k)])));
check('Accepted is shown as Accepted', shown.get('check this figure') === 'Accepted', String(shown.get('check this figure')));
check('Rejected is shown as Rejected', shown.get('not this one') === 'Rejected', String(shown.get('not this one')));
check('a comment with no state shows none', shown.get('the first word') === null, String(shown.get('the first word')));

console.log('\nthe order the panel lists them in');
check('comments in page order, each reply right after its comment',
  rows[0].note.text === 'the first word'
    && rows[1].note.text === 'a reply to it'
    && rows[2].note.text === 'and a reply from the next page'
    && rows[3].note.text === 'check this figure',
  JSON.stringify(shape));

console.log('\na reply that answers a reply');
const chain = [
  { id: 'a', type: 'note', text: 'the comment', author: 'M', color: '#fff', created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: '1R' },
  { id: 'b', type: 'note', text: 'a reply', author: 'S', color: '#fff', created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: '2R', replyTo: '1R' },
  { id: 'c', type: 'note', text: 'a reply to the reply', author: 'M', color: '#fff', created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: '3R', replyTo: '2R' },
];
const deep = commentThreads(chain);
check('is listed one step further in', deep.map((r) => r.depth).join(',') === '0,1,2', JSON.stringify(deep.map((r) => [r.note.text, r.depth])));

console.log('\na ring of replies (a file can be wrong)');
const ring = [
  { id: 'a', type: 'note', text: 'one', author: 'M', color: '#fff', created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: '1R', replyTo: '2R' },
  { id: 'b', type: 'note', text: 'two', author: 'S', color: '#fff', created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: '2R', replyTo: '1R' },
];
const looped = commentThreads(ring);
check('every comment is still listed, once', looped.length === 2 && new Set(looped.map((r) => r.note.id)).size === 2,
  JSON.stringify(looped.map((r) => [r.note.text, r.depth])));

console.log(failures ? `\n${failures} failed` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
