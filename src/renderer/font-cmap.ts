// SPDX-License-Identifier: GPL-3.0-or-later
// A subsetted font in a real PDF usually carries no cmap table: the PDF
// addresses glyphs by its own character codes, so the program does not need
// one. fontkit then cannot read the program as letters, and an edit falls back
// to a standard font.
//
// The letters and their glyphs are in the file; only the character map is
// missing. The PDF already says how to rebuild it - `/ToUnicode` gives code to
// letter, `/CIDToGIDMap` (or Identity) gives code to glyph - so this writes the
// map back into the sfnt before fontkit sees it.
//
// Nothing here knows about PDFs: it reads and writes a TrueType program.

/** One table in the font's directory. */
interface Table {
  tag: string;
  checksum: number;
  offset: number;
  length: number;
}

const u16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const tagAt = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

function setU16(b: Uint8Array, at: number, v: number) {
  b[at] = (v >>> 8) & 0xff;
  b[at + 1] = v & 0xff;
}
function setU32(b: Uint8Array, at: number, v: number) {
  b[at] = (v >>> 24) & 0xff;
  b[at + 1] = (v >>> 16) & 0xff;
  b[at + 2] = (v >>> 8) & 0xff;
  b[at + 3] = v & 0xff;
}

/** The tables a TrueType or OpenType program carries, in directory order. */
export function tables(sfnt: Uint8Array): Table[] {
  const count = u16(sfnt, 4);
  const out: Table[] = [];
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    out.push({ tag: tagAt(sfnt, at), checksum: u32(sfnt, at + 4), offset: u32(sfnt, at + 8), length: u32(sfnt, at + 12) });
  }
  return out;
}

/** Whether the program has a cmap fontkit can read as Unicode letters. */
export function hasUnicodeCmap(sfnt: Uint8Array): boolean {
  const cmap = tables(sfnt).find((t) => t.tag === 'cmap');
  if (!cmap) return false;
  const base = cmap.offset;
  const count = u16(sfnt, base + 2);
  for (let i = 0; i < count; i++) {
    const at = base + 4 + i * 8;
    const platform = u16(sfnt, at);
    const encoding = u16(sfnt, at + 2);
    // 0/* is Unicode, and 3/1 and 3/10 are Windows Unicode and UCS-4
    if (platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10))) return true;
  }
  return false;
}

/** A format 4 cmap for the letters, which is what every reader understands. */
function format4(pairs: [number, number][]): Uint8Array {
  // one segment per letter keeps the arithmetic obvious; a font that needs
  // thousands of letters gets format 12 instead
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const segCount = sorted.length + 1;
  const endAt = 14;
  const startAt = endAt + segCount * 2 + 2;
  const deltaAt = startAt + segCount * 2;
  const rangeAt = deltaAt + segCount * 2;
  const length = rangeAt + segCount * 2;
  const out = new Uint8Array(length);
  setU16(out, 0, 4);
  setU16(out, 2, length);
  setU16(out, 4, 0);
  setU16(out, 6, segCount * 2);
  const pow2 = Math.floor(Math.log2(segCount));
  setU16(out, 8, 2 * (2 ** pow2));
  setU16(out, 10, pow2);
  setU16(out, 12, segCount * 2 - 2 * (2 ** pow2));
  sorted.forEach(([code, gid], i) => {
    setU16(out, endAt + i * 2, code);
    setU16(out, startAt + i * 2, code);
    // glyph id = code + delta, modulo 65536
    setU16(out, deltaAt + i * 2, (gid - code) & 0xffff);
    setU16(out, rangeAt + i * 2, 0);
  });
  // the closing segment, as the format requires
  setU16(out, endAt + sorted.length * 2, 0xffff);
  setU16(out, startAt + sorted.length * 2, 0xffff);
  setU16(out, deltaAt + sorted.length * 2, 1);
  setU16(out, rangeAt + sorted.length * 2, 0);
  return out;
}

/** A format 12 cmap, for a font whose letters do not fit the 16-bit form. */
function format12(pairs: [number, number][]): Uint8Array {
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const out = new Uint8Array(16 + 12 + sorted.length * 12);
  setU16(out, 0, 12);
  setU16(out, 2, 0);
  setU32(out, 4, out.length);
  setU32(out, 8, 0);
  setU32(out, 12, sorted.length);
  sorted.forEach(([code, gid], i) => {
    const at = 16 + i * 12;
    setU32(out, at, code);
    setU32(out, at + 4, code);
    setU32(out, at + 8, gid);
  });
  return out;
}

/** The cmap table itself: one Unicode subtable, format 4 or 12 as the letters need. */
export function cmapTable(pairs: Map<number, number>): Uint8Array {
  const list = [...pairs.entries()].filter(([code, gid]) => code >= 0 && code <= 0x10ffff && gid > 0);
  const wide = list.some(([code]) => code > 0xffff) || list.length > 2000;
  const sub = wide ? format12(list) : format4(list);
  const out = new Uint8Array(4 + 8 + sub.length);
  setU16(out, 0, 0); // version
  setU16(out, 2, 1); // one subtable
  // platform 3, encoding 1 (Windows BMP) or 10 (UCS-4), both Unicode
  setU16(out, 4, 3);
  setU16(out, 6, wide ? 10 : 1);
  setU32(out, 8, 12);
  out.set(sub, 12);
  return out;
}

function checksum(b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < b.length; i += 4) {
    const word = ((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0);
    sum = (sum + (word >>> 0)) >>> 0;
  }
  return sum;
}

/**
 * The same font program with a cmap added, or replaced. Everything else is
 * copied byte for byte, so the glyphs, the metrics and the name table stay as
 * the file wrote them.
 */

/**
 * A minimal `name` table. A subset written by some producers carries none, and
 * fontkit (and so pdf-lib, which names the font it embeds) throws on the missing
 * table rather than answering, which takes the whole font down with it.
 */
function nameTable(family: string, postscript: string): Uint8Array {
  const entries: [number, string][] = [
    [1, family],
    [2, 'Regular'],
    [4, family],
    [6, postscript],
  ];
  const encoded = entries.map(([id, text]) => {
    const bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) setU16(bytes, i * 2, text.charCodeAt(i));
    return { id, bytes };
  });
  const header = 6 + encoded.length * 12;
  let size = header;
  for (const e of encoded) size += e.bytes.length;
  const out = new Uint8Array(size);
  setU16(out, 0, 0);
  setU16(out, 2, encoded.length);
  setU16(out, 4, header);
  let at = header;
  encoded.forEach((e, i) => {
    const rec = 6 + i * 12;
    setU16(out, rec, 3); // Windows
    setU16(out, rec + 2, 1); // Unicode BMP
    setU16(out, rec + 4, 0x409); // English (US)
    setU16(out, rec + 6, e.id);
    setU16(out, rec + 8, e.bytes.length);
    setU16(out, rec + 10, at - header);
    out.set(e.bytes, at);
    at += e.bytes.length;
  });
  return out;
}

/** A minimal `post` table (version 3: no glyph names), which some readers insist on. */
function postTable(): Uint8Array {
  const out = new Uint8Array(32);
  setU32(out, 0, 0x00030000);
  setU32(out, 4, 0);
  setU16(out, 8, 0xff9c);
  setU16(out, 10, 50);
  return out;
}

export function withCmap(sfnt: Uint8Array, pairs: Map<number, number>, names?: { family: string; postscript: string }): Uint8Array {
  const existing = tables(sfnt);
  const kept = existing.filter((t) => t.tag !== 'cmap');
  // a subset can arrive with no name or post table at all; both are cheap to
  // write and their absence is what makes a reader throw on the font
  if (names && !kept.some((t) => t.tag === 'name')) {
    const data = nameTable(names.family, names.postscript);
    kept.push({ tag: 'name', offset: 0, length: data.length, data } as never);
  }
  if (!kept.some((t) => t.tag === 'post')) {
    const data = postTable();
    kept.push({ tag: 'post', offset: 0, length: data.length, data } as never);
  }
  const cmap = cmapTable(pairs);
  const count = kept.length + 1;
  const directory = 12 + count * 16;
  // table data starts after the directory, each on a four-byte boundary
  let cursor = directory;
  const placed: { tag: string; data: Uint8Array }[] = [];
  for (const t of kept) {
    const data = (t as { data?: Uint8Array }).data ?? sfnt.subarray(t.offset, t.offset + t.length);
    placed.push({ tag: t.tag, data });
    cursor += data.length + ((4 - (data.length % 4)) % 4);
  }
  placed.push({ tag: 'cmap', data: cmap });
  cursor += cmap.length;
  const out = new Uint8Array(cursor);
  out.set(sfnt.subarray(0, 12), 0);
  setU16(out, 4, count);
  const pow2 = Math.floor(Math.log2(count));
  setU16(out, 6, 16 * 2 ** pow2);
  setU16(out, 8, pow2);
  setU16(out, 10, count * 16 - 16 * 2 ** pow2);
  placed.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  let at = directory;
  placed.forEach((t, i) => {
    const dir = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[dir + k] = t.tag.charCodeAt(k);
    setU32(out, dir + 4, checksum(t.data));
    setU32(out, dir + 8, at);
    setU32(out, dir + 12, t.data.length);
    out.set(t.data, at);
    at += t.data.length + ((4 - (t.data.length % 4)) % 4);
  });
  return out;
}

/** The same program without its cmap, which is how most producers write a subset. */
export function withoutCmap(sfnt: Uint8Array): Uint8Array {
  const kept = tables(sfnt).filter((t) => t.tag !== 'cmap');
  const count = kept.length;
  const directory = 12 + count * 16;
  let cursor = directory;
  for (const t of kept) cursor += t.length + ((4 - (t.length % 4)) % 4);
  const out = new Uint8Array(cursor);
  out.set(sfnt.subarray(0, 12), 0);
  setU16(out, 4, count);
  const pow2 = Math.floor(Math.log2(count));
  setU16(out, 6, 16 * 2 ** pow2);
  setU16(out, 8, pow2);
  setU16(out, 10, count * 16 - 16 * 2 ** pow2);
  let at = directory;
  kept.forEach((t, i) => {
    const dir = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[dir + k] = t.tag.charCodeAt(k);
    setU32(out, dir + 4, checksum(sfnt.subarray(t.offset, t.offset + t.length)));
    setU32(out, dir + 8, at);
    setU32(out, dir + 12, t.length);
    out.set(sfnt.subarray(t.offset, t.offset + t.length), at);
    at += t.length + ((4 - (t.length % 4)) % 4);
  });
  return out;
}
