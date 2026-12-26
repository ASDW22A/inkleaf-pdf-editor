// SPDX-License-Identifier: GPL-3.0-or-later
// Reading the structure back out of a PDF, for exporting to Word, HTML,
// Markdown, text and Excel.
//
// A PDF only knows where each piece of text is drawn, not what it means, so
// this rebuilds it: pieces on the same baseline become a line, lines close
// together in the same size become a paragraph, noticeably larger text
// becomes a heading, and pages that are mostly pictures (scans) are kept as
// a picture. Columns and tables come out as plain paragraphs (the Excel
// export has its own way of finding columns).

import type { PDFDocumentProxy, PDFPageProxy } from './pdf';
import { pageFontFacts } from './pdf-fonts';
import { directionOf, readableItems } from './shaped-text';

export interface Piece {
  str: string;
  x: number;
  y: number;
  size: number;
  width: number;
  bold: boolean;
  italic: boolean;
  /** A common font to stand in for the PDF's: 'Calibri', 'Times New Roman' or 'Courier New'. */
  font: string;
  /**
   * Where the piece sits in the page's reading order. A right-to-left line is
   * drawn from its last word to its first, so this is not the same as x, and
   * anything that builds text out of pieces goes in this order (see
   * shaped-text.ts, which is also what the text layer and Copy use).
   */
  seq: number;
}

export interface Line {
  pieces: Piece[];
  y: number;
  size: number;
  x0: number;
  x1: number;
}

/** A run of text in one style. */
export interface Span {
  text: string;
  bold: boolean;
  italic: boolean;
  size: number;
  font: string;
}

export type Block =
  | { kind: 'heading'; level: 1 | 2; spans: Span[]; centred: boolean; size: number }
  | { kind: 'paragraph'; spans: Span[]; centred: boolean; size: number }
  | { kind: 'picture'; data: Uint8Array; width: number; height: number };

export interface PageStructure {
  /** Page size in points. */
  width: number;
  height: number;
  blocks: Block[];
  lines: Line[];
}

/** Hebrew, Arabic, Syriac, Thaana, NKo and their presentation forms. */
const RTL_LETTER = /[\u0591-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/**
 * A line's pieces in the order they are read. A line with no right-to-left
 * letter in it reads left to right and is already in that order (toLines sorts
 * it); one with a right-to-left letter reads in the order shaped-text.ts
 * worked out, which is not the same thing.
 */
export const readingOrderOf = (line: Line): Piece[] =>
  RTL_LETTER.test(line.pieces.map((p) => p.str).join(''))
    ? [...line.pieces].sort((a, b) => a.seq - b.seq)
    : [...line.pieces].sort((a, b) => a.x - b.x);

/** How far apart two boxes on one line are, whichever way round the line is read. */
export const gapBetween = (a: { x0: number; x1: number }, b: { x0: number; x1: number }) =>
  (b.x0 >= a.x1 ? b.x0 - a.x1 : a.x0 - b.x1);

/** Whether text reads right to left, from its first letter: the rule a reader uses to decide. */
export function readsRtl(text: string): boolean {
  for (const ch of text) {
    const direction = directionOf(ch);
    if (direction === 'rtl') return true;
    if (direction === 'ltr') return false;
  }
  return false;
}

/** Whether a page reads right to left: the direction of the first letter on it. */
export function pageReadsRtl(lines: Line[]): boolean {
  for (const line of lines) {
    for (const p of readingOrderOf(line)) {
      const direction = [...p.str].map(directionOf).find((d) => d !== 'none');
      if (direction) return direction === 'rtl';
    }
  }
  return false;
}

/** Text pieces of a page, upright text only, in page coordinates. */
export async function pieces(page: PDFPageProxy): Promise<Piece[]> {
  const content = await page.getTextContent();
  // the fonts say which pieces are bold or italic, and which family stands in
  // for them; pdf-fonts.ts waits for any this page has never had drawn
  const facts = await pageFontFacts(page, content.items.flatMap((item) => ('str' in item && item.str.trim() ? [item.fontName] : [])));
  const out: Piece[] = [];
  // A PDF draws a right-to-left line back to front and usually a glyph at a
  // time, so pdf.js hands the words over in the order the page was drawn, not
  // the order it reads. readableItems is the one rule for putting them back
  // (the text layer, Copy and the AI tools already use it), and it turns the
  // joined forms a shaped font maps its glyphs to back into letters: without
  // it a Word file of an Arabic page opens reading backwards, one glyph at a
  // time. Its order is kept on each piece as `seq`.
  readableItems(content.items).forEach((item, seq) => {
    // pdf.js bridges gaps with space-only items as wide as the gap; the gap
    // itself is what tells words and table columns apart, so skip them
    if (!('str' in item) || !item.str.trim()) return;
    // An XFA form's words come out of pdf.js's own layout of the form rather
    // than off the page, so they carry no place on it: no transform, no
    // width. Reading the transform of one threw "undefined is not iterable",
    // which ended every export of every XFA file - Word, Excel and PowerPoint
    // alike - with that message in a dialog. There is nothing to place, so
    // they are left out; the app turns converting an XFA form away with a
    // sentence the person can act on (app.ts).
    const transform = (item as { transform?: number[] }).transform;
    if (!Array.isArray(transform) || transform.length < 6) return;
    const [a, b, , d, e, f] = transform;
    if (Math.abs(b) > 0.01 * Math.abs(a)) return; // turned text: skip
    const style = content.styles[item.fontName];
    const font = facts.get(item.fontName);
    const name = font?.name ?? '';
    out.push({
      str: item.str,
      x: e,
      y: f,
      size: Math.abs(d) || Math.abs(a),
      width: item.width,
      bold: font?.bold ?? false,
      italic: font?.italic ?? false,
      font: /mono|courier|consol/i.test(`${name} ${style?.fontFamily ?? ''}`) ? 'Courier New'
        : /serif|times|georgia|garamond|cambria/i.test(name) && !/sans/i.test(name) ? 'Times New Roman' : 'Calibri',
      seq,
    });
  });
  return out;
}

export function toLines(list: Piece[]): Line[] {
  const sorted = [...list].sort((p, q) => q.y - p.y || p.x - q.x);
  const lines: Line[] = [];
  for (const p of sorted) {
    const line = lines.find((l) => Math.abs(l.y - p.y) < Math.max(2, Math.min(l.size, p.size) * 0.5));
    if (line) {
      line.pieces.push(p);
      line.size = Math.max(line.size, p.size);
      line.x0 = Math.min(line.x0, p.x);
      line.x1 = Math.max(line.x1, p.x + p.width);
    } else {
      lines.push({ pieces: [p], y: p.y, size: p.size, x0: p.x, x1: p.x + p.width });
    }
  }
  for (const l of lines) l.pieces.sort((p, q) => p.x - q.x);
  return lines.sort((p, q) => q.y - p.y);
}

/** A line's text as styled spans, in reading order, with spaces where the PDF left gaps. */
export function lineSpans(line: Line): Span[] {
  const out: Span[] = [];
  let prev: Piece | null = null;
  let last = '';
  for (const p of readingOrderOf(line)) {
    // the gap is measured whichever way round the two pieces sit: on a
    // right-to-left line the next word is to the left of this one
    const gap = prev ? gapBetween({ x0: prev.x, x1: prev.x + prev.width }, { x0: p.x, x1: p.x + p.width }) : 0;
    const needsSpace = !!prev && gap > p.size * 0.15 && !/\s$/.test(last) && !/^\s/.test(p.str);
    const text = (needsSpace ? ' ' : '') + p.str;
    const before = out[out.length - 1];
    // merge neighbours in the same style, so exports aren't one span per word
    if (before && before.bold === p.bold && before.italic === p.italic && before.font === p.font && Math.abs(before.size - p.size) < 0.3) before.text += text;
    else out.push({ text, bold: p.bold, italic: p.italic, size: p.size, font: p.font });
    prev = p;
    last = text;
  }
  return out;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 11;
}

/** The whole page as a JPEG, at `dpi`. */
export async function pagePicture(page: PDFPageProxy, dpi = 150, type: 'jpeg' | 'png' = 'jpeg'): Promise<{ data: Uint8Array; width: number; height: number }> {
  const viewport = page.getViewport({ scale: dpi / 72 });
  const canvas = new OffscreenCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
  const blob = await canvas.convertToBlob({ type: `image/${type}`, quality: 0.85 });
  return { data: new Uint8Array(await blob.arrayBuffer()), width: viewport.width, height: viewport.height };
}

/** Headings, paragraphs and pictures for one page. */
export async function pageStructure(page: PDFPageProxy): Promise<PageStructure> {
  const view = page.getViewport({ scale: 1 });
  const list = await pieces(page);
  const characters = list.reduce((sum, p) => sum + p.str.trim().length, 0);
  const lines = toLines(list);

  if (characters < 20) {
    // a scan or a picture page: keep it as a picture
    const pic = await pagePicture(page);
    return { width: view.width, height: view.height, lines, blocks: [{ kind: 'picture', ...pic }] };
  }

  const body = median(lines.map((l) => l.size));
  const blocks: Block[] = [];
  let paragraph: Line[] = [];

  const flush = () => {
    if (!paragraph.length) return;
    const size = paragraph[0].size;
    // centred if every line sits in the middle of the page
    const centred = paragraph.every((l) => Math.abs((l.x0 + l.x1) / 2 - view.width / 2) < view.width * 0.04) && paragraph[0].x1 - paragraph[0].x0 < view.width * 0.7;
    const spans: Span[] = [];
    paragraph.forEach((l, i) => {
      if (i > 0 && spans.length && !/[\s-]$/.test(spans[spans.length - 1].text)) spans[spans.length - 1].text += ' ';
      spans.push(...lineSpans(l));
    });
    if (size >= body * 1.6) blocks.push({ kind: 'heading', level: 1, spans, centred, size });
    else if (size >= body * 1.25) blocks.push({ kind: 'heading', level: 2, spans, centred, size });
    else blocks.push({ kind: 'paragraph', spans, centred, size });
    paragraph = [];
  };

  for (const line of lines) {
    const prev = paragraph[paragraph.length - 1];
    const gap = prev ? prev.y - line.y : 0;
    const sameStyle = prev && Math.abs(prev.size - line.size) < 0.6;
    // a new paragraph after a bigger gap, a size change, or an indented first line
    const startsNew = !prev || !sameStyle || gap > line.size * 1.75 || line.x0 > prev.x0 + line.size * 1.5;
    if (startsNew) flush();
    paragraph.push(line);
  }
  flush();
  return { width: view.width, height: view.height, lines, blocks };
}

/**
 * Every page's structure, reporting progress as it goes. A few pages are
 * worked on at once: while one is being put into lines here, pdf.js is
 * already reading the next in its worker, instead of each waiting its turn.
 */
export async function documentStructure(pdf: PDFDocumentProxy, progress: (page: number, total: number) => void): Promise<PageStructure[]> {
  const total = pdf.numPages;
  const out: PageStructure[] = new Array(total);
  let next = 1;
  let done = 0;
  progress(1, total);
  await Promise.all(Array.from({ length: Math.min(4, total) }, async () => {
    while (next <= total) {
      const n = next++;
      const page = await pdf.getPage(n);
      out[n - 1] = await pageStructure(page);
      // what pdf.js kept for reading it isn't needed again (false if the page is on screen being drawn)
      page.cleanup();
      done++;
      progress(Math.min(done + 1, total), total);
    }
  }));
  return out;
}
