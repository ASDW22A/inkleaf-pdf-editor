// SPDX-License-Identifier: GPL-3.0-or-later
// What a page's fonts are called, and whether they are bold or slanted.
//
// pdf.js fetches a font only when it draws with it: the font lands on the
// page's common objects after the page's operator list has been read, and not
// before. Find, Compare, the AI tools, OCR and Edit text all read pages that
// were never on screen, so asking for a font straight after the text content
// throws, and the run comes back nameless and regular. This is the one place
// that reads a font: the ones pdf.js already has, and for the rest the page's
// operator list is read once and the font is waited for with a bound.
//
// Fonts belong to the document, not to the page, so what a font turns out to
// be is kept per document: the operator list of a page is paid for once per
// font, not once per page.

import type { PDFPageProxy } from './pdf';

export interface FontFacts {
  /** The font's name inside the file, e.g. "ABCDEF+Calibri-Bold". Empty when it never arrived. */
  name: string;
  bold: boolean;
  italic: boolean;
  /**
   * True when the font had not arrived in time. The rest of the answer is a
   * placeholder then, not a fact, and is not kept: the next read asks again.
   */
  missing: boolean;
}

/** How long a read waits for a font pdf.js is still fetching. */
export const FONT_WAIT_MS = 2500;

/** The parts of pdf.js's font object this reads. */
interface FontObject {
  name?: string;
  bold?: boolean;
  black?: boolean;
  italic?: boolean;
  /** The embedded font program, kept because we open files with fontExtraProperties (pdf.ts). */
  data?: Uint8Array;
}

/**
 * Names that hide their weight. URW's bold face for Times is NimbusRomNo9L-Medi
 * (its AFM in urw-base35/gsfonts says Weight: Bold) and NimbusRoman-Medi is the
 * same face under its other name; neither says "bold" anywhere.
 *
 * Nothing else goes in this list. A name table that guesses at weight is how a
 * regular line comes back bold, and a run reported bold that is not bold
 * changes text the user never touched.
 */
const BOLD_NAME = /^NimbusRom(?:an)?(?:No9L)?-Medi$/i;

const BOLD_WORD = /bold|black|heavy|semibold|demi/i;
const ITALIC_WORD = /italic|oblique/i;

/** A subset name ("ABCDEF+Arial") says nothing about the face: read the part after the prefix. */
const withoutPrefix = (name: string) => name.replace(/^[A-Z]{6}\+/, '');

/** Where a font program keeps the tables that say its weight and slant. */
function tables(data: Uint8Array | undefined): { view: DataView; at: Map<string, number> } | null {
  if (!data || data.length < 12) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = view.getUint32(0);
  // 0x00010000 TrueType, 'true', 'OTTO' (CFF outlines in an OpenType wrapper).
  // A collection ('ttcf') holds several faces; there is no one weight to read.
  if (version !== 0x00010000 && version !== 0x74727565 && version !== 0x4f54544f) return null;
  const count = view.getUint16(4);
  if (count === 0 || count > 64) return null;
  const at = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const entry = 12 + i * 16;
    if (entry + 16 > data.length) return null;
    const tag = String.fromCharCode(data[entry], data[entry + 1], data[entry + 2], data[entry + 3]);
    at.set(tag, view.getUint32(entry + 8));
  }
  return { view, at };
}

/**
 * The weight and slant the font program itself declares: OS/2's usWeightClass
 * and fsSelection, and head's macStyle. These are what the font's maker wrote
 * down, so they beat anything guessed from its name.
 */
function programStyle(data: Uint8Array | undefined): { bold?: boolean; italic?: boolean } {
  const sfnt = tables(data);
  if (!sfnt) return {};
  const { view, at } = sfnt;
  const style: { bold?: boolean; italic?: boolean } = {};
  const os2 = at.get('OS/2');
  if (os2 !== undefined && os2 + 64 <= view.byteLength) {
    style.bold = view.getUint16(os2 + 4) >= 600 || (view.getUint16(os2 + 62) & 0x20) !== 0;
    style.italic = (view.getUint16(os2 + 62) & 0x01) !== 0;
  }
  const head = at.get('head');
  if (head !== undefined && head + 46 <= view.byteLength) {
    const macStyle = view.getUint16(head + 44);
    style.bold = style.bold || (macStyle & 0x01) !== 0;
    style.italic = style.italic || (macStyle & 0x02) !== 0;
  }
  return style;
}

/** What one of pdf.js's font objects says. */
function readFont(font: FontObject): FontFacts {
  const name = font.name ?? '';
  // the program first, then pdf.js's own verdict (which it only reaches for a
  // font it had to stand in for), then the name
  const program = programStyle(font.data);
  return {
    name,
    bold: program.bold ?? (font.bold === true || font.black === true || BOLD_WORD.test(name) || BOLD_NAME.test(withoutPrefix(name))),
    italic: program.italic ?? (font.italic === true || ITALIC_WORD.test(name)),
    missing: false,
  };
}

interface FontBook {
  /** What each font turned out to be. A font that never arrived is not in here. */
  facts: Map<string, FontFacts>;
  /** Fonts a page's operator list has already been read for. */
  asked: Set<string>;
}

/** One book per document: the common objects are shared by all of its pages. */
const books = new WeakMap<object, FontBook>();

function bookFor(page: PDFPageProxy): FontBook {
  const key = page.commonObjs as unknown as object;
  let book = books.get(key);
  if (!book) {
    book = { facts: new Map(), asked: new Set() };
    books.set(key, book);
  }
  return book;
}

/** The font, if pdf.js has it right now. */
function loaded(page: PDFPageProxy, name: string): FontObject | null {
  try {
    if (!page.commonObjs.has(name)) return null;
    return (page.commonObjs.get(name) as FontObject | null) ?? null;
  } catch {
    return null;
  }
}

/** The font once pdf.js has it, or null if it does not arrive within the bound. */
function waitFor(page: PDFPageProxy, name: string): Promise<FontObject | null> {
  const common = page.commonObjs;
  const here = loaded(page, name);
  if (here) return Promise.resolve(here);
  return new Promise((resolve) => {
    let settled = false;
    let timer = 0;
    const done = (font: FontObject | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(font);
    };
    timer = setTimeout(() => done(null), FONT_WAIT_MS) as unknown as number;
    try {
      common.get(name, (font: FontObject | null) => done(font ?? null));
    } catch {
      done(null);
    }
  });
}

/**
 * What the named fonts of a page are, waiting for any pdf.js is still
 * fetching. Names come from the page's text content (item.fontName), and the
 * answer is keyed the same way.
 */
export async function pageFontFacts(page: PDFPageProxy, names: Iterable<string>): Promise<Map<string, FontFacts>> {
  const book = bookFor(page);
  const facts = new Map<string, FontFacts>();
  const waiting: string[] = [];
  for (const name of new Set(names)) {
    if (!name) continue;
    const known = book.facts.get(name);
    if (known) {
      facts.set(name, known);
      continue;
    }
    const here = loaded(page, name);
    if (here) {
      const found = readFont(here);
      book.facts.set(name, found);
      facts.set(name, found);
      continue;
    }
    waiting.push(name);
  }
  if (!waiting.length) return facts;

  // A font nobody has asked the page for is only fetched once the page's
  // drawing instructions are read, which is the expensive part (115ms of
  // operator list against 129ms of text for eleven pages), so it is paid once
  // per font that is new to the document rather than once per page.
  if (waiting.some((name) => !book.asked.has(name))) {
    for (const name of waiting) book.asked.add(name);
    await page.getOperatorList().catch(() => undefined);
  }

  const arrived = await Promise.all(waiting.map((name) => waitFor(page, name)));
  waiting.forEach((name, i) => {
    const font = arrived[i];
    const found: FontFacts = font ? readFont(font) : { name: '', bold: false, italic: false, missing: true };
    // a font that did not arrive is not an answer: the next read asks again
    if (!found.missing) book.facts.set(name, found);
    facts.set(name, found);
  });
  return facts;
}
