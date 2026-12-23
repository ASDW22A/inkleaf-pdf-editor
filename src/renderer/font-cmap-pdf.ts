// SPDX-License-Identifier: GPL-3.0-or-later
// A PDF that embeds a subset of a font usually writes the program without a
// cmap: the file addresses glyphs by its own codes, so the program does not
// need one. fontkit then cannot read the program as letters, and an edit falls
// back to a standard font.
//
// The PDF already holds both halves of the missing map - `/ToUnicode` says
// which letter each code stands for, and `/CIDToGIDMap` (or Identity) says
// which glyph - so the map can be rebuilt and written back into the program
// (see font-cmap.ts). This finds those two in the file.

import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFArray, PDFNumber } from 'pdf-lib';

const SUBSET_TAG = /^[A-Z]{6}\+/;

/**
 * The PDF's name for a face, without the six-letter subset tag producers add
 * and without the number pdf-lib appends to a face it re-embedded - pdf.js
 * hands the name over in its own shape, and the two have to meet.
 */
const bareName = (name: string) => name.replace(SUBSET_TAG, '').replace(/-\d{4,}$/, '');

/** Reads a stream's bytes, inflated when the file compressed them. */
async function streamBytes(stream: PDFStream): Promise<Uint8Array> {
  let bytes: Uint8Array;
  try {
    bytes = stream.getContents();
  } catch {
    bytes = stream instanceof PDFRawStream ? stream.asUint8Array() : new Uint8Array();
  }
  const filter = String(stream.dict.get(PDFName.of('Filter')) ?? '');
  if (filter.includes('FlateDecode')) {
    try {
      const inflated = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
      bytes = new Uint8Array(await inflated);
    } catch {
      // not inflatable: the bytes as they are
    }
  }
  return bytes;
}

/** `code → letter`, from a `/ToUnicode` CMap. */
export function parseToUnicode(text: string): Map<number, number> {
  const out = new Map<number, number>();
  const hex = (s: string) => parseInt(s, 16);
  const utf16 = (s: string) => {
    let value = '';
    for (let i = 0; i < s.length; i += 4) value += String.fromCharCode(hex(s.slice(i, i + 4)));
    return value.codePointAt(0) ?? 0;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      out.set(hex(pair[1]), utf16(pair[2]));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const from = hex(range[1]);
      const to = hex(range[2]);
      if (range[3]) {
        const start = utf16(range[3]);
        for (let code = from; code <= to && code - from < 65536; code++) out.set(code, start + (code - from));
      } else if (range[4]) {
        const list = [...range[4].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => utf16(m[1]));
        list.forEach((letter, i) => { if (from + i <= to) out.set(from + i, letter); });
      }
    }
  }
  return out;
}

/** Every font dictionary in the file whose name matches, with its Type0 parent. */
function fontDicts(pdf: PDFDocument, name: string): { dict: PDFDict; type0: PDFDict }[] {
  const wanted = bareName(name);
  const found: { dict: PDFDict; type0: PDFDict }[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    const type = object.get(PDFName.of('Type'));
    if (!type || String(type) !== '/Font') continue;
    const base = object.get(PDFName.of('BaseFont'));
    if (!base) continue;
    const name = bareName(String(base).replace(/^\//, ''));
    // the file's own name, the name pdf.js gives the run, or the family it
    // belongs to: any of them is the same face
    if (name !== wanted && !name.startsWith(`${wanted}-`) && !wanted.startsWith(`${name}-`)) continue;
    const subtype = String(object.get(PDFName.of('Subtype')) ?? '');
    if (subtype === '/Type0') {
      const descendants = object.lookup(PDFName.of('DescendantFonts'));
      if (descendants instanceof PDFArray && descendants.size() > 0) {
        const child = descendants.lookup(0);
        if (child instanceof PDFDict) found.push({ dict: child, type0: object });
      }
    } else {
      found.push({ dict: object, type0: object });
    }
  }
  return found;
}

/**
 * `letter → glyph` for the face the PDF calls `name`, rebuilt from the file's
 * own `/ToUnicode` and `/CIDToGIDMap`. Empty when the file does not say enough
 * to rebuild it.
 */
export async function glyphMapFor(pdf: PDFDocument, name: string): Promise<Map<number, number>> {
  for (const { dict, type0 } of fontDicts(pdf, name)) {
    const toUnicode = type0.lookup(PDFName.of('ToUnicode'));
    if (!(toUnicode instanceof PDFStream)) continue;
    const letters = parseToUnicode(new TextDecoder('latin1').decode(await streamBytes(toUnicode)));
    if (!letters.size) continue;
    // code → glyph: Identity, or a two-byte-per-code stream
    let codeToGid: ((code: number) => number) | null = null;
    const map = dict.lookup(PDFName.of('CIDToGIDMap'));
    if (map && String(map) === '/Identity') codeToGid = (code) => code;
    else if (map instanceof PDFStream) {
      const table = await streamBytes(map);
      codeToGid = (code) => (code * 2 + 1 < table.length ? (table[code * 2] << 8) | table[code * 2 + 1] : 0);
    } else if (!map && dict.get(PDFName.of('Subtype')) && String(dict.get(PDFName.of('Subtype'))) === '/CIDFontType2') {
      // a CIDFontType2 with no map is Identity by the specification
      codeToGid = (code) => code;
    }
    if (!codeToGid) continue;
    const out = new Map<number, number>();
    for (const [code, letter] of letters) {
      const gid = codeToGid(code);
      if (gid > 0 && !out.has(letter)) out.set(letter, gid);
    }
    if (out.size) return out;
  }
  return new Map();
}

/** Loads the file only as far as the font dictionaries it needs. */
export async function glyphMapForPdf(pdfBytes: Uint8Array, name: string): Promise<Map<number, number>> {
  try {
    const pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false, throwOnInvalidObject: false });
    return await glyphMapFor(pdf, name);
  } catch {
    return new Map();
  }
}

/** The CID of a glyph, for a font whose numbers the file gives directly. */
export function numberOf(value: unknown): number {
  return value instanceof PDFNumber ? value.asNumber() : 0;
}
