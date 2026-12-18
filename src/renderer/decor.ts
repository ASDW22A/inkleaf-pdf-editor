// SPDX-License-Identifier: GPL-3.0-or-later
// Things that go on every page: a watermark, a background, page numbers, and
// header and footer text. They're described once for the document (see Decor
// in types.ts) and turned into ordinary marks per page, so the screen and the
// saved PDF draw them with exactly the same code as any other text or picture.
//
// The watermark and the background are the two halves of Foxit's Add Watermark
// window (watermark.ts makes their marks, including the tiled copies), and
// each says whether it sits behind the page's own content or on top of it.
// Page numbers, headers and footers are always on top: they are printed
// marks, and no reader has ever put them behind the page.

import type { EditorDoc } from './document';
import { measureText } from './fonts';
import { displayToUser, rotateVec } from './geometry';
import { watermarkMarks, type DecorMarks } from './watermark';
import type { Band, NumberStyle, PageRef, TextAlign, TextAnnot } from './types';

/** Distance from the page edge to header, footer and page numbers, in points. */
const MARGIN = 28;

function pageLabel(style: NumberStyle, n: number, total: number): string {
  switch (style) {
    case 'n-of-total': return `${n} of ${total}`;
    case 'page-n': return `Page ${n}`;
    case 'page-n-of-total': return `Page ${n} of ${total}`;
    default: return String(n);
  }
}

function fill(template: string, values: { page: number; total: number; file: string }): string {
  return template
    .replace(/\{page\}/gi, String(values.page))
    .replace(/\{total\}/gi, String(values.total))
    .replace(/\{file\}/gi, values.file.replace(/\.pdf$/i, ''))
    .replace(/\{date\}/gi, new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
}

const base = { bold: false, italic: false, underline: false, background: null } as const;

/**
 * Everything drawn on one page for the document's decorations: the marks that
 * go behind the page's own content, and the ones that go on top of it.
 */
export function decorMarks(doc: EditorDoc, ref: PageRef): DecorMarks {
  const decor = doc.decor;
  const out: DecorMarks = { behind: [], front: [] };
  if (!decor.watermark && !decor.background && !decor.numbers && !decor.header && !decor.footer) return out;

  const index = doc.pageIndex(ref.id);
  if (index < 0) return out;
  const total = doc.pages.length;
  const box = doc.viewBox(ref);
  const rotation = doc.displayRotation(ref);
  const { width: pw, height: ph } = doc.displaySize(ref);
  const texts: TextAnnot[] = [];

  /** Places one line of text at a display position, turned `turn` degrees CCW. */
  const place = (id: string, text: string, size: number, color: string, opacity: number,
    anchor: { x: number; y: number }, align: TextAlign, valign: 'top' | 'bottom' | 'middle', turn = 0) => {
    if (!text.trim()) return;
    const style = { ...base, text, size, font: 'sans' as const, color, align, opacity };
    const { width, height } = measureText({ ...style });
    // top-left of the block relative to the anchor, before turning
    const ox = align === 'center' ? -width / 2 : align === 'right' ? -width : 0;
    const oy = valign === 'middle' ? -height / 2 : valign === 'bottom' ? -height : 0;
    // turning counter-clockwise on screen, where y points down
    const [rx, ry] = rotateVec(ox, -oy, turn);
    const [x, y] = displayToUser(box, rotation, anchor.x + rx, anchor.y - ry);
    texts.push({ id: `decor-${id}`, type: 'text', x, y, angle: rotation + turn, ...style });
  };

  const values = { page: index + 1, total, file: doc.name };

  const band = (b: Band | null, where: 'header' | 'footer') => {
    if (!b) return;
    const y = where === 'header' ? MARGIN : ph - MARGIN;
    const valign = where === 'header' ? 'top' : 'bottom';
    place(`${where}-l`, fill(b.left, values), b.size, '#444444', 1, { x: MARGIN, y }, 'left', valign);
    place(`${where}-c`, fill(b.center, values), b.size, '#444444', 1, { x: pw / 2, y }, 'center', valign);
    place(`${where}-r`, fill(b.right, values), b.size, '#444444', 1, { x: pw - MARGIN, y }, 'right', valign);
  };
  band(decor.header, 'header');
  band(decor.footer, 'footer');

  const numbers = decor.numbers;
  if (numbers && !(numbers.skipFirst && index === 0)) {
    const n = numbers.start + index - (numbers.skipFirst ? 1 : 0);
    const shownTotal = total - (numbers.skipFirst ? 1 : 0) + numbers.start - 1;
    const x = numbers.align === 'left' ? MARGIN : numbers.align === 'right' ? pw - MARGIN : pw / 2;
    // keep clear of a header or footer on the same edge
    const sharing = numbers.vertical === 'top' ? decor.header : decor.footer;
    const shift = sharing ? sharing.size * 1.6 : 0;
    const y = numbers.vertical === 'top' ? MARGIN + shift : ph - MARGIN - shift;
    place('number', pageLabel(numbers.style, n, shownTotal), numbers.size, '#333333', 1, { x, y }, numbers.align,
      numbers.vertical === 'top' ? 'top' : 'bottom');
  }

  // A background is drawn first of all, under the page's own content when it
  // says so; the watermark last, over everything else drawn here.
  const background = watermarkMarks(doc, ref, decor.background);
  const watermark = watermarkMarks(doc, ref, decor.watermark);
  out.behind.push(...background.behind, ...watermark.behind);
  out.front.push(...background.front, ...texts, ...watermark.front);
  return out;
}
