// SPDX-License-Identifier: GPL-3.0-or-later
// Keeping InkLeaf's own marks editable after the file is saved and opened
// again (issue #42).
//
// Marks are drawn into the page when a file is saved, so every PDF reader
// shows them exactly as they look here. On their own, though, drawn marks
// are just part of the page: open the file again and they can't be picked
// up, moved or deleted. So each page also keeps a description of its marks,
// in the place the PDF standard sets aside for an app's own data on a page
// (its /PieceInfo), and the drawing of them goes in content streams of their
// own, labelled /InkLeafMarks. Opening the file reads the description back
// into marks you can edit; saving again takes the old drawing out and draws
// the marks as they are now.
//
// A page whose only marks are text marks has no drawing at all: a highlight
// is a real PDF annotation (replaceMarkup below), not page content. Its
// description is written all the same, so the marks are there to read back
// next time; a description with no drawing is only taken at face value when
// nothing it describes was drawn.
//
// Anything that doesn't add up (a page whose drawing another app has merged
// into the rest of the page, a picture that can't be read back) means the
// file's marks are left exactly as drawn, as ordinary page content: never
// shown twice, never lost.
//
// What's kept: drawings, lines, shapes, highlights and text marks, white-out,
// text, edited text (the new words, never the old ones), pictures, stamps,
// and the watermark, page numbers, header and footer. Not kept: redaction
// boxes (a redaction is for good), and comments and form fields, which are
// real PDF annotations and fields already.

import {
  PDFArray, PDFBool, PDFContext, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObject, PDFPage, PDFRawStream, PDFRef,
  PDFStream, PDFString, RGB, decodePDFRawStream, rgb,
} from 'pdf-lib';
import { logCaught } from './debug-log';
import { newId } from './ids';
import { parsePdfDate } from './pdf-date';
import { markAlpha } from './mark-alpha';
import { markupPath } from './markup-path';
import { normalizeDecor } from './decor-data';
import type { Annot, Decor, MarkupAnnot, NoteAnnot } from './types';

const OWN = PDFName.of('InkLeafMarks');
const PIECE = PDFName.of('PieceInfo');
const APP = PDFName.of('InkLeaf');
const PRIVATE = PDFName.of('Private');
const IMAGES = PDFName.of('Images');
const CONTENTS = PDFName.of('Contents');
const FORMAT = 1;

/** Marks that are drawn into the page and described alongside it. */
export function keptAsMark(a: Annot): boolean {
  // a picture the page itself drew is moved in the page, not drawn again, and
  // there are no picture bytes of ours to describe it with
  if (a.type === 'image' && a.native) return false;
  // a link is a real PDF annotation (link-file.ts): drawn into the page it
  // would be a box that goes nowhere
  return a.type !== 'note' && a.type !== 'field' && a.type !== 'redact' && a.type !== 'other' && a.type !== 'link';
}

/** What's written for one page. */
interface PageData {
  v: number;
  marks: Annot[];
  decor?: Decor;
}

// --- the page's content streams ------------------------------------------------------------------

function contents(page: PDFPage): PDFObject[] {
  const raw = page.node.get(CONTENTS);
  if (!raw) return [];
  const found = page.doc.context.lookup(raw);
  return found instanceof PDFArray ? found.asArray() : [raw];
}

function isOwn(page: PDFPage, entry: PDFObject): boolean {
  const stream = page.doc.context.lookup(entry);
  return stream instanceof PDFStream && stream.dict.get(OWN) === PDFBool.True;
}

function setContents(page: PDFPage, list: PDFObject[]) {
  page.node.set(CONTENTS, page.doc.context.obj(list));
}

/** The page's own InkLeaf data, if it has any. */
function appData(page: PDFPage): PDFDict | undefined {
  return page.node.lookupMaybe(PIECE, PDFDict)?.lookupMaybe(APP, PDFDict);
}

function forgetAppData(page: PDFPage) {
  const piece = page.node.lookupMaybe(PIECE, PDFDict);
  if (!piece) return;
  piece.delete(APP);
  if (!piece.keys().length) page.node.delete(PIECE);
}

/**
 * Takes the page's earlier drawing of InkLeaf marks out: they've been read
 * back in (`adopted`) and are about to be drawn again as they are now. If
 * they weren't read back in (the page came from another file, say), they
 * stay on the page for good, as ordinary content.
 */
export function clearOwnMarks(page: PDFPage, adopted: boolean) {
  const list = contents(page);
  if (adopted) {
    if (list.some((e) => isOwn(page, e))) setContents(page, list.filter((e) => !isOwn(page, e)));
  } else {
    for (const entry of list) {
      const stream = page.doc.context.lookup(entry);
      if (stream instanceof PDFStream) stream.dict.delete(OWN);
    }
  }
  forgetAppData(page);
}

/**
 * Starts the next drawing on a page in a content stream of its own. pdf-lib
 * otherwise keeps adding to the one it last made.
 */
export function newDrawing(page: PDFPage) {
  const p = page as unknown as { contentStream?: unknown; contentStreamRef?: unknown };
  p.contentStream = undefined;
  p.contentStreamRef = undefined;
  // wrap the page's existing content now, so the wrapping isn't mistaken for marks
  (page.node as unknown as { normalizedEntries(): unknown }).normalizedEntries();
}

/**
 * Puts the streams drawn since `before` in front of the page's own content, so
 * what they draw lands under it. That's how a background goes behind the page:
 * a PDF draws a page's content streams in the order its /Contents array lists
 * them, so the drawing has to come first in that list, not last.
 */
export function putStreamsFirst(page: PDFPage, before: Set<string>) {
  const list = contents(page);
  const made = list.filter((e) => !before.has(e.toString()));
  if (!made.length) return;
  const own = list.filter((e) => before.has(e.toString()));
  setContents(page, [...made, ...own]);
}

/** The page's content streams right now, to tell afterwards which are new. */
export function contentsNow(page: PDFPage): Set<string> {
  return new Set(contents(page).map((e) => e.toString()));
}

/**
 * Labels the content streams drawn since `before` as InkLeaf's marks and
 * writes down what the marks are, with the pictures they use.
 */
export function describeMarks(page: PDFPage, before: Set<string>, marks: Annot[], decor: Decor | null, images: Map<string, PDFRef>) {
  const ctx = page.doc.context;
  const drawn = contents(page).filter((e) => !before.has(e.toString()));
  // A page whose only marks are text marks draws nothing into it: those are
  // written as real PDF annotations (replaceMarkup below), so there's no
  // stream to label. The description still goes in, or there would be nothing
  // to read the marks back from when the file is opened again, and the next
  // save - finding no marks of its own - would take the annotations away.
  if (!drawn.length && !marks.length && !decor) return;
  for (const entry of drawn) {
    const stream = ctx.lookup(entry);
    if (stream instanceof PDFStream) stream.dict.set(OWN, PDFBool.True);
  }
  const data: PageData = { v: FORMAT, marks: marks.map(withoutHistory) };
  if (decor) data.decor = decor;
  const json = ctx.flateStream(new TextEncoder().encode(JSON.stringify(data)));
  const pictures = ctx.obj({});
  for (const [id, ref] of images) pictures.set(PDFName.of(id), ref);
  const piece = page.node.lookupMaybe(PIECE, PDFDict) ?? ctx.obj({});
  piece.set(APP, ctx.obj({
    LastModified: PDFString.fromDate(new Date()),
    Private: ctx.register(json),
    Images: pictures,
  }));
  page.node.set(PIECE, piece);
}

/**
 * What's kept of a mark. Edited text forgets the words it replaced: those
 * were taken out of the file on purpose, and must not come back with it.
 */
function withoutHistory(a: Annot): Annot {
  return a.type === 'replace' ? { ...a, original: '' } : a;
}

// --- the annotations text marks are saved as ----------------------------------------------------

/** InkLeaf's own key on an annotation it wrote, and the author title it gives it. */
export const INKLEAF_ANNOT = PDFName.of('InkLeaf');
export const INKLEAF_AUTHOR = 'InkLeaf PDF';

const MARKUP_SUBTYPE: Record<MarkupAnnot['kind'], string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strike: 'StrikeOut',
  squiggly: 'Squiggly',
};

/**
 * A mark on the page's own words is written as a standard PDF annotation -
 * /Highlight, /Underline, /StrikeOut or /Squiggly, with one quadrilateral for
 * each line of it - so Acrobat, Foxit and the rest list it in their comments
 * panel and can edit or delete it there. Nothing of it is drawn into the page,
 * which is why the description above is written even on a page where nothing
 * was drawn.
 *
 * It carries InkLeaf's own key and author title, which is how a saved file
 * tells these apart from another app's marks (other-marks.ts): ours are read
 * back from the description, so they must never be picked up a second time as
 * somebody else's.
 *
 * `adopted` says whether the page's annotations were read back into marks when
 * the file was opened. Only then are the old ones taken out and written again;
 * a page whose marks couldn't be read back keeps the annotations it came with,
 * exactly as it keeps its drawing (clearOwnMarks).
 */
export function replaceMarkup(page: PDFPage, marks: readonly MarkupAnnot[], adopted: boolean) {
  const ctx = page.doc.context;
  const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (list && adopted) {
    // the ones written last time make way for these, so saving twice never
    // leaves two of the same mark in the file
    for (let i = list.size() - 1; i >= 0; i--) {
      const dict = list.lookupMaybe(i, PDFDict);
      // only a text mark: a comment carries the same marker so a reopened file
      // can tell it is ours, but it is replaceNotes' to replace, and taking it
      // out here lost every comment on the second save
      const kind = dict?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText();
      if (dict?.get(INKLEAF_ANNOT) && kind !== undefined && MARKUP_SUBTYPE_NAMES.has(kind)) list.remove(i);
    }
  }
  for (const m of marks) {
    // a quadrilateral is upper-left, upper-right, lower-left, lower-right
    const quads: number[] = [];
    for (const l of m.lines) {
      quads.push(l.x, l.y + l.h, l.x + l.w, l.y + l.h, l.x, l.y, l.x + l.w, l.y);
    }
    if (quads.length < 8 || m.w < 0.5 || m.h < 0.5) continue;
    const when = PDFString.fromDate(new Date());
    const solid = markAlpha(m);
    const dict = ctx.obj({
      Type: 'Annot',
      Subtype: MARKUP_SUBTYPE[m.kind],
      Rect: [m.x, m.y, m.x + m.w, m.y + m.h],
      QuadPoints: quads,
      C: hexColour(m.color),
      // the mark's own opacity, on the annotation as well as in its
      // appearance: readers that don't look inside the appearance still get
      // the same strength the screen showed
      CA: solid,
      F: 4, // print
      NM: PDFHexString.fromText(`InkLeaf ${m.id}`),
      T: PDFHexString.fromText(INKLEAF_AUTHOR),
      InkLeaf: true,
    });
    dict.set(PDFName.of('AP'), ctx.obj({ N: ctx.register(markupAppearance(ctx, m)) }));
    dict.set(PDFName.of('M'), when);
    dict.set(PDFName.of('CreationDate'), when);
    page.node.addAnnot(ctx.register(dict));
  }
}

/**
 * The comments one save writes, by the object each one had in the file it came
 * from. A reply points at its comment (/IRT), which is a reference to that
 * comment's annotation: it can only be set once the comment itself has been
 * written, and that may be on a page this save has not reached yet, so replies
 * whose comment is still to come wait until every page is done.
 */
export class WrittenNotes {
  private refs = new Map<string, PDFRef>();
  private waiting: { dict: PDFDict; parent: string }[] = [];

  /** A comment now in the output, and the comment it replies to, if it replies to one. */
  add(inFile: string, ref: PDFRef, dict: PDFDict, repliesTo?: string) {
    this.refs.set(inFile, ref);
    if (!repliesTo) return;
    const parent = this.refs.get(repliesTo);
    if (parent) dict.set(PDFName.of('IRT'), parent);
    else this.waiting.push({ dict, parent: repliesTo });
  }

  /**
   * Points every reply at its comment. A reply whose comment is not in this
   * file (its page was dropped, or it was deleted) is written as a comment on
   * its own rather than pointing at nothing.
   */
  finish() {
    for (const { dict, parent } of this.waiting) {
      const ref = this.refs.get(parent);
      if (ref) dict.set(PDFName.of('IRT'), ref);
    }
    this.waiting.length = 0;
  }
}

/**
 * Sticky notes become standard PDF comments, which every reader shows. The
 * file's own comments were read in when it was opened (and may have been
 * edited or deleted since), so the old ones are taken out first, but only on
 * pages where that happened. If the scan hadn't finished before the first
 * edit, or couldn't read a page, the file's comments are the only copy.
 *
 * A reply is written as a comment with /IRT pointing at the one it answers,
 * and a review state as /State with /StateModel, so a thread and an
 * Accepted/Rejected mark come back the way they were.
 *
 * The icon's own opacity goes in /CA, and is read back from there when the
 * file is opened again (readNoteOpacities): pdf.js doesn't hand it over for a
 * comment, and without it every icon would come back solid.
 */
export function replaceNotes(page: PDFPage, notes: readonly NoteAnnot[], adopted: boolean, written?: WrittenNotes) {
  const ctx = page.doc.context;
  const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (list && adopted) {
    const subtype = (d: PDFDict | undefined) => d?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString();
    for (let i = list.size() - 1; i >= 0; i--) {
      const annot = list.lookupMaybe(i, PDFDict);
      const kind = subtype(annot);
      const parent = annot?.lookupMaybe(PDFName.of('Parent'), PDFDict);
      if (kind === '/Text' || (kind === '/Popup' && subtype(parent) === '/Text')) list.remove(i);
    }
  }
  for (const n of notes) {
    const when = PDFString.fromDate(new Date(n.created));
    const dict = ctx.obj({
      Type: 'Annot',
      Subtype: 'Text',
      Rect: [n.x, n.y, n.x + n.w, n.y + n.h],
      Contents: PDFHexString.fromText(n.text),
      T: PDFHexString.fromText(n.author || INKLEAF_AUTHOR),
      C: hexColour(n.color),
      CA: markAlpha(n),
      // ours, like the text marks: a saved file can tell its own annotations
      // from another app's (other-marks.ts, ownAnnotations above)
      InkLeaf: true,
      Name: 'Comment',
      F: 4 | 16 | 8, // print, no zoom, no rotate: an icon that stays icon-sized
      Open: false,
    });
    dict.set(PDFName.of('M'), when);
    dict.set(PDFName.of('CreationDate'), when);
    // the review the comment carries, under the name the standard gives it
    if (n.state) {
      dict.set(PDFName.of('State'), PDFName.of(n.state));
      dict.set(PDFName.of('StateModel'), PDFName.of(n.stateModel || 'Review'));
    }
    const ref = ctx.register(dict);
    page.node.addAnnot(ref);
    written?.add(n.fileRef ?? '', ref, dict, n.replyTo);
  }
}

/**
 * One comment as the file has it, from the annotation pdf.js hands over: its
 * words, its author and colour, the comment it replies to (/IRT), and the
 * review state it carries (/State, /StateModel).
 */
export function noteFromFile(a: {
  rect?: number[]; contentsObj?: { str?: string }; titleObj?: { str?: string }; id?: string;
  inReplyTo?: string | null; state?: { name?: string } | null; stateModel?: { name?: string } | null;
  color?: Uint8ClampedArray | null; modificationDate?: string | null; creationDate?: string | null;
}): NoteAnnot {
  const [x0, y0, x1, y1] = a.rect!;
  const c = a.color && a.color.length >= 3 ? a.color : [255, 209, 102];
  return {
    id: newId('note'),
    type: 'note',
    // our icon is a fixed 20 pt square, anchored at the note's top-left
    x: Math.min(x0, x1), y: Math.max(y0, y1) - 20, w: 20, h: 20,
    text: a.contentsObj?.str ?? '',
    author: a.titleObj?.str ?? '',
    color: `#${[c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`,
    created: parsePdfDate(a.creationDate ?? a.modificationDate) ?? Date.now(),
    ...(a.id ? { fileRef: a.id } : {}),
    ...(a.inReplyTo ? { replyTo: a.inReplyTo } : {}),
    ...(a.state?.name ? { state: a.state.name } : {}),
    ...(a.stateModel?.name ? { stateModel: a.stateModel.name } : {}),
  };
}


/**
 * How the mark looks, as an appearance stream: readers that draw a mark from
 * its quadrilaterals alone are fine without one, and the ones that insist on
 * an appearance (and PDF/A, which requires one) get the same drawing here.
 */
function markupAppearance(ctx: PDFContext, m: MarkupAnnot): PDFRawStream {
  const [r, g, b] = hexColour(m.color).map((v) => v.toFixed(3));
  const local = (x: number, y: number) => `${(x - m.x).toFixed(2)} ${(y - m.y).toFixed(2)}`;
  const ops: string[] = ['q', '/GS0 gs'];
  if (m.kind === 'highlight') {
    // the words have to stay readable: the fill goes on at about half strength
    ops.push(`${r} ${g} ${b} rg`);
    for (const l of m.lines) ops.push(`${local(l.x, l.y)} ${l.w.toFixed(2)} ${l.h.toFixed(2)} re f`);
  } else {
    for (const l of m.lines) {
      const path = markupPath(l, m.kind, m.angle);
      if (path.points.length < 2) continue;
      ops.push(`${r} ${g} ${b} RG ${path.width.toFixed(2)} w 1 J 1 j`);
      ops.push(path.points.map((p, i) => `${local(p[0], p[1])} ${i ? 'l' : 'm'}`).join(' '));
      ops.push('S');
    }
  }
  ops.push('Q');
  const solid = markAlpha(m);
  const alpha = ctx.obj({ Type: 'ExtGState', ca: solid, CA: solid });
  const stream = ctx.stream(ops.join('\n'), {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, m.w, m.h],
    Resources: { ExtGState: { GS0: ctx.register(alpha) } },
  });
  return stream;
}

/** A colour as pdf-lib wants it, from the hex the marks carry. */
export function pdfColour(hex: string): RGB {
  const v = hex.replace('#', '');
  const full = v.length === 3 ? v.split('').map((c) => c + c).join('') : v.padEnd(6, '0');
  const n = parseInt(full.slice(0, 6), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

const hexColour = (hex: string): [number, number, number] => {
  const c = pdfColour(hex);
  return [c.red, c.green, c.blue];
};

/** A quick note in the file's Info that it has InkLeaf marks to read back. */
export function flagMarks(out: PDFDocument, has: boolean) {
  const info = (out as unknown as { getInfoDict(): PDFDict }).getInfoDict();
  if (has) info.set(OWN, PDFName.of('Yes'));
  else info.delete(OWN);
}

// --- reading them back -------------------------------------------------------------------------

export interface OwnMarks {
  /** Marks by zero-based page index. Their pictures' `asset` is a key into `pictures`. */
  pages: Map<number, Annot[]>;
  pictures: Map<string, string>;
  decor: Decor | null;
  /**
   * The file's own text-mark annotations, named the way pdf.js names them
   * ("12R"). They are read back from the description and drawn here, so the
   * reader must not draw them a second time (document.ts hides them).
   */
  annotations: string[];
}

/** One read of a file's bytes, shared by everything that needs it. */
const loads = new WeakMap<Uint8Array, Promise<PDFDocument>>();

function loadForRead(bytes: Uint8Array): Promise<PDFDocument> {
  let loading = loads.get(bytes);
  if (!loading) {
    loading = PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
    loads.set(bytes, loading);
  }
  return loading;
}

/** The annotation kinds replaceMarkup writes. */
const MARKUP_SUBTYPE_NAMES = new Set(Object.values(MARKUP_SUBTYPE));

/** The file's own text-mark annotations on one page, named the way pdf.js names them. */
function ownAnnotations(page: PDFPage): string[] {
  const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!list) return [];
  const ids: string[] = [];
  for (let i = 0; i < list.size(); i++) {
    const ref = list.get(i);
    if (!(ref instanceof PDFRef)) continue;
    const dict = page.doc.context.lookup(ref);
    const kind = dict instanceof PDFDict ? dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() : undefined;
    // the comments are annotations too, but they are read back as comments and
    // drawn by the reader from their own appearance: only the text marks are
    // drawn here instead of by it
    if (dict instanceof PDFDict && dict.get(INKLEAF_ANNOT) && kind && MARKUP_SUBTYPE_NAMES.has(kind)) {
      ids.push(`${ref.objectNumber}R${ref.generationNumber || ''}`);
    }
  }
  return ids;
}

/**
 * How solid the file's comments are: the constant opacity (/CA) each one
 * carries. pdf.js doesn't hand /CA over for a comment's icon, so the file is
 * read for it here. Keyed by the annotation's name in pdf.js ("12R").
 */
export async function readNoteOpacities(bytes: Uint8Array): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  let pdf: PDFDocument;
  try {
    pdf = await loadForRead(bytes);
  } catch (err) {
    logCaught('own-marks.ts readNoteOpacities', err);
    return found;
  }
  for (const page of pdf.getPages()) {
    const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!list) continue;
    for (let i = 0; i < list.size(); i++) {
      const ref = list.get(i);
      if (!(ref instanceof PDFRef)) continue;
      const dict = page.doc.context.lookup(ref);
      if (!(dict instanceof PDFDict)) continue;
      if (dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() !== 'Text') continue;
      const ca = dict.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber();
      if (ca !== undefined && ca < 1) found.set(`${ref.objectNumber}R${ref.generationNumber || ''}`, ca);
    }
  }
  return found;
}

/**
 * Reads back the marks InkLeaf saved in a file, or null if there are none,
 * or if anything about them doesn't add up (then they simply stay drawn).
 */
export async function readOwnMarks(bytes: Uint8Array): Promise<OwnMarks | null> {
  let pdf: PDFDocument;
  try {
    pdf = await loadForRead(bytes);
  } catch (err) {
    logCaught('own-marks.ts readOwnMarks', err);
    return null;
  }
  const found: OwnMarks = { pages: new Map(), pictures: new Map(), decor: null, annotations: [] };
  /** A picture of the description, by asset id, decoded once per file. */
  const pictureFor = async (images: PDFDict | undefined, asset: string): Promise<string | null> => {
    const known = found.pictures.get(asset);
    if (known) return known;
    const ref = images?.get(PDFName.of(asset));
    const url = ref ? await pictureOf(pdf, ref) : null;
    if (url) found.pictures.set(asset, url);
    return url;
  };
  const pages = pdf.getPages();
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    found.annotations.push(...ownAnnotations(page));
    const data = appData(page);
    const drawn = contents(page).some((e) => isOwn(page, e));
    if (!data && !drawn) continue;
    // a drawing with no description: leave it all alone
    if (!data) return null;
    const parsed = readJson(pdf, data.get(PRIVATE));
    if (!parsed || parsed.v !== FORMAT || !Array.isArray(parsed.marks)) return null;
    // A description with no drawing is right only when nothing it describes
    // was drawn into the page: a page of text marks alone has its marks in
    // annotations. Anything else means another app merged the drawing into the
    // page, and reading the marks back would show every one of them twice.
    if (!drawn && (parsed.decor || parsed.marks.some(drawnIntoPage))) return null;
    const images = data.lookupMaybe(IMAGES, PDFDict);
    for (const mark of parsed.marks) {
      if (mark.type !== 'image') continue;
      if (await pictureFor(images, mark.asset)) continue;
      return null;
    }
    if (parsed.marks.length) found.pages.set(index, parsed.marks.filter(keptAsMark));
    if (parsed.decor && !found.decor) {
      const decor = normalizeDecor(parsed.decor);
      // a watermark that is a picture needs its bytes back, or it can't be shown
      for (const mark of [decor?.watermark, decor?.background]) {
        if (mark?.picture && !(await pictureFor(images, mark.picture.asset))) return null;
      }
      if (decor) found.decor = decor;
    }
  }
  return found.pages.size || found.decor ? found : null;
}

/** True for a mark that is drawn into the page's content (exporter.ts Writer.draw). */
function drawnIntoPage(a: Annot): boolean {
  // a text mark is a real PDF annotation, so it was never part of the drawing
  return a.type !== 'markup';
}

function readJson(pdf: PDFDocument, ref: PDFObject | undefined): PageData | null {
  try {
    const stream = ref && pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) return null;
    return JSON.parse(new TextDecoder().decode(decodePDFRawStream(stream).decode())) as PageData;
  } catch {
    return null;
  }
}

/** One picture XObject as a data: URL, or null if it isn't one we can read back. */
async function pictureOf(pdf: PDFDocument, ref: PDFObject): Promise<string | null> {
  try {
    const stream = pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) return null;
    const dict = stream.dict;
    const width = dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 0;
    const height = dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 0;
    if (!width || !height || width * height > 40_000_000) return null;
    const filters = filterNames(dict);
    const mask = dict.get(PDFName.of('SMask'));
    const maskStream = mask ? pdf.context.lookup(mask) : null;

    // a JPEG with nothing see-through: the very same bytes
    if (filters.length === 1 && filters[0] === 'DCTDecode' && !maskStream) {
      return `data:image/jpeg;base64,${base64(stream.contents)}`;
    }
    const rgba = new Uint8ClampedArray(width * height * 4);
    if (filters.includes('DCTDecode')) {
      if (filters.length !== 1) return null;
      const jpeg = await decodeJpeg(stream.contents, width, height);
      if (!jpeg) return null;
      rgba.set(jpeg);
    } else {
      const pixels = plainPixels(stream, width, height);
      if (!pixels) return null;
      const { data, channels } = pixels;
      for (let i = 0, o = 0; i < width * height; i++, o += 4) {
        const v = data[i * channels];
        rgba[o] = v;
        rgba[o + 1] = channels === 3 ? data[i * 3 + 1] : v;
        rgba[o + 2] = channels === 3 ? data[i * 3 + 2] : v;
        rgba[o + 3] = 255;
      }
    }
    if (maskStream) {
      if (!(maskStream instanceof PDFRawStream)) return null;
      const alpha = plainPixels(maskStream, width, height);
      if (!alpha || alpha.channels !== 1) return null;
      for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = alpha.data[i];
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.putImageData(new ImageData(rgba, width, height), 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function filterNames(dict: PDFDict): string[] {
  const f = dict.lookup(PDFName.of('Filter'));
  if (!f) return [];
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) return f.asArray().map((x) => (x instanceof PDFName ? x.decodeText() : '?'));
  return ['?'];
}

/** 8-bit grey or RGB pixels with ordinary compression (no predictors, no palettes). */
function plainPixels(stream: PDFRawStream, width: number, height: number): { data: Uint8Array; channels: number } | null {
  const dict = stream.dict;
  if (dict.lookupMaybe(PDFName.of('BitsPerComponent'), PDFNumber)?.asNumber() !== 8) return null;
  if (dict.get(PDFName.of('DecodeParms'))) return null;
  // a Decode array that changes nothing ([0 1] for each channel) is fine; any other isn't
  const decode = dict.lookupMaybe(PDFName.of('Decode'), PDFArray)?.asArray()
    .map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN));
  if (decode && !decode.every((n, i) => n === i % 2)) return null;
  const space = dict.lookup(PDFName.of('ColorSpace'));
  const channels = space instanceof PDFName ? ({ DeviceRGB: 3, DeviceGray: 1 } as Record<string, number>)[space.decodeText()] : undefined;
  if (!channels) return null;
  const data = decodePDFRawStream(stream).decode();
  return data.length >= width * height * channels ? { data, channels } : null;
}

async function decodeJpeg(bytes: Uint8Array, width: number, height: number): Promise<Uint8ClampedArray | null> {
  const blob = new Blob([bytes as BlobPart], { type: 'image/jpeg' });
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap || bitmap.width !== width || bitmap.height !== height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
