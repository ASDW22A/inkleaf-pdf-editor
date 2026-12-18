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
import { inArabicDigits } from '../shared/digits';
import { currentLocale } from '../shared/i18n';
import { resolvePageRange, type PageRangeChoice } from '../shared/page-range';
import type {
  Band, FontFamily, HfBates, HfDateFormat, HeaderFooter, NumberFormat, NumberStyle, PageRef, TextAlign, TextAnnot,
} from './types';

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
export function decorMarks(doc: EditorDoc, ref: PageRef, options: { hf?: boolean } = {}): DecorMarks {
  const decor = doc.decor;
  const withHf = options.hf !== false;
  const out: DecorMarks = { behind: [], front: [] };
  if (!decor.watermark && !decor.background && !decor.numbers && !decor.header && !decor.footer && !(withHf && decor.hf)) return out;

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
  // the Header and Footer window's six slots; the older bands step aside for
  // them, so a file never carries two headers saying different things
  if (withHf && decor.hf) {
    for (const p of hfPlacements(decor.hf, { width: pw, height: ph }, index, total, doc.name)) {
      place(`hf-${p.slot}`, p.text, p.size, p.color, 1, { x: p.x, y: p.y }, p.align, p.valign, p.turn);
    }
  } else {
    band(decor.header, 'header');
    band(decor.footer, 'footer');
  }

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

// --- the Header and Footer window's six slots ---------------------------------
const ROMAN: [number, string][] = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
  [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
];

function roman(n: number): string {
  if (n <= 0 || n > 3999) return String(n);
  let out = '';
  let left = n;
  for (const [value, sign] of ROMAN) {
    while (left >= value) {
      out += sign;
      left -= value;
    }
  }
  return out;
}

/** 1 → a, 26 → z, 27 → aa: the way page labels count in letters. */
function letters(n: number): string {
  if (n <= 0) return String(n);
  let out = '';
  let left = n;
  while (left > 0) {
    const rest = (left - 1) % 26;
    out = String.fromCharCode(97 + rest) + out;
    left = Math.floor((left - 1) / 26);
  }
  return out;
}

/** One number in the format the header and footer is set to print. */
export function formatNumber(n: number, format: NumberFormat): string {
  switch (format) {
    case 'arabic-indic': return inArabicDigits(String(n));
    case 'roman-lower': return roman(n);
    case 'roman-upper': return roman(n).toUpperCase();
    case 'letters-lower': return letters(n);
    case 'letters-upper': return letters(n).toUpperCase();
    default: return String(n);
  }
}

/**
 * The date a {date} macro prints: as the interface writes dates, or in one of
 * the shorter forms the date format offers.
 */
export function hfDate(date = new Date(), format: HfDateFormat = 'locale'): string {
  if (format === 'iso') {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  const options: Intl.DateTimeFormatOptions = format === 'short'
    ? { day: '2-digit', month: '2-digit', year: 'numeric' }
    : format === 'long'
      ? { day: 'numeric', month: 'long', year: 'numeric' }
      : { day: 'numeric', month: 'short', year: 'numeric' };
  try {
    return date.toLocaleDateString(currentLocale(), options);
  } catch {
    return date.toLocaleDateString();
  }
}

/** What each macro prints on one page. */
export interface HfValues {
  page: string;
  total: string;
  date: string;
  file: string;
  bates: string;
}

/** The macros a slot can hold, in the order the menu lists them. */
export const HF_MACROS = ['page', 'total', 'date', 'file', 'bates'] as const;
export type HfMacro = (typeof HF_MACROS)[number];

const MACRO_PATTERN = /\{(page|total|date|file|bates)\}/gi;

/** The Bates number itself: padded, prefixed and suffixed. */
export function batesNumber(bates: HfBates, position: number): string {
  const value = bates.start + position * bates.increment;
  const sign = value < 0 ? '-' : '';
  const digits = String(Math.abs(value)).padStart(Math.max(1, bates.digits), '0');
  return `${bates.prefix}${sign}${digits}${bates.suffix}`;
}

/** The pages a saved header and footer goes on, zero-based, through the shared range rules. */
export function hfPages(range: HeaderFooter['range'], total: number): number[] {
  const choice: PageRangeChoice = range.mode === 'all'
    ? { mode: 'all', text: '', subset: 'all', reverse: false }
    : range.mode === 'odd' || range.mode === 'even'
      ? { mode: 'range', text: `1-${total}`, subset: range.mode, reverse: false }
      : { mode: 'range', text: `${range.from}-${range.to}`, subset: 'all', reverse: false };
  return resolvePageRange(choice, total, null).pages;
}

/**
 * The numbers for one page, or null when the header and footer doesn't go on
 * it. `index` is zero-based; `position` counts through the pages in range, in
 * the order they would be printed.
 */
export function hfValues(hf: HeaderFooter, index: number, total: number, file: string, date = new Date()): HfValues | null {
  const order = hfPages(hf.range, total);
  const position = order.indexOf(index);
  if (position < 0) return null;
  const first = hf.numbers.start;
  return {
    page: formatNumber(first + position, hf.numbers.format),
    total: formatNumber(first + order.length - 1, hf.numbers.format),
    date: hfDate(date, hf.date?.format),
    file: file.replace(/\.pdf$/i, ''),
    bates: hf.bates ? batesNumber(hf.bates, position) : '',
  };
}

/** One run of a slot's text: what it says, and how far it is turned. */
export interface HfSegment {
  text: string;
  /** Degrees counter-clockwise, for a Bates stamp set at an angle. */
  turn: number;
}

/** A slot's text with its macros filled in, cut where a macro's own turn starts. */
export function hfSegments(slot: string, values: HfValues, bates: HfBates | null): HfSegment[] {
  const out: HfSegment[] = [];
  let at = 0;
  for (const match of slot.matchAll(MACRO_PATTERN)) {
    const start = match.index ?? 0;
    if (start > at) out.push({ text: slot.slice(at, start), turn: 0 });
    const macro = match[1].toLowerCase() as HfMacro;
    out.push({ text: values[macro], turn: macro === 'bates' && bates ? bates.rotate : 0 });
    at = start + match[0].length;
  }
  if (at < slot.length) out.push({ text: slot.slice(at), turn: 0 });
  // runs that came out empty (an unfilled Bates macro) would leave gaps
  const kept = out.filter((segment) => segment.text !== '');
  return kept.length ? kept : out.slice(0, 1);
}

/** One line of header or footer text, placed in the page's display coordinates. */
export interface HfPlacement {
  /** Which slot it came from, for the preview's own use: 'header-left' and so on. */
  slot: string;
  text: string;
  /** Left edge, centre or right edge of the text, depending on `align`. */
  x: number;
  /** Top or bottom edge of the line, depending on `valign`. Points from the page's top. */
  y: number;
  size: number;
  align: TextAlign;
  valign: 'top' | 'bottom';
  turn: number;
  color: string;
  font: FontFamily;
  family?: string;
  bold: boolean;
  italic: boolean;
}

const SLOT_NAMES: [TextAlign, string][] = [['left', 'left'], ['center', 'center'], ['right', 'right']];

/**
 * Everything the header and footer prints on one page, in display
 * coordinates: points from the top-left corner of the page as it is shown.
 * The window's preview and the PDF itself are both drawn from this, so what
 * the preview shows is what the page gets.
 */
export function hfPlacements(
  hf: HeaderFooter,
  page: { width: number; height: number },
  index: number,
  total: number,
  file: string,
  date = new Date(),
): HfPlacement[] {
  const values = hfValues(hf, index, total, file, date);
  if (!values) return [];
  const { font, margin } = hf;
  const usable = Math.max(0, page.width - margin.left - margin.right);
  const style = { ...base, size: font.size, font: font.font, family: font.family, bold: font.bold, italic: font.italic, color: font.color };
  const out: HfPlacement[] = [];

  for (const [where, slots] of [['header', hf.header], ['footer', hf.footer]] as const) {
    const y = where === 'header' ? margin.top : page.height - margin.bottom;
    const valign = where === 'header' ? 'top' : 'bottom';
    SLOT_NAMES.forEach(([align], i) => {
      const slot = slots[i];
      if (!slot.trim()) return;
      const anchorX = align === 'left' ? margin.left
        : align === 'center' ? margin.left + usable / 2
          : page.width - margin.right;
      const segments = hfSegments(slot, values, hf.bates);
      const place = (text: string, x: number, turn: number, at: string) => out.push({
        slot: at, text, x, y, size: font.size, align: turn ? 'left' : align, valign, turn,
        color: font.color, font: font.font, family: font.family, bold: font.bold, italic: font.italic,
      });
      if (segments.length === 1) {
        place(segments[0].text, anchorX, segments[0].turn, `${where}-${align}`);
        return;
      }
      // several runs (a macro beside plain text, or a turned Bates number):
      // measure them and lay them end to end, so they read as one line
      const widths = segments.map((segment) => measureText({ ...style, text: segment.text }).width);
      const whole = widths.reduce((a, b) => a + b, 0);
      let x = align === 'left' ? anchorX : align === 'center' ? anchorX - whole / 2 : anchorX - whole;
      segments.forEach((segment, n) => {
        place(segment.text, x, segment.turn, `${where}-${align}-${n}`);
        x += widths[n];
      });
    });
  }
  return out;
}
