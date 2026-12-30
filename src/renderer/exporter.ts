// SPDX-License-Identifier: GPL-3.0-or-later
import { t } from '../shared/i18n';
import fontkit from '@pdf-lib/fontkit';
import {
  BlendMode,
  decodePDFRawStream,
  degrees,
  LineCapStyle,
  PDFContentStream,
  popGraphicsState,
  pushGraphicsState,
  setLineWidth,
  setStrokingRgbColor,
  setTextRenderingMode,
  TextRenderingMode,
  PDFName,
  PDFArray,
  PDFDict,
  PDFNumber,
  PDFHexString,
  PDFString,
  PDFRef,
  PDFOperator,
  StandardFonts,
  PDFRawStream,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFFont,
  PDFImage,
  PDFOptionList,
  PDFContext,
  PDFPage,
  PDFRadioGroup,
  PDFTextField,
  rgb,
  RGB,
} from 'pdf-lib';
import { markAlpha } from './mark-alpha';
import { needsRewrite, pdfText } from './pdf-text';
import { core, RedactJob } from './core';
import { clearOwnMarks, contentsNow, describeMarks, flagMarks, keptAsMark, newDrawing, pdfColour, putStreamsFirst, replaceMarkup, replaceNotes, WrittenNotes } from './own-marks';
import { namedDestinations, writeLinks } from './link-file';
import type { LinkSpots } from './link-file';
import { isLink } from './link-targets';
import { removeFromPage } from './other-marks';
import type { EditorDoc } from './document';
import { getFamily } from './custom-fonts';
import {
  activeFace, BASELINE, fitsStandardFont, leadingOf, lineOffsets, lineRuns, lineTarget, lineWidth, loadFontMetrics, measureText,
  needsShaping, prepareFonts, runWidth, shape, standardFontName, boxLines, GlyphPath, TextRun,
} from './fonts';
import type { Face } from './custom-fonts';
import type { FontScript } from './script-fonts';
import { annotBounds, cloudPath, frameToUser, imageLocalSize, inkStrokes, nearestCorner, Point, pressedWidth, rotateVec, spotOnPage, textBounds, textPad, tints } from './geometry';

import { deletesInFileBoxes, placementsOn } from './placement';
import { decorMarks } from './decor';
import { arrowHead, STAMP_BASELINE, stampLayout, UNDERLINE_OFFSET, UNDERLINE_THICKNESS } from './render';
import type { Annot, Box, DocInfo, FieldAnnot, InkStroke, MarkupAnnot, NoteAnnot, OutlineItem, PageRef, StampAnnot, TextStyle } from './types';
import { PDF_LIB_STEP } from './pdf';
import { saveXfa, xfaOf, xfaUnsaveable } from './xfa';

/** pdf-lib's string classes, for reading text it would get wrong (pdf-text.ts). */
const strings = { PDFString, PDFHexString };

export interface ExportResult {
  bytes: Uint8Array;
  warnings: string[];
}

function color(hex: string): RGB {
  return pdfColour(hex);
}

/**
 * A ready-made block of content-stream text that pdf-lib can place among its
 * own operators. pdf-lib only asks an operator for its size and bytes, so a
 * whole pen stroke can travel as one object instead of hundreds. It's built
 * on pdf-lib's operator prototype so pdf-lib's type checks accept it.
 */
function rawOperators(text: string): PDFOperator {
  const bytes = new TextEncoder().encode(text);
  const op = Object.create(PDFOperator.prototype) as PDFOperator & Record<string, unknown>;
  Object.assign(op, {
    name: 'raw',
    args: [],
    sizeInBytes: () => bytes.length,
    copyBytesInto: (buffer: Uint8Array, offset: number) => {
      buffer.set(bytes, offset);
      return bytes.length;
    },
    clone: () => op,
    toString: () => text,
  });
  return op;
}

/** Short number formatting: 0.1 pt is far finer than anyone can see. */
const n1 = (v: number) => {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};
const n3 = (v: number) => String(Math.round(v * 1000) / 1000);

/**
 * A pen stroke as PDF drawing commands: the same midpoint-smoothed curve the
 * screen draws, with each quadratic segment written as the equivalent cubic.
 * Writing the commands directly is several times faster than handing pdf-lib
 * an SVG path to parse.
 */
function inkOperators(strokes: InkStroke[], c: RGB, width: number): PDFOperator {
  let out = `q ${n3(c.red)} ${n3(c.green)} ${n3(c.blue)} RG ${n3(width)} w 1 J 1 j`;
  // quadratic (p, q, e) as a cubic: control points 2/3 of the way to q
  const curve = ([px, py]: Point, [qx, qy]: Point, [ex, ey]: Point) =>
    `${n1(px + (2 / 3) * (qx - px))} ${n1(py + (2 / 3) * (qy - py))} ${n1(ex + (2 / 3) * (qx - ex))} ${n1(ey + (2 / 3) * (qy - ey))} ${n1(ex)} ${n1(ey)} c`;
  for (const { points, pressure } of strokes) {
    if (!points.length) continue;
    const start = `${n1(points[0][0])} ${n1(points[0][1])} m`;
    if (points.length === 1) {
      out += `\n${pressure ? `${n3(pressedWidth(width, pressure[0]))} w ` : ''}${start} ${n1(points[0][0] + 0.01)} ${n1(points[0][1])} l S`;
      continue;
    }
    const mid = (i: number): Point => [(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2];
    const last = points[points.length - 1];
    if (pressure) {
      // each piece stroked on its own, as wide as the pressure at its middle
      let from = points[0];
      for (let i = 1; i < points.length - 1; i++) {
        const to = mid(i);
        out += `\n${n3(pressedWidth(width, pressure[i]))} w ${n1(from[0])} ${n1(from[1])} m ${curve(from, points[i], to)} S`;
        from = to;
      }
      out += `\n${n3(pressedWidth(width, pressure[points.length - 1]))} w ${n1(from[0])} ${n1(from[1])} m ${n1(last[0])} ${n1(last[1])} l S`;
      continue;
    }
    out += `\n${start}`;
    let from = points[0];
    for (let i = 1; i < points.length - 1; i++) {
      const to = mid(i);
      out += `\n${curve(from, points[i], to)}`;
      from = to;
    }
    out += `\n${n1(last[0])} ${n1(last[1])} l S`;
  }
  return rawOperators(`${out} Q`);
}

/** Pen strokes as an SVG path in pdf-lib's flipped-y convention. */
function strokePath(points: [number, number][]): string {
  const p = (x: number, y: number) => `${x.toFixed(2)} ${(-y).toFixed(2)}`;
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M ${p(x, y)} L ${p(x + 0.01, y)}`;
  }
  let d = `M ${p(...points[0])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    d += ` Q ${p(x, y)} ${p((x + nx) / 2, (y + ny) / 2)}`;
  }
  return d + ` L ${p(...points[points.length - 1])}`;
}

/** The parts of pdf-lib's font embedder that shaped text works with. */
type ShapedEmbedder = {
  font: Parameters<typeof shape>[0];
  used: Map<number, { id: number }>;
  glyphCache: { access(): unknown[]; invalidate(): void };
  serializeFont(): Promise<Uint8Array>;
  embedIntoContext(context: PDFContext, ref?: PDFRef): Promise<PDFRef>;
};

/**
 * The codes a shaped font's text is written with. A font's text map holds one
 * line per glyph, but one glyph can draw more than one letter: Arabic letters
 * share a dotless shape and differ by the dots drawn over it, so س and ش reach
 * the same glyph. Each distinct glyph-and-letters pair therefore gets a code of
 * its own, and the font is told which glyph each code draws (CIDToGIDMap) and
 * which letters it stands for (ToUnicode). Both are written by shapedFont()
 * once the text is drawn, in place of the one-to-one map pdf-lib would write.
 */
type ShapedCodes = {
  /** `${glyph id}|${letters}` -> code */
  codes: Map<string, number>;
  /** By code, counting from one: the glyph it draws and its width in thousandths. */
  glyphs: { id: number; width: number }[];
  /** By code, counting from one: the letters it stands for, empty for a dot or a mark. */
  letters: number[][];
};

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

/**
 * Replaces the text map and the code-to-glyph table of an embedded shaped
 * font with the ones its codes were handed out by. Without this the map has
 * one line per glyph, so a letter whose glyph is shared with another (س, drawn
 * with the same dotless shape as ش) would be read back as whichever of the two
 * came first, and the text layer would no longer say what the page shows.
 */
function shapedFont(context: PDFContext, fontRef: PDFRef, table: ShapedCodes) {
  const font = context.lookup(fontRef);
  if (!(font instanceof PDFDict)) return;
  const descendants = context.lookup(font.get(PDFName.of('DescendantFonts')) as PDFRef);
  if (!(descendants instanceof PDFArray)) return;
  const cidFont = context.lookup(descendants.get(0) as PDFRef);
  if (!(cidFont instanceof PDFDict)) return;

  // two bytes per code, the glyph it draws: code 0 is unused, so it maps to
  // the empty glyph and nothing else does
  const map = new Uint8Array((table.glyphs.length + 1) * 2);
  table.glyphs.forEach((glyph, i) => {
    const at = (i + 1) * 2;
    map[at] = (glyph.id >> 8) & 0xff;
    map[at + 1] = glyph.id & 0xff;
  });
  cidFont.set(PDFName.of('CIDToGIDMap'), context.register(context.flateStream(map)));

  // every code is used, and they run from one without a gap, so one run of
  // widths covers them all
  const widths = table.glyphs.map((glyph) => Math.round(glyph.width * 1000) / 1000);
  cidFont.set(PDFName.of('W'), context.obj([1, widths]));

  const lines = table.letters.flatMap((letters, i) => (letters.length ? [`<${hex4(i + 1)}> <${letters.map(hex4).join('')}>`] : []));
  const cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo <<\n  /Registry (Adobe)\n  /Ordering (UCS)\n  /Supplement 0\n>> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000><FFFF>\nendcodespacerange\n'
    + `${lines.length} beginbfchar\n${lines.join('\n')}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  const stream = context.flateStream(cmap);
  const existing = font.get(PDFName.of('ToUnicode'));
  // the map pdf-lib wrote is replaced where it stands, so nothing is left over
  if (existing instanceof PDFRef) context.assign(existing, stream);
  else font.set(PDFName.of('ToUnicode'), context.register(stream));
}

/**
 * The code one glyph is drawn with, made the first time that glyph is reached
 * with those letters. A glyph reached with a different letter (س beside ش)
 * gets a code of its own, which is what keeps the two apart in the text layer.
 */
function codeFor(table: ShapedCodes, glyph: { id: number; advanceWidth: number; codePoints: number[] }, k: number): number {
  const letters = glyph.codePoints ?? [];
  const key = `${glyph.id}|${letters.join(',')}`;
  let code = table.codes.get(key);
  if (!code) {
    code = table.glyphs.length + 1;
    table.codes.set(key, code);
    table.glyphs.push({ id: glyph.id, width: glyph.advanceWidth * k });
    table.letters.push([...letters]);
  }
  return code;
}

/**
 * A glyph that draws no letter of its own, filled as a shape instead of shown
 * as text. Arabic letters share their dotless bodies and differ by the dots
 * drawn over them, so the dots are glyphs apart from the letter they belong
 * to; written as text they would need a character each in the text layer, and
 * a reader that finds none there makes one up from the code. Filled as a
 * shape they are ink on the page, and the text layer is the letters alone.
 *
 * `matrix` takes font units to the page, so the dots land exactly where the
 * glyph would have been drawn.
 */
function shapeOperators(glyph: { path?: GlyphPath }, matrix: number[], bold: boolean): PDFOperator | null {
  const [a, b, c, d, e, f] = matrix.map((v) => Math.round(v * 1000) / 1000);
  const parts: string[] = [];
  let [cx, cy] = [0, 0];
  for (const { command, args } of glyph.path?.commands ?? []) {
    if (command === 'moveTo' || command === 'lineTo') {
      parts.push(`${n3(args[0])} ${n3(args[1])} ${command === 'moveTo' ? 'm' : 'l'}`);
      [cx, cy] = [args[0], args[1]];
    } else if (command === 'quadraticCurveTo') {
      // the cubic that draws the same curve: control points 2/3 of the way
      const [qx, qy, x, y] = args;
      const c1 = [cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy)];
      const c2 = [x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y)];
      parts.push(`${n3(c1[0])} ${n3(c1[1])} ${n3(c2[0])} ${n3(c2[1])} ${n3(x)} ${n3(y)} c`);
      [cx, cy] = [x, y];
    } else if (command === 'bezierCurveTo') {
      parts.push(`${n3(args[0])} ${n3(args[1])} ${n3(args[2])} ${n3(args[3])} ${n3(args[4])} ${n3(args[5])} c`);
      [cx, cy] = [args[4], args[5]];
    } else if (command === 'closePath') parts.push('h');
  }
  if (!parts.length) return null;
  // filled, and outlined as well when bold is being imitated, in the colour,
  // opacity and line width already set for the run
  return rawOperators(`q ${n3(a)} ${n3(b)} ${n3(c)} ${n3(d)} ${n3(e)} ${n3(f)} cm ${parts.join(' ')} ${bold ? 'B' : 'f'} Q`);
}

/**
 * True when the letters a reader will find in the text layer are the letters
 * that were typed. Either order is accepted: a right-to-left run is written in
 * visual order, and which way its codes run is the shaper's business. A letter
 * that is missing, doubled or swapped for another fails, which is what a
 * search for the word would do too.
 */
function sameLetters(typed: string, produced: string[]): boolean {
  const got = produced.join('');
  return got === typed || [...got].reverse().join('') === typed;
}

/**
 * True when the font can write these letters, so a reader can get them back.
 * A standard font refuses what it cannot encode; an embedded one is asked for
 * its character set, because it will happily draw a blank for a letter it does
 * not have.
 */
function encodable(font: PDFFont, text: string): boolean {
  try {
    font.encodeText(text.replace(/\n/g, ''));
  } catch {
    return false;
  }
  // fontkit lists a font's characters as an Array; an earlier fontkit, and
  // pdf-lib's own embedders, give a Set. Reading only one of the two shapes
  // threw inside a save that was meant to stop and ask.
  const fk = (font as unknown as { embedder?: { font?: { characterSet?: Set<number> | number[] } } }).embedder?.font;
  if (!fk?.characterSet) return true;
  const set = fk.characterSet;
  const has = Array.isArray(set) ? (cp: number) => set.includes(cp) : (cp: number) => (set as Set<number>).has(cp);
  return [...text].every((ch) => /\s/.test(ch) || has(ch.codePointAt(0)!));
}

/** Everything that needs per-file caching while one PDF is being written. */
class Writer {
  private fonts = new Map<string, PDFFont>();
  private custom = new Map<string, PDFFont>();
  /** The codes each shaped face's text is written with, by face. */
  private shaped = new Map<string, ShapedCodes>();
  private unicode: PDFFont | null = null;
  private images = new Map<string, PDFImage>();
  readonly warnings = new Set<string>();
  /** Pages given InkLeaf marks that can be read back (own-marks.ts). */
  markedPages = 0;
  /** The comments this save writes, so a reply can point at the one it answers (own-marks.ts). */
  readonly notes = new WrittenNotes();

  constructor(private out: PDFDocument, private doc: EditorDoc, private options: ExportOptions = {}) {}

  async unicodeFont(): Promise<PDFFont> {
    if (!this.unicode) {
      const bytes = await (await fetch('./assets/fonts/DejaVuSans.ttf')).arrayBuffer();
      this.unicode = await this.out.embedFont(bytes, { subset: true });
    }
    return this.unicode;
  }

  /**
   * The font to write `style` in, and whether bold or italic has to be
   * imitated because the chosen face doesn't come in that style.
   */
  async font(style: TextStyle): Promise<{ font: PDFFont; fakeBold: boolean; fakeItalic: boolean }> {
    const custom = activeFace(style);
    if (custom?.face.bytes) {
      let embedded = this.custom.get(custom.face.key);
      if (!embedded) {
        embedded = await this.out.embedFont(custom.face.bytes, { subset: true });
        this.custom.set(custom.face.key, embedded);
      }
      return { font: embedded, fakeBold: style.bold && !custom.face.bold, fakeItalic: style.italic && !custom.face.italic };
    }
    if (style.family) {
      const family = getFamily(style.family);
      this.warnings.add(t('Some text couldn’t use {font} (it doesn’t have every letter typed), so it was saved in a standard font.', { font: family?.name ?? t('its chosen font') }));
    } else {
      // the line's own font is in the file but couldn't be reused (a subset
      // with no character map, a letter the subset lacks): name it, so the
      // save never swaps a font without saying so
      const unkept = (style as TextStyle & { unkeptFont?: string }).unkeptFont;
      if (unkept) {
        this.warnings.add(t('An edited line kept in {font} couldn’t be written in that font, so it was saved in a standard one.', { font: unkept.replace(/^[A-Z]{6}\+/, '') }));
      }
    }
    return { font: await this.standardFont(style), fakeBold: false, fakeItalic: false };
  }

  /**
   * The font one piece of a line is drawn in: the face the piece belongs to,
   * embedded as it is, or the standard font for the letters that face does not
   * have. Nothing is swapped for the whole line over one word.
   */
  private async runFont(a: TextStyle, run: TextRun): Promise<PDFFont> {
    if (run.face?.bytes) {
      let embedded = this.custom.get(run.face.key);
      if (!embedded) {
        embedded = await this.out.embedFont(run.face.bytes, { subset: true });
        this.custom.set(run.face.key, embedded);
      }
      return embedded;
    }
    return this.standardFont({ ...a, family: undefined, text: run.text });
  }

  /**
   * Draws one line of justified text: its words are laid out one after another
   * and the room left over is shared out between them, so the line ends on the
   * block's edge. Gives back false when there is nothing to spread between (one
   * word, or no room), and the caller draws the line as it is.
   */
  private async spreadLine(
    page: PDFPage,
    a: Annot & TextStyle & { x: number; y: number; angle: number },
    line: string,
    target: number,
    start: number,
    baseline: number,
    ink: RGB,
    opacity: number,
    fakeItalic: boolean,
  ): Promise<boolean> {
    const words = line.split(/(\s+)/).filter((part) => part.length > 0);
    const gaps = words.filter((part) => /^\s+$/.test(part)).length;
    if (!gaps) return false;
    const extra = (target - lineWidth(a, line, a.size)) / gaps;
    let cursor = start;
    for (const word of words) {
      if (/^\s+$/.test(word)) {
        cursor += lineWidth(a, word, a.size) + extra;
        continue;
      }
      for (const run of lineRuns(a, word)) {
        if (run.text.trim()) {
          const [x, y] = frameToUser(a, cursor, baseline);
          page.drawText(run.text, {
            x, y, size: a.size, font: await this.runFont(a, run), color: ink, opacity,
            rotate: degrees(a.angle),
            xSkew: degrees(fakeItalic ? 12 : 0),
          });
        }
        cursor += runWidth(a, run, a.size);
      }
    }
    return true;
  }

  private async standardFont(style: TextStyle): Promise<PDFFont> {
    if (!fitsStandardFont(style, style.text)) {
      if (style.bold || style.italic || style.font !== 'sans') {
        this.warnings.add(t('Some text uses characters the built-in PDF fonts can’t show, so it was saved in DejaVu Sans instead.'));
      }
      return this.unicodeFont();
    }
    const name = standardFontName(style);
    if (!this.fonts.has(name)) this.fonts.set(name, await this.out.embedFont(name));
    return this.fonts.get(name)!;
  }

  async standard(name: StandardFonts): Promise<PDFFont> {
    if (!this.fonts.has(name)) this.fonts.set(name, await this.out.embedFont(name));
    return this.fonts.get(name)!;
  }

  /**
   * Text that mixes fonts or directions (any script beyond Western European
   * letters): each line is drawn run by run, in visual order, with complex
   * scripts shaped glyph by glyph.
   */
  private async drawMixedText(page: PDFPage, a: Annot & TextStyle & { x: number; y: number; angle: number }) {
    const lines = boxLines(a);
    const { width, height } = measureText(a);
    const offsets = lineOffsets(a, width);
    const opacity = a.opacity ?? 1;
    const ink = color(a.color);
    if (a.background) {
      const pad = textPad(a);
      const [x, y] = frameToUser(a, -pad, height + pad);
      page.drawRectangle({ x, y, width: width + pad * 2, height: height + pad * 2, color: color(a.background), opacity, rotate: degrees(a.angle) });
    }
    if (a.border && a.border.width > 0) {
      const pad = textPad(a);
      const [x, y] = frameToUser(a, -pad, height + pad);
      page.drawRectangle({
        x, y, width: width + pad * 2, height: height + pad * 2,
        borderColor: color(a.border.color), borderWidth: a.border.width, opacity, rotate: degrees(a.angle),
      });
    }
    const missing = new Set<FontScript>();
    // True when a run's codes would not give its letters back. Each run is
    // judged on its own: a line that mixes directions is written run by run in
    // visual order while it was typed in reading order, so the line as a whole
    // is neither the typed string nor its reverse, and comparing it whole
    // would refuse a line that reads back perfectly well.
    let unreadable = false;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]) continue;
      const baseline = i * a.size * leadingOf(a) + a.size * BASELINE;
      const drawn = await this.drawLine(page, a, lines[i], (dx) => frameToUser(a, offsets[i] + dx, baseline), ink, opacity);
      if (drawn.unreadable) unreadable = true;
      for (const script of drawn.missing) missing.add(script);
      if (a.underline) {
        const under = i * a.size * leadingOf(a) + a.size * (BASELINE + UNDERLINE_OFFSET + UNDERLINE_THICKNESS / 2);
        const lw = lineWidth(a, lines[i], a.size);
        const [x1, y1] = frameToUser(a, offsets[i], under);
        const [x2, y2] = frameToUser(a, offsets[i] + lw, under);
        page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: Math.max(0.5, a.size * UNDERLINE_THICKNESS), color: ink, opacity });
      }
    }
    // a run whose letters did not become codes is shapes alone: the glyphs
    // were drawn, and nothing in the file says what they are. A run whose codes
    // stand for other letters is worse than that, because the file says
    // something the page does not. Both are the same harm to the person
    // searching for the words, and both stop the save.
    if (unreadable) {
      // the same harm as a missing face, by another road: the words are drawn
      // and nothing in the file says what they are
      if (!this.options.allowUnsearchableText) throw new UnreadableTextError(1);
      this.warnings.add(t('Some text was saved as shapes, so its words cannot be searched or copied.'));
    }
    if (missing.size) {
      // a face that never arrived would be swapped for one with none of these
      // letters: the words would be drawn as boxes and saved as glyphs no
      // other reader can find, so the save stops here and asks
      if (!this.options.allowUnsearchableText) throw new MissingFaceError([...missing]);
      this.warnings.add(t('Some text needs a language pack that couldn’t be downloaded, so its words will not be searchable. Save again once you are online to fix it.'));
    }
  }

  /**
   * One line of text, drawn run by run in visual order, with complex scripts
   * shaped glyph by glyph. `origin` gives the page point `dx` points along the
   * line from where it starts, on its baseline, so a line inside a turned box
   * and a line on a turned stamp both land where their own frames say.
   *
   * Says whether a reader will find the letters that were typed, and which
   * faces were still missing, so the caller can stop the save and ask.
   */
  private async drawLine(
    page: PDFPage,
    style: TextStyle & { angle: number },
    line: string,
    origin: (dx: number) => Point,
    ink: RGB,
    opacity: number,
  ): Promise<{ unreadable: boolean; missing: FontScript[] }> {
    const runs = lineRuns(style, line);
    let cursor = 0;
    const placed = runs.map((run) => {
      const w = runWidth(style, run, style.size);
      const [x, y] = origin(cursor);
      cursor += w;
      return { run, x, y };
    });
    // A line is drawn in visual order but the text layer is read in reading
    // order: each run keeps the place it was drawn in and is written in the
    // order it was typed, so `إيجار شقة` saves as those two words, not
    // `شقة إيجار`.
    if (placed.some((p) => p.run.rtl)) placed.sort((l, r) => (l.run.logicalIndex ?? 0) - (r.run.logicalIndex ?? 0));
    let unreadable = false;
    const missing = new Set<FontScript>();
    for (const { run, x, y } of placed) {
      // what the file's text layer will say for this run: the letters its
      // codes carry (the ToUnicode line shapedFont() writes), or the letters
      // a plain drawText hands the font
      let got: string[] = [];
      if (run.face?.bytes) {
        const fakeBold = style.bold && !run.face.bold;
        const fakeItalic = style.italic && !run.face.italic;
        const drawn = await this.drawShapedRun(page, run, await this.faceFont(run.face), { x, y, size: style.size, angle: style.angle, ink, opacity, fakeBold, fakeItalic });
        got = drawn.letters;
        // a box on the page under letters the file claims to hold is the
        // same harm as a missing face, so it stops the save too
        if (drawn.boxes) unreadable = true;
      } else if (run.text.trim()) {
        if (run.pending) missing.add(run.pending);
        const font = await this.standardFont({ ...style, text: run.text });
        // a font that cannot encode these letters draws glyphs with nothing
        // to map back: the words are on the page and unreadable in the file,
        // which is the same harm as a missing face and counted the same way
        if (encodable(font, run.text)) {
          page.drawText(run.text, { x, y, size: style.size, font, color: ink, opacity, rotate: degrees(style.angle) });
          got = [...run.text].filter((ch) => /[\p{L}\p{M}]/u.test(ch));
        }
      }
      const want = [...run.text].filter((ch) => /[\p{L}\p{M}]/u.test(ch)).join('');
      if (want && !sameLetters(want, got)) unreadable = true;
    }
    return { unreadable, missing: [...missing] };
  }

  /**
   * Draws one shaped run. Each glyph is placed exactly where the shaper put
   * it: advances that differ from the font's own widths (kerning, joined
   * Arabic letters) become TJ adjustments, and marks that sit above or
   * below a letter (Hindi vowel signs, Arabic vowels) use text rise.
   */
  private async drawShapedRun(page: PDFPage, run: TextRun, font: PDFFont, o: {
    x: number; y: number; size: number; angle: number; ink: RGB; opacity: number; fakeBold: boolean; fakeItalic: boolean;
  }): Promise<{ codes: number; letters: string[]; boxes: number }> {
    const embedder = (font as unknown as { embedder: ShapedEmbedder }).embedder;
    const fk = embedder.font;
    const shaped = shape(fk, run.text, run.rtl);
    const table = this.shapedTable(run.face!);
    const k = 1000 / fk.unitsPerEm;
    const s = o.size / fk.unitsPerEm;
    const context = this.out.context;
    const items: (PDFHexString | number)[] = [];
    let codes = 0;
    // what the text map will say this run's codes stand for
    const letters: string[] = [];
    // glyphs drawn as .notdef: the font has no shape for that letter, so the
    // page shows a box while the text layer says the letter was written
    let boxes = 0;
    const ops: PDFOperator[] = [];
    const shapes: PDFOperator[] = [];
    const num = (n: number) => Math.round(n * 1000) / 1000;
    const flush = () => {
      if (items.length) ops.push(PDFOperator.of('TJ' as never, [context.obj(items.splice(0))]));
    };
    const r = (o.angle * Math.PI) / 180;
    const skew = o.fakeItalic ? Math.tan((12 * Math.PI) / 180) : 0;
    const [cos, sin] = [Math.cos(r), Math.sin(r)];
    const [across, down] = [-sin + skew * cos, cos + skew * sin];
    // where the pen is along the baseline, in points, and the rise above it
    let pen = 0;
    let rise = 0;
    shaped.glyphs.forEach((glyph, i) => {
      const p = shaped.positions[i];
      const id = glyph.id;
      if (id === 0) boxes++;
      if (!embedder.used.has(id)) embedder.used.set(id, glyph);
      const at = pen + p.xOffset * s;
      pen += p.xAdvance * s;
      const wantRise = p.yOffset * k * o.size / 1000;
      if (!glyph.codePoints?.length) {
        // a glyph that draws no letter (the dots over an Arabic letter are a
        // glyph apart from it) goes down as a shape: the text layer then holds
        // the letters and nothing else
        const shape = shapeOperators(glyph, [s * cos, s * sin, s * across, s * down, at * cos + wantRise * across + o.x, at * sin + wantRise * down + o.y], o.fakeBold);
        if (shape) shapes.push(shape);
        return;
      }
      const code = codeFor(table, glyph, k);
      letters.push(...(table.letters[code - 1] ?? []).map((cp) => String.fromCodePoint(cp)));
      if (Math.abs(wantRise - rise) > 1e-4) {
        flush();
        ops.push(PDFOperator.of('Ts' as never, [context.obj(num(wantRise))]));
        rise = wantRise;
      }
      // TJ numbers move left by thousandths of the font size
      if (p.xOffset) items.push(num(-p.xOffset * k));
      items.push(PDFHexString.of(hex4(code)));
      codes++;
      const extra = p.xAdvance - p.xOffset - glyph.advanceWidth;
      if (Math.abs(extra) > 0.01) items.push(num(-extra * k));
    });
    flush();
    (font as unknown as { modified: boolean }).modified = true;

    const fontKey = (page as unknown as { node: { newFontDictionary(n: string, r: PDFRef): PDFName } }).node.newFontDictionary(font.name, font.ref);
    const gsKey = (page as unknown as { maybeEmbedGraphicsState(o: { opacity?: number; borderOpacity?: number }): string | undefined })
      .maybeEmbedGraphicsState({ opacity: o.opacity, borderOpacity: o.opacity });
    page.pushOperators(
      pushGraphicsState(),
      ...(gsKey ? [PDFOperator.of('gs' as never, [gsKey])] : []),
      PDFOperator.of('BT' as never),
      PDFOperator.of('Tf' as never, [fontKey, context.obj(o.size)]),
      PDFOperator.of('rg' as never, [context.obj(o.ink.red), context.obj(o.ink.green), context.obj(o.ink.blue)]),
      ...(o.fakeBold ? [
        PDFOperator.of('Tr' as never, [context.obj(2)]),
        PDFOperator.of('RG' as never, [context.obj(o.ink.red), context.obj(o.ink.green), context.obj(o.ink.blue)]),
        PDFOperator.of('w' as never, [context.obj(num(o.size * 0.035))]),
      ] : []),
      // rotation, then the slant for imitated italic, then the position
      PDFOperator.of('Tm' as never, [cos, sin, num(-sin + skew * cos), num(cos + skew * sin), num(o.x), num(o.y)].map((v) => context.obj(num(v)))),
      ...ops,
      PDFOperator.of('ET' as never),
      ...shapes,
      popGraphicsState(),
    );
    return { codes, letters, boxes };
  }

  async drawStamp(page: PDFPage, a: StampAnnot) {
    const labelStyle = { font: 'sans' as const, bold: true, italic: false, color: a.color };
    const dateStyle = { font: 'sans' as const, bold: false, italic: false, color: a.color };
    // The faces a stamp's words need, before its box is measured: a stamp's
    // label can be in any script the person types (an Arabic "مدفوع", say),
    // and the width it is centred by has to be the width it is drawn at.
    await prepareFonts(labelStyle, a.label);
    if (a.date) await prepareFonts(dateStyle, a.date);
    const L = stampLayout(a);
    const c = color(a.color);
    const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
    // a point in the stamp's own frame (y down from its centre) in user space
    const at = (lx: number, ly: number) => {
      const [dx, dy] = rotateVec(lx, -ly, a.angle);
      return { x: cx + dx, y: cy + dy };
    };
    const inset = L.border / 2;
    const w = L.lw - L.border, h = L.lh - L.border, r = Math.min(L.radius, w / 2, h / 2);
    const x0 = -L.lw / 2 + inset, y0 = -L.lh / 2 + inset;
    // rounded rectangle in pdf-lib's SVG convention (y down), around the centre
    const path = `M ${x0 + r} ${y0} H ${x0 + w - r} Q ${x0 + w} ${y0} ${x0 + w} ${y0 + r} V ${y0 + h - r} Q ${x0 + w} ${y0 + h} ${x0 + w - r} ${y0 + h} H ${x0 + r} Q ${x0} ${y0 + h} ${x0} ${y0 + h - r} V ${y0 + r} Q ${x0} ${y0} ${x0 + r} ${y0} Z`;
    page.drawSvgPath(path, { x: cx, y: cy, rotate: degrees(a.angle), color: c, opacity: 0.07, borderColor: c, borderWidth: L.border, borderOpacity: 0.92 });

    const missing = new Set<FontScript>();
    let unreadable = false;
    // A stamp's words go through the same drawing as a text box's, so they
    // save in whatever script they are written in instead of stopping the
    // save: the standard fonts can only write Western European letters, and
    // a date line in the machine's own language is enough to break that.
    const line = async (text: string, style: typeof labelStyle, size: number, mid: number, width: number) => {
      const drawn = await this.drawLine(page, { ...style, text, size, angle: a.angle }, text, (dx) => {
        const p = at(-width / 2 + dx, mid + size * STAMP_BASELINE);
        return [p.x, p.y];
      }, c, 0.92);
      if (drawn.unreadable) unreadable = true;
      for (const script of drawn.missing) missing.add(script);
    };
    await line(a.label, labelStyle, L.labelSize, L.labelMid, L.labelWidth);
    if (a.date) await line(a.date, dateStyle, L.dateSize, L.dateMid, L.dateWidth);

    // words on a stamp are words in the file like any other: drawn as boxes,
    // or with nothing in the text layer to find them by, they stop the save
    // the same way a text box's do
    if (unreadable) {
      if (!this.options.allowUnsearchableText) throw new UnreadableTextError(1);
      this.warnings.add(t('Some text was saved as shapes, so its words cannot be searched or copied.'));
    }
    if (missing.size) {
      if (!this.options.allowUnsearchableText) throw new MissingFaceError([...missing]);
      this.warnings.add(t('Some text needs a language pack that couldn’t be downloaded, so its words will not be searchable. Save again once you are online to fix it.'));
    }
  }

  async image(assetId: string): Promise<PDFImage | null> {
    if (this.images.has(assetId)) return this.images.get(assetId)!;
    const asset = this.doc.assets.get(assetId);
    if (!asset) return null;
    const bytes = await (await fetch(asset.dataUrl)).arrayBuffer();
    const image = asset.dataUrl.startsWith('data:image/jpeg')
      ? await this.out.embedJpg(bytes)
      : await this.out.embedPng(bytes);
    this.images.set(assetId, image);
    return image;
  }

  /**
   * The embedded copy of a face for shaped text (one per face per file).
   * pdf-lib writes the font dictionary, widths and text-extraction map for
   * just the glyphs used; HarfBuzz makes the font file itself (subset.ts).
   */
  private shapedTable(face: Face): ShapedCodes {
    let table = this.shaped.get(face.key);
    if (!table) {
      table = { codes: new Map(), glyphs: [], letters: [] };
      this.shaped.set(face.key, table);
    }
    return table;
  }

  private async faceFont(face: Face): Promise<PDFFont> {
    const key = `shaped:${face.key}`;
    let embedded = this.custom.get(key);
    if (!embedded) {
      embedded = await this.out.embedFont(face.bytes!, { subset: false });
      const used = new Map<number, { id: number }>();
      const embedder = (embedded as unknown as { embedder: ShapedEmbedder }).embedder;
      embedder.used = used;
      embedder.glyphCache = { access: () => [...used.values()].sort((a, b) => a.id - b.id), invalidate: () => {} };
      const bytes = face.bytes!;
      embedder.serializeFont = async () => (await import('./subset')).subsetFont(bytes, used.keys());
      // the font is written when the file is saved, after every page has drawn
      // its text, so the map is made from the codes by then
      const table = this.shapedTable(face);
      const embed = embedder.embedIntoContext.bind(embedder);
      embedder.embedIntoContext = async (context: PDFContext, ref?: PDFRef) => {
        const fontRef = await embed(context, ref);
        shapedFont(context, fontRef, table);
        return fontRef;
      };
      this.custom.set(key, embedded);
    }
    return embedded;
  }

  async drawText(page: PDFPage, a: Annot & TextStyle & { x: number; y: number; angle: number }) {
    if (needsShaping(a.text)) {
      await prepareFonts(a, a.text);
      return this.drawMixedText(page, a);
    }
    const lines = boxLines(a);
    // A line the chosen face only partly covers - the file's own font is a
    // subset and the edit typed letters it does not hold - is drawn in pieces:
    // the letters the face has stay in it and the rest go in the standard font,
    // exactly as the screen shows them. The whole line is not moved into
    // another face because of one word.
    const mixed = lines.some((line) => lineRuns(a, line).length > 1);
    // the annot-wide font is what a line of one face is drawn with, so it is
    // only asked for when such a line is there: asking for it over a mixed
    // line would name a font switch that is not made
    const whole = mixed && lines.every((line) => lineRuns(a, line).length > 1) ? null : await this.font(a);
    const font = whole?.font ?? null;
    const fakeBold = whole?.fakeBold ?? false;
    const fakeItalic = whole?.fakeItalic ?? false;
    const { width, height } = measureText(a);
    const offsets = lineOffsets(a, width);
    const opacity = a.opacity ?? 1;
    const ink = color(a.color);

    if (a.background) {
      const pad = textPad(a);
      const [x, y] = frameToUser(a, -pad, height + pad);
      page.drawRectangle({ x, y, width: width + pad * 2, height: height + pad * 2, color: color(a.background), opacity, rotate: degrees(a.angle) });
    }

    // A Text box's frame: the same box the background fills, stroked into the
    // page itself, so the border is part of the file and prints with it.
    if (a.border && a.border.width > 0) {
      const pad = textPad(a);
      const [x, y] = frameToUser(a, -pad, height + pad);
      page.drawRectangle({
        x, y, width: width + pad * 2, height: height + pad * 2,
        borderColor: color(a.border.color), borderWidth: a.border.width, opacity, rotate: degrees(a.angle),
      });
    }

    // Bold a face doesn't have is imitated the usual way, by outlining the
    // letters as well as filling them; italic by slanting them 12°.
    if (fakeBold) {
      page.pushOperators(
        pushGraphicsState(),
        setTextRenderingMode(TextRenderingMode.FillAndOutline),
        setLineWidth(a.size * 0.035),
        setStrokingRgbColor(ink.red, ink.green, ink.blue),
      );
    }
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]) continue;
      const baseline = i * a.size * leadingOf(a) + a.size * BASELINE;
      // Justified text reaches both edges of its block in the file, not only on
      // the screen: every line but the last is spread word by word until it is
      // as wide as the block, which is the width the screen draws it at
      // (render.ts, lineTarget).
      const target = lineTarget(a, lines[i], i, lines.length, width);
      if (target > lineWidth(a, lines[i], a.size) + 0.5 && /\s/.test(lines[i].trim())
        && (await this.spreadLine(page, a, lines[i], target, offsets[i], baseline, ink, opacity, fakeItalic))) {
        continue;
      }
      const runs = lineRuns(a, lines[i]);
      if (runs.length <= 1 && font) {
        const [x, y] = frameToUser(a, offsets[i], baseline);
        page.drawText(lines[i], {
          x, y, size: a.size, font, color: ink, opacity,
          rotate: degrees(a.angle),
          xSkew: degrees(fakeItalic ? 12 : 0),
        });
        continue;
      }
      // piece by piece, each in the font that has its letters
      let cursor = offsets[i];
      for (const run of runs) {
        if (run.text.trim()) {
          const [x, y] = frameToUser(a, cursor, baseline);
          page.drawText(run.text, {
            x, y, size: a.size, font: await this.runFont(a, run), color: ink, opacity,
            rotate: degrees(a.angle),
            xSkew: degrees(fakeItalic ? 12 : 0),
          });
        }
        cursor += runWidth(a, run, a.size);
      }
    }
    if (fakeBold) page.pushOperators(popGraphicsState());

    if (a.underline) {
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i]) continue;
        const under = i * a.size * leadingOf(a) + a.size * (BASELINE + UNDERLINE_OFFSET + UNDERLINE_THICKNESS / 2);
        const lw = lineWidth(a, lines[i], a.size);
        const [x1, y1] = frameToUser(a, offsets[i], under);
        const [x2, y2] = frameToUser(a, offsets[i] + lw, under);
        page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: Math.max(0.5, a.size * UNDERLINE_THICKNESS), color: ink, opacity });
      }
    }
  }

  async draw(page: PDFPage, a: Annot) {
    switch (a.type) {
      case 'ink':
        // all of a mark's strokes go in one run of drawing commands
        if (a.opacity >= 1) {
          page.pushOperators(inkOperators(inkStrokes(a), color(a.color), a.width));
          break;
        }
        // see-through ink needs a graphics state, which pdf-lib's path
        // drawing sets up for us (and keeps one width, as on screen)
        for (const stroke of inkStrokes(a)) {
          page.drawSvgPath(strokePath(stroke.points), {
            x: 0,
            y: 0,
            borderColor: color(a.color),
            borderWidth: a.width,
            borderOpacity: a.opacity,
            borderLineCap: LineCapStyle.Round,
          });
        }
        break;
      case 'line':
        page.drawLine({
          start: { x: a.x1, y: a.y1 },
          end: { x: a.x2, y: a.y2 },
          thickness: a.width,
          color: color(a.color),
          lineCap: LineCapStyle.Round,
        });
        break;
      case 'arrow': {
        const head = arrowHead(a);
        page.drawLine({
          start: { x: a.x1, y: a.y1 },
          end: { x: head.neck[0], y: head.neck[1] },
          thickness: a.width,
          color: color(a.color),
          lineCap: LineCapStyle.Round,
        });
        const [t, l, r] = [head.tip, head.left, head.right];
        page.drawSvgPath(`M ${t[0]} ${-t[1]} L ${l[0]} ${-l[1]} L ${r[0]} ${-r[1]} Z`, { x: 0, y: 0, color: color(a.color) });
        break;
      }
      case 'rect':
        page.drawRectangle({
          x: a.x, y: a.y, width: a.w, height: a.h,
          color: a.fill ? color(a.fill) : undefined,
          borderColor: a.width > 0 ? color(a.color) : undefined,
          borderWidth: a.width,
        });
        break;
      case 'ellipse':
        page.drawEllipse({
          x: a.x + a.w / 2, y: a.y + a.h / 2, xScale: a.w / 2, yScale: a.h / 2,
          color: a.fill ? color(a.fill) : undefined,
          borderColor: a.width > 0 ? color(a.color) : undefined,
          borderWidth: a.width,
        });
        break;
      case 'cloud': {
        const pts = cloudPath(a, a.bump);
        for (let i = 0; i < pts.length; i++) {
          const from = pts[i], to = pts[(i + 1) % pts.length];
          page.drawLine({ start: { x: from[0], y: from[1] }, end: { x: to[0], y: to[1] }, thickness: a.width, color: color(a.color) });
        }
        break;
      }
      case 'poly': {
        const pts = a.points;
        const last = a.closed ? pts.length : pts.length - 1;
        for (let i = 0; i < last; i++) {
          const from = pts[i], to = pts[(i + 1) % pts.length];
          page.drawLine({ start: { x: from[0], y: from[1] }, end: { x: to[0], y: to[1] }, thickness: a.width, color: color(a.color) });
        }
        break;
      }
      case 'callout': {
        const b = textBounds(a);
        const [ex, ey] = nearestCorner(b, a.tip);
        page.drawLine({ start: { x: ex, y: ey }, end: { x: a.tip[0], y: a.tip[1] }, thickness: 1, color: color(a.color) });
        await this.drawText(page, a);
        break;
      }
      case 'highlight':
        // see-through at the strength the screen shows it: a highlight is
        // multiplied into the page, so the words under it stay readable
        page.drawRectangle({
          x: a.x, y: a.y, width: a.w, height: a.h, color: color(a.color),
          opacity: markAlpha(a), blendMode: BlendMode.Multiply,
        });
        break;
      case 'markup':
        // drawn by the reader: a text mark is a real PDF annotation
        // (replaceMarkup), so drawing it here too would show it twice
        break;
      case 'whiteout':
      case 'redact':
        // the invisible box the Edit object tool adds for a deleted object:
        // the redaction pass removes it from the file; nothing is painted
        if (a.type === 'redact' && a.objectDelete) break;
        page.drawRectangle({
          x: a.x, y: a.y, width: a.w, height: a.h, color: color(a.color),
          ...(a.type === 'whiteout' && a.opacity !== undefined ? { opacity: a.opacity } : {}),
        });
        break;
      case 'replace':
        page.drawRectangle({ x: a.cover.x, y: a.cover.y, width: a.cover.w, height: a.cover.h, color: color(a.cover.color) });
        await this.drawText(page, a);
        break;
      case 'text':
        await this.drawText(page, a);
        break;
      case 'stamp':
        await this.drawStamp(page, a);
        break;
      case 'note':
      case 'field':
        // real PDF annotations and form fields, added separately
        break;
      case 'image': {
        // a picture the file itself drew is moved, not drawn again here
        if (a.native) break;
        // the picture this one replaced left the file with the box it carries
        // (the core drops the drawing whole), so the page beneath it is what
        // the saved page shows there, the same as the page on screen. Nothing
        // is painted in its place: a white box would be a white box on a page
        // that is not white.
        const image = await this.image(a.asset);
        if (!image) break;
        const { lw, lh } = imageLocalSize(a);
        // pdf-lib rotates around the image's own bottom-left corner, so work
        // out where that corner lands once the picture is turned in its box
        const [dx, dy] = rotateVec(-lw / 2, -lh / 2, a.angle);
        page.drawImage(image, {
          x: a.x + a.w / 2 + dx,
          y: a.y + a.h / 2 + dy,
          width: lw,
          height: lh,
          rotate: degrees(a.angle),
          // only a see-through picture needs a graphics state of its own
          ...(a.opacity !== undefined && a.opacity < 1 ? { opacity: a.opacity } : {}),
        });
        break;
      }
    }
  }
}

function redactionJobs(doc: EditorDoc, pages: readonly PageRef[]): Map<string, RedactJob[]> {
  const bySource = new Map<string, RedactJob[]>();
  for (const page of pages) {
    const annots = doc.annots(page.id);
    const box = (b: { x: number; y: number; w: number; h: number }) => ({ x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h });
    // A box round a picture takes the picture out and nothing else: the words
    // the picture was drawn over stay in the file. A box round a shape takes
    // that shape's own path out and nothing else, so the title printed on a
    // band survives the band. A redaction box, and a box that deletes words,
    // take out everything inside them.
    const objectShape = (a: { objectDelete?: boolean; objectKind?: string }) =>
      !!a.objectDelete && (a.objectKind === 'shape' || a.objectKind === 'shading');
    const picturesOnly = annots.flatMap((a) =>
      a.type === 'image' && a.cover ? [a.cover]
        : a.type === 'redact' && a.objectDelete && a.objectKind === 'image' ? [a] : []);
    const objectText = (a: { objectDelete?: boolean; objectKind?: string }) =>
      !!a.objectDelete && a.objectKind === 'text';
    const rects = annots
      .flatMap((a) => (a.type === 'replace' ? [a.cover]
        : a.type === 'redact' && !(a.objectDelete && (a.objectKind === 'image' || objectShape(a) || objectText(a))) ? [a]
          : []))
      .map(box);
    const textObjects = annots.filter((a) => a.type === 'redact' && objectText(a))
      .map((a) => box(a as unknown as { x: number; y: number; w: number; h: number }));
    // The boxes that take the file's own comments, links and form fields with
    // them: a redaction box and nothing else. What sits under one must not be
    // left anywhere in the file, so everything touching it goes. A text edit's
    // cover is a different matter: it takes out the words under it and leaves
    // those annotations alone, because they are separate objects from the page's
    // drawing, and someone changing a line means to change that line - not to
    // delete a link, a comment or a form field that happens to sit over it.
    const eraseAnnots = annots
      .flatMap((a) => (a.type === 'redact' && !a.objectDelete ? [a] : []))
      .map(box);
    const pictureRects = picturesOnly.map(box);
    // a shape he moved is written as the same path translated; a shape he
    // deleted goes out of the file altogether
    const shapeMoves = annots.flatMap((a) =>
      a.type === 'redact' && objectShape(a) && a.objectMove
        ? [{ box: [a.x, a.y, a.x + a.w, a.y + a.h] as [number, number, number, number], dx: a.objectMove.dx, dy: a.objectMove.dy }]
        : []);
    const deletes = annots.filter((a) => a.type === 'redact' && objectShape(a) && !a.objectMove)
      .map((a) => box(a as unknown as { x: number; y: number; w: number; h: number }));
    // a delete on a shape that has been moved names where the shape is now
    const fixed = deletesInFileBoxes(deletes, shapeMoves);
    const objects = fixed.objects;
    const moves = fixed.shapeMoves;
    // pictures the file drew, which the save moves instead of drawing again
    const placements = placementsOn(annots);
    if (!rects.length && !pictureRects.length && !objects.length && !textObjects.length && !moves.length && !placements.length) continue;
    const jobs = bySource.get(page.src) ?? [];
    jobs.push({ page: page.index, rects, eraseAnnots, pictureRects, objects, textObjects, shapeMoves: moves, placements, dropOwnMarks: doc.hasAdoptedMarks(page.id) });
    bySource.set(page.src, jobs);
  }
  return bySource;
}

async function fillForms(out: PDFDocument, doc: EditorDoc, writer: Writer) {
  const entries = Object.entries(doc.forms);
  if (!entries.length) return;
  const form = out.getForm();
  // A "hybrid" form carries the same fields twice: as ordinary fields and as
  // an XFA copy. Readers that prefer XFA (Acrobat, government portals) would
  // show the XFA copy's old answers, not the ones typed here, so the XFA copy
  // goes and the ordinary fields, which hold the new answers, are what's read.
  form.acroForm.dict.delete(PDFName.of('XFA'));

  for (const [name, value] of entries) {
    let field;
    try {
      field = form.getField(name);
    } catch {
      writer.warnings.add(t('Couldn’t find form field “{name}” in the file, so its value wasn’t saved.', { name }));
      continue;
    }
    try {
      if (field instanceof PDFTextField) {
        const text = String(value);
        const max = field.getMaxLength();
        field.setText(max !== undefined ? text.slice(0, max) : text);
      } else if (field instanceof PDFCheckBox) {
        if (value) field.check();
        else field.uncheck();
      } else if (field instanceof PDFRadioGroup) {
        if (typeof value === 'string' && field.getOptions().includes(value)) field.select(value);
      } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        readableOptions(field);
        if (typeof value === 'string' && value) field.select(value);
        else field.clear();
      }
    } catch (err) {
      writer.warnings.add(t('Form field “{name}” couldn’t be filled: {message}', { name, message: (err as Error).message }));
    }
  }

  try {
    form.updateFieldAppearances();
  } catch {
    // Helvetica can't draw some characters; fall back to a Unicode font
    form.updateFieldAppearances(await writer.unicodeFont());
  }
}

/**
 * List choices pdf-lib would misread (UTF-8 ones from PDF 2.0, or hex with
 * spaces) are written again as UTF-16, just as valid and readable by older
 * apps, so pdf-lib sees the same words the person picked from, and the pick
 * is saved.
 */
function readableOptions(field: PDFDropdown | PDFOptionList) {
  const opt = field.acroField.dict.lookupMaybe(PDFName.of('Opt'), PDFArray);
  if (!opt) return;
  const fix = (list: PDFArray) => {
    for (let i = 0; i < list.size(); i++) {
      const item = list.lookup(i);
      if (item instanceof PDFArray) fix(item);
      else {
        if (needsRewrite(strings, item)) list.set(i, PDFHexString.fromText(pdfText(strings, item) ?? ''));
      }
    }
  };
  fix(opt);
}

/** Draws rotation, crop and marks onto one output page. */
async function decoratePage(page: PDFPage, ref: PageRef, doc: EditorDoc, writer: Writer) {
  page.setRotation(degrees(doc.displayRotation(ref)));
  // a page given a new size moves the marks the file itself brought with it
  // first, while they are still the only marks on the page
  scaleFileAnnots(page, ref, doc);
  if (ref.crop) {
    page.setCropBox(ref.crop.x, ref.crop.y, ref.crop.w, ref.crop.h);
    // trim boxes beyond the crop would make some viewers show the old edges
    for (const key of ['TrimBox', 'BleedBox', 'ArtBox']) page.node.delete(PDFName.of(key));
  }
  const annots = doc.annots(ref.id);
  // the marks drawn last time, read back in when the file was opened, make
  // way for the marks as they are now (own-marks.ts)
  clearOwnMarks(page, doc.hasAdoptedMarks(ref.id));
  newDrawing(page);

  // redaction boxes are part of the page for good
  for (const a of annots) if (a.type === 'redact') await writer.draw(page, a);
  newDrawing(page);

  // everything else is drawn in streams of its own and described, so it can be edited when the file is opened again
  const before = contentsNow(page);
  const kept = marksClearOfRedactions(annots).filter(keptAsMark);
  const decor = decorMarks(doc, ref);
  // a background goes behind the page's own words and pictures: its drawing
  // goes in a stream of its own, put in front of the page's own content
  if (decor.behind.length) {
    newDrawing(page);
    for (const a of decor.behind) await writer.draw(page, a);
    putStreamsFirst(page, before);
  }
  newDrawing(page);
  // highlights first so later marks sit on top of them, like on screen
  for (const a of kept) if (tints(a)) await writer.draw(page, a);
  // then watermark, page numbers, header and footer, under everything else
  for (const a of decor.front) await writer.draw(page, a);
  for (const a of kept) if (!tints(a)) await writer.draw(page, a);
  if (kept.length || decor.front.length || decor.behind.length) {
    const pictures = new Map<string, PDFRef>();
    // the pictures of the marks, and of a watermark that is a picture
    for (const a of [...kept, ...decor.behind, ...decor.front]) {
      if (a.type !== 'image') continue;
      const image = await writer.image(a.asset);
      if (image) pictures.set(a.asset, image.ref);
    }
    describeMarks(page, before, kept, decor.front.length || decor.behind.length ? doc.decor : null, pictures);
    writer.markedPages++;
  }
  newDrawing(page);

  replaceNotes(page, notesClearOfRedactions(annots), doc.hasAdoptedNotes(ref.id), writer.notes);
  // our own annotations make way for the marks as they are now, on a page
  // whose marks were read back in: elsewhere they are all the file has
  replaceMarkup(page, kept.filter((a): a is MarkupAnnot => a.type === 'markup'), doc.hasAdoptedMarks(ref.id));
  removeFromPage(page, doc.deletedOthersOn(ref.id));
  applyResize(page, ref, before, doc);
}

/** A number written into a content stream: short, and never in exponent form. */
const plain = (value: number) => String(Math.round(value * 10000) / 10000);

/**
 * Where a resized page's content goes: the page's own box, the size it was
 * given (in the page's own unrotated space), how much the content is scaled by
 * to fit, and how far it is moved to sit in the middle.
 */
function resizeFit(ref: PageRef, doc: EditorDoc): { box: { w: number; h: number }; fit: number; dx: number; dy: number } | null {
  const size = ref.resize;
  if (!size) return null;
  const [x0, y0, x1, y1] = doc.info(ref).view;
  const source = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (!(source.w > 0) || !(source.h > 0)) return null;
  // the size chosen is the size seen, so a page shown on its side takes that
  // box the other way round
  const sideways = doc.displayRotation(ref) % 180 !== 0;
  const box = sideways ? { w: size.h, h: size.w } : { w: size.w, h: size.h };
  const fit = Math.min(box.w / source.w, box.h / source.h);
  return { box, fit, dx: (box.w - source.w * fit) / 2 - source.x * fit, dy: (box.h - source.h * fit) / 2 - source.y * fit };
}

/**
 * Resize: the page is written at the size it was given, and the drawing the
 * file itself brought is scaled to fit it and centred. The page's own
 * annotations (its comments, links, fields and the marks on its words) are
 * moved by the same numbers, so a reader sees what the screen showed. What the
 * editor draws on the page is left alone: those marks are already placed in
 * the page's new space (document.ts moves them when the size is chosen).
 */
function applyResize(page: PDFPage, ref: PageRef, before: Set<string>, doc: EditorDoc) {
  const fit = resizeFit(ref, doc);
  if (!fit) return;
  const ctx = page.doc.context;
  const contents = page.node.normalizedEntries().Contents;
  if (contents) {
    // the streams the file itself had, and only those: q <fit> ... cm before
    // them, Q after them
    let lastOwn = -1;
    for (let i = 0; i < contents.size(); i++) if (before.has(contents.get(i).toString())) lastOwn = i;
    if (lastOwn >= 0) {
      const wrap = (text: string) => ctx.register(ctx.flateStream(new TextEncoder().encode(text)));
      contents.insert(lastOwn + 1, wrap('Q\n'));
      contents.insert(0, wrap(`q ${plain(fit.fit)} 0 0 ${plain(fit.fit)} ${plain(fit.dx)} ${plain(fit.dy)} cm\n`));
    }
  }
  page.setMediaBox(0, 0, fit.box.w, fit.box.h);
  page.setCropBox(0, 0, fit.box.w, fit.box.h);
  // boxes beyond the new page would make some viewers show the old edges
  for (const key of ['TrimBox', 'BleedBox', 'ArtBox']) page.node.delete(PDFName.of(key));
}

/** Moves and scales the annotations a page came with, by the same numbers as its drawing. */
function scaleFileAnnots(page: PDFPage, ref: PageRef, doc: EditorDoc) {
  const fit = resizeFit(ref, doc);
  if (!fit) return;
  scaleAnnots(page, fit.fit, fit.dx, fit.dy);
}

/** Moves and scales every annotation on a page by the same numbers as its drawing. */
function scaleAnnots(page: PDFPage, fit: number, tx: number, ty: number) {
  const annots = page.node.Annots();
  if (!annots) return;
  for (let i = 0; i < annots.size(); i++) {
    const annot = annots.lookupMaybe(i, PDFDict);
    if (!annot) continue;
    scalePairs(annot.lookupMaybe(PDFName.of('Rect'), PDFArray), fit, tx, ty);
    scalePairs(annot.lookupMaybe(PDFName.of('QuadPoints'), PDFArray), fit, tx, ty);
    scalePairs(annot.lookupMaybe(PDFName.of('Vertices'), PDFArray), fit, tx, ty);
    const ink = annot.lookupMaybe(PDFName.of('InkList'), PDFArray);
    if (ink) for (let k = 0; k < ink.size(); k++) scalePairs(ink.lookupMaybe(k, PDFArray), fit, tx, ty);
  }
}

/** Scales and moves a flat [x y x y ...] array, the way a page's boxes are written. */
function scalePairs(list: PDFArray | undefined, fit: number, tx: number, ty: number) {
  if (!list) return;
  for (let i = 0; i + 1 < list.size(); i += 2) {
    const x = list.lookup(i), y = list.lookup(i + 1);
    if (!(x instanceof PDFNumber) || !(y instanceof PDFNumber)) continue;
    list.set(i, PDFNumber.of(Math.round((x.asNumber() * fit + tx) * 10000) / 10000));
    list.set(i + 1, PDFNumber.of(Math.round((y.asNumber() * fit + ty) * 10000) / 10000));
  }
}

/**
 * Marks with a redaction box over them are left out of the saved file: the
 * box hides them on screen, and whatever's under a redaction mustn't be in
 * the file at all (as text to copy, or in the marks kept for editing). Marks
 * placed on top of a box after it are drawn over it, as on screen.
 */
function marksClearOfRedactions(annots: readonly Annot[]): Annot[] {
  const boxes = annots.map((a, i) => (a.type === 'redact' ? { i, b: a as Box } : null)).filter((x): x is { i: number; b: Box } => !!x);
  if (!boxes.length) return [...annots];
  const touches = (a: Box, b: Box) => a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
  return annots.filter((a, i) => a.type === 'redact' || !boxes.some((r) => r.i > i && touches(annotBounds(a), r.b)));
}

/**
 * Comments that touch a redaction box are left out of the saved file, with
 * any replies to them, since their text is usually about what's under the
 * box. The core does the same for the comments it finds in the file itself.
 * Only a redaction box does this: a comment over a line whose words were
 * edited, or over a picture that was replaced, is somebody's note about the
 * page, and the edit changed what is under it, not the note itself.
 */
function notesClearOfRedactions(annots: readonly Annot[]): NoteAnnot[] {
  const notes = annots.filter((a): a is NoteAnnot => a.type === 'note');
  const boxes = annots.flatMap((a) => (a.type === 'redact' && !a.objectDelete ? [a] : []));
  if (!boxes.length) return notes;
  const touches = (n: NoteAnnot) => boxes.some((b) => n.x <= b.x + b.w && n.x + n.w >= b.x && n.y <= b.y + b.h && n.y + n.h >= b.y);
  const dropped = new Set(notes.filter(touches));
  // replies, and replies to those
  for (let grew = true; grew;) {
    grew = false;
    const gone = new Set([...dropped].map((n) => n.fileRef).filter(Boolean));
    for (const n of notes) {
      if (!dropped.has(n) && n.replyTo && gone.has(n.replyTo)) {
        dropped.add(n);
        grew = true;
      }
    }
  }
  return notes.filter((n) => !dropped.has(n));
}

/** Form fields designed in Inkleaf become real, fillable AcroForm fields. */
async function createFields(out: PDFDocument, pages: readonly PageRef[], doc: EditorDoc, writer: Writer) {
  const wanted = pages.map((ref, i) => ({ i, fields: doc.annots(ref.id).filter((a): a is FieldAnnot => a.type === 'field') }))
    .filter((p) => p.fields.length);
  if (!wanted.length) return;
  const form = out.getForm();
  const taken = new Set(form.getFields().map((f) => f.getName()));
  const font = await writer.standard(StandardFonts.Helvetica);
  for (const { i, fields } of wanted) {
    const page = out.getPage(i);
    for (const f of fields) {
      let name = (f.name.trim() || 'Field').replace(/\./g, ' ');
      if (taken.has(name)) {
        let n = 2;
        while (taken.has(`${name} ${n}`)) n++;
        writer.warnings.add(t('Two form fields were both called “{name}”, so one was saved as “{name} {n}”.', { name, n }));
        name = `${name} ${n}`;
      }
      taken.add(name);
      const place = {
        x: f.x, y: f.y, width: f.w, height: f.h, font,
        rotate: degrees(f.angle),
        borderColor: rgb(0.55, 0.6, 0.58), borderWidth: 1,
        backgroundColor: rgb(1, 1, 1),
      };
      try {
        if (f.kind === 'checkbox') {
          const box = form.createCheckBox(name);
          box.addToPage(page, { ...place, font: undefined } as never);
          if (f.required) box.enableRequired();
        } else if (f.kind === 'dropdown') {
          const drop = form.createDropdown(name);
          const options = f.options.map((o) => o.trim()).filter(Boolean);
          if (options.length) drop.addOptions(options);
          drop.addToPage(page, place);
          if (f.required) drop.enableRequired();
        } else {
          const text = form.createTextField(name);
          if (f.kind === 'multiline') text.enableMultiline();
          text.addToPage(page, place);
          if (f.required) text.enableRequired();
        }
      } catch (err) {
        writer.warnings.add(t('Form field “{name}” couldn’t be added: {message}', { name, message: (err as Error).message }));
      }
    }
  }
  form.updateFieldAppearances(font);
}

/** Writes Inkleaf-edited bookmarks, replacing the file's own; each opens at its page, as far down it as it did. */
function writeOutline(out: PDFDocument, items: readonly OutlineItem[], pageRefs: Map<string, PDFRef>, doc: EditorDoc) {
  const ctx = out.context;
  const usable = (list: readonly OutlineItem[]): OutlineItem[] =>
    list.map((it) => ({ ...it, children: usable(it.children) })).filter((it) => (it.pageId && pageRefs.has(it.pageId)) || it.children.length);
  const top = usable(items);
  if (!top.length) {
    out.catalog.delete(PDFName.of('Outlines'));
    return;
  }
  const rootRef = ctx.nextRef();
  /** Writes one level; returns the count of visible descendants. */
  const level = (list: OutlineItem[], parent: PDFRef): { first: PDFRef; last: PDFRef; count: number } => {
    const refs = list.map(() => ctx.nextRef());
    let count = list.length;
    list.forEach((it, i) => {
      const dict = ctx.obj({ Title: PDFHexString.fromText(it.title), Parent: parent });
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < list.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
      const target = it.pageId ? pageRefs.get(it.pageId) : undefined;
      const page = it.pageId ? doc.page(it.pageId) : undefined;
      const spot = page && it.down ? spotOnPage(doc.viewBox(page), doc.displayRotation(page), it.down) : { left: null, top: null };
      if (target) dict.set(PDFName.of('Dest'), ctx.obj([target, 'XYZ', spot.left, spot.top, null]));
      if (it.children.length) {
        const kids = level(it.children, refs[i]);
        dict.set(PDFName.of('First'), kids.first);
        dict.set(PDFName.of('Last'), kids.last);
        dict.set(PDFName.of('Count'), ctx.obj(kids.count));
        count += kids.count;
      }
      ctx.assign(refs[i], dict);
    });
    return { first: refs[0], last: refs[refs.length - 1], count };
  };
  const { first, last, count } = level(top, rootRef);
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: first, Last: last, Count: count }));
  out.catalog.set(PDFName.of('Outlines'), rootRef);
}

/**
 * Writes the files attached to the document into the catalog's name tree,
 * where a reader's Attachments panel looks for them (/Names /EmbeddedFiles).
 * The whole document only: a file made from some of the pages (Extract, Split)
 * carries none, because an attached file belongs to the document it was
 * attached to, not to the pages it happened to sit beside.
 */
function writeAttachments(out: PDFDocument, doc: EditorDoc) {
  const ctx = out.context;
  const files = doc.attachments;
  const names = out.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (!files.length) {
    // a document with none says nothing, rather than carrying the last one's
    names?.delete(PDFName.of('EmbeddedFiles'));
    return;
  }
  const tree = names ?? ctx.obj({});
  if (!names) out.catalog.set(PDFName.of('Names'), tree);
  // the name tree lists its entries in one array: a name, its file, a name, its file
  const entries: (PDFRef | PDFString)[] = [];
  for (const file of files) {
    const stream = ctx.flateStream(file.data, { Type: 'EmbeddedFile', Params: { Size: file.data.length } });
    const spec = ctx.obj({
      Type: 'Filespec',
      // F is the name a reader shows; UF is the same name in Unicode, so a
      // name in Arabic or Chinese survives the trip through a Latin-only reader
      F: PDFString.of(file.name),
      UF: PDFHexString.fromText(file.name),
      EF: { F: ctx.register(stream) },
      ...(file.description ? { Desc: PDFHexString.fromText(file.description) } : {}),
    });
    entries.push(PDFString.of(file.name), ctx.register(spec));
  }
  tree.set(PDFName.of('EmbeddedFiles'), ctx.obj({ Names: entries }));
}

/** Fields, bookmarks and links: things that need the finished page list of an output. */
async function finishPages(out: PDFDocument, pages: readonly PageRef[], doc: EditorDoc, writer: Writer) {
  // every page is written now, so a reply can be pointed at the comment it
  // answers, wherever in the file that comment sits
  writer.notes.finish();
  await createFields(out, pages, doc, writer);
  flagMarks(out, writer.markedPages > 0);
  const refs = new Map(pages.map((p, i) => [p.id, out.getPage(i).ref] as const));
  if (doc.outline) writeOutline(out, doc.outline, refs, doc);
  writePageLinks(out, pages, doc, refs, writer);
}

/**
 * Writes the links, per page, against this output's own page list. A link
 * whose page is not in this output (Extract, Split) is left out: a reference
 * to a page that was dropped would keep that page, and its text, in the file.
 */
function writePageLinks(out: PDFDocument, pages: readonly PageRef[], doc: EditorDoc, refs: Map<string, PDFRef>, writer: Writer) {
  // a link the file already has, untouched, is left exactly as the file has it;
  // one that changed is written again, so it goes in as ours (no fileRef)
  const links = pages.map((p) => doc.annots(p.id)
    .filter(isLink)
    .filter((a) => doc.linkNeedsWriting(p.id, a))
    .map((a) => ({ ...a, fileRef: undefined })));
  const gone = pages.map((p) => doc.deletedLinksOn(p.id));
  if (!links.some((list) => list.length) && !gone.some((list) => list.length)) return;

  const spots: LinkSpots = (target) => {
    if (target.kind === 'url' || target.kind === 'email') return null;
    const pageId = target.pageId;
    if (!pageId) return null;
    const ref = refs.get(pageId);
    const page = doc.page(pageId);
    if (!ref || !page) return null;
    const spot = spotOnPage(doc.viewBox(page), doc.displayRotation(page), target.down ?? 0);
    return { ref, left: spot.left, top: spot.top };
  };

  const result = writeLinks(out, pages.map((p, i) => ({
    page: out.getPage(i),
    links: links[i],
    present: doc.annots(p.id).filter(isLink).map((a) => a.id),
    adopted: doc.hasAdoptedLinks(p.id),
    gone: gone[i].map((a) => ({ x: a.x, y: a.y, w: a.w, h: a.h })),
  })), spots, namedDestinations(out));

  if (result.dropped.length) {
    writer.warnings.add(t('{count, plural, one {A link} other {# links}} pointed at a page that isn’t in this file, so {count, plural, one {it was} other {they were}} left out.', { count: result.dropped.length }));
  }
}

/** zlib-compresses bytes with the browser's native (C++) deflate. */
async function nativeDeflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * pdf-lib compresses the page content it creates with a JavaScript deflate,
 * which was the slowest part of saving. Swap those streams for natively
 * compressed copies first; the PDF ends up the same, just sooner.
 */
async function compressNewContent(out: PDFDocument) {
  const jobs = out.context
    .enumerateIndirectObjects()
    .filter(([, obj]) => obj instanceof PDFContentStream)
    .map(async ([ref, obj]) => {
      const stream = obj as PDFContentStream;
      const compressed = await nativeDeflate(stream.getUnencodedContents());
      const dict = stream.dict.clone(out.context);
      dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
      dict.delete(PDFName.of('Length'));
      out.context.assign(ref, PDFRawStream.of(dict, compressed));
    });
  await Promise.all(jobs);
}

/** The PDF version a file says it is, from its first line ("%PDF-2.0"). */
function versionOf(bytes: Uint8Array): [number, number] | null {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  const m = /%PDF-(\d)\.(\d)/.exec(head);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** The version each output file should say it is, when that's newer than 1.7. */
const versionFor = new WeakMap<PDFDocument, [number, number]>();

/**
 * pdf-lib writes every file as PDF 1.7. A PDF 2.0 file has to stay 2.0, or
 * readers stop trusting what's new in it, so the saved copy keeps the
 * newest version among the files its pages came from (never older than 1.7).
 */
function keepVersion(out: PDFDocument, sources: Uint8Array[]) {
  let best: [number, number] = [1, 7];
  for (const bytes of sources) {
    const v = versionOf(bytes);
    if (v && (v[0] > best[0] || (v[0] === best[0] && v[1] > best[1]))) best = v;
  }
  if (best[0] !== 1 || best[1] !== 7) versionFor.set(out, best);
}

/** Puts the version into the "%PDF-1.7" line pdf-lib wrote: same length, so nothing else moves. */
function stampVersion(bytes: Uint8Array, [major, minor]: [number, number]) {
  const line = new TextDecoder('latin1').decode(bytes.subarray(0, 8));
  if (line !== '%PDF-1.7' || major > 9 || minor > 9) return;
  bytes[5] = 0x30 + major;
  bytes[7] = 0x30 + minor;
}

export interface ExportOptions {
  /**
   * Hides the boxes of the signatures in the file. A signature's box is drawn
   * by the file, saying who signed and when; a file written out again after it
   * was signed no longer holds that signature, so the box would claim
   * something the file can't back up. Set this when the export is a save that
   * breaks the signatures (see keepSignatures in app.ts).
   */
  dropSignatureBoxes?: boolean;
  /**
   * When pages were dropped, a final clean-up pass removes their content from
   * the file. If that pass fails, the default is to carry on with the
   * un-cleaned bytes, which still hold the deleted pages' text. Set this to
   * throw instead. Use it wherever the result becomes a file the user keeps or
   * sends to someone (save, share, protect); leave it off for output that is
   * only read or printed, or kept as a private recovery copy.
   * Known limit: tolerant exports (print, AI tools, recovery copies) can keep
   * orphaned content if clean-up fails, and a tolerant export later opened as
   * a document (e.g. the AI translated copy) won't be cleaned on its next save
   * because its page order is unchanged.
   */
  requireCleanUp?: boolean;
  /**
   * Called once the export has finished waiting for the document - an XFA
   * form's own scripts have started and run their preSave - and is about to
   * serialise. The caller takes its saved-state snapshot here, so the state it
   * records is the one the bytes are made from, not the one from before the
   * wait.
   */
  beforeWrite?: () => void;
  /**
   * Write text whose font is not on this computer anyway. Without it the
   * export refuses: a face that never arrived would be replaced with one that
   * has none of the letters, and the words would land in the file as glyphs
   * no other reader can find. Set this only when the person has been told
   * that and chosen to save regardless.
   */
  allowUnsearchableText?: boolean;
}

/**
 * Text in the document needs a font this computer does not have. Thrown
 * before anything is written, so a save can ask what to do instead of
 * producing a file whose words cannot be searched.
 */
export class MissingFaceError extends Error {
  constructor(readonly scripts: FontScript[]) {
    super(`missing font for ${scripts.join(', ')}`);
    this.name = 'MissingFaceError';
  }
}

/**
 * A line with letters in it would be written as shapes alone, so a reader
 * could see the words and never find them. The same harm as a missing face,
 * by a different road, and it stops the save the same way.
 */
export class UnreadableTextError extends Error {
  constructor(readonly lines: number) {
    super(`${lines} line(s) would be saved as shapes, with no text to search`);
    this.name = 'UnreadableTextError';
  }
}

/**
 * Takes the signature boxes off the pages, keeping the signatures themselves.
 *
 * A signature's box is an appearance stream the file draws, saying who signed
 * and when. Once the file is written out again the signature no longer covers
 * it, so a box that still says "digitally signed" would claim a signature the
 * file can't back up. The field and its signature stay in the file (so Check
 * signatures can still say who signed, and that the document has changed);
 * only the box on the page is hidden.
 */
function hideSignatureBoxes(out: PDFDocument) {
  const { context } = out;
  const acro = out.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const fields = acro?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (!fields) return;
  const dictOf = (object: unknown) => (object instanceof PDFRef
    ? context.lookupMaybe(object, PDFDict)
    : object instanceof PDFDict ? object : undefined);
  const hide = (box: PDFDict) => {
    const flags = box.lookupMaybe(PDFName.of('F'), PDFNumber)?.asNumber() ?? 0;
    box.set(PDFName.of('F'), PDFNumber.of(flags | 2)); // Hidden
    box.delete(PDFName.of('AP'));
  };
  const walk = (node: unknown, inheritedSig: boolean) => {
    const field = dictOf(node);
    if (!field) return;
    const kind = field.get(PDFName.of('FT'))?.toString();
    const isSig = kind ? kind === '/Sig' : inheritedSig;
    const kids = field.lookupMaybe(PDFName.of('Kids'), PDFArray)?.asArray() ?? [];
    for (const kid of kids) walk(kid, isSig);
    if (!isSig || !field.get(PDFName.of('V'))) return;
    // a signature field is often its own widget, and sometimes has one as a kid
    if (field.get(PDFName.of('Rect'))) hide(field);
    for (const kid of kids) {
      const widget = dictOf(kid);
      if (widget?.get(PDFName.of('Rect'))) hide(widget);
    }
  };
  for (const field of fields.asArray()) walk(field, false);
}

/**
 * A refusal the exporter words itself, in the reader's language and with the
 * way out: the file cannot be written that way at all. Callers that are not a
 * save (the page clipboard) show this wording as it stands, and have their own
 * for the failures they can say more about.
 */
export class ExportRefused extends Error {}

/**
 * The export was refused because the file still held content that belonged to
 * pages it had dropped, so the clean file it promised could not be made. A save
 * says that in its own words; anything else that exports (the page clipboard)
 * words it for its own case, so it can tell the two apart.
 */
export class CleanUpRefused extends ExportRefused {}

/**
 * Links that lead nowhere. Copying some pages out of a file keeps the links
 * drawn on them, but a link that pointed at a page left behind loses its
 * destination on the way: what is left is an annotation shaped like a link that
 * opens nothing, which some readers warn about and which a reader can neither
 * follow nor repair. Such a link is left out of the file; a link that lands on
 * a page of this file, or that opens a web address or a file, stays exactly as
 * it is. A destination this cannot be sure about is left alone rather than
 * guessed at.
 */
function dropDeadLinks(out: PDFDocument): void {
  const { context } = out;
  const live = new Set(out.getPages().map((page) => page.ref.toString()));
  // a file can put anything in an annotation entry, and pdf-lib's own lookup
  // throws when the kind it finds isn't the one asked for: every read here
  // resolves the reference and checks the type first, so one odd entry can't
  // stop the copy being made (the rule pdf-clean.ts follows for the same reason)
  const dictAt = (object: unknown): PDFDict | undefined => {
    const value = object instanceof PDFRef ? context.lookup(object) : object;
    return value instanceof PDFDict ? value : undefined;
  };
  const nameAt = (dict: PDFDict | undefined, key: string): string | undefined => {
    const value = dict?.get(PDFName.of(key));
    return value instanceof PDFName ? value.toString() : undefined;
  };
  const lands = (dest: unknown): boolean => {
    const value = dest instanceof PDFRef ? context.lookup(dest) : dest;
    // a destination is [page /Fit] and the like; a name or a string is looked
    // up in a tree of names this pass does not follow, so it is left alone
    if (!(value instanceof PDFArray) || value.size() === 0) return true;
    const first = value.get(0);
    if (first instanceof PDFRef) return live.has(first.toString());
    // nothing at all where the page should be: the page it named is gone
    return false;
  };
  for (const page of out.getPages()) {
    const raw = page.node.get(PDFName.of('Annots'));
    const array = raw instanceof PDFRef ? context.lookup(raw) : raw;
    if (!(array instanceof PDFArray)) continue;
    const kept: unknown[] = [];
    let dropped = false;
    for (const entry of array.asArray()) {
      const annot = dictAt(entry);
      const link = nameAt(annot, 'Subtype') === '/Link';
      const action = link ? dictAt(annot?.get(PDFName.of('A'))) : undefined;
      const gone = link && (
        // a link whose destination lost its page
        (annot?.get(PDFName.of('Dest')) !== undefined && !lands(annot.get(PDFName.of('Dest'))))
        // a jump written as an action: same destination, same question
        || (nameAt(action, 'S') === '/GoTo' && !lands(action?.get(PDFName.of('D'))))
      );
      if (gone) dropped = true;
      else kept.push(entry);
    }
    if (!dropped) continue;
    if (kept.length) page.node.set(PDFName.of('Annots'), context.obj(kept as Parameters<typeof context.obj>[0]));
    else page.node.delete(PDFName.of('Annots'));
  }
}

/**
 * The document's own properties, written where a reader looks for them.
 *
 * Each value goes in as a UTF-16 hex string rather than a PDFDocEncoding one,
 * so a title or an author in Arabic, Hindi or Chinese is the title a reader
 * shows and not a save that stops on the first letter it cannot write. A field
 * that was cleared is taken out of the dictionary instead of being written
 * empty: an empty string is a blank line in every reader's properties window,
 * which is not the same as the file saying nothing.
 */
function writeInfo(out: PDFDocument, info: DocInfo) {
  // pdf-lib keeps the information dictionary behind a private method; it is
  // the one place a property can be taken out of, so it is reached the way
  // own-marks.ts reaches it
  const dict = (out as unknown as { getInfoDict(): PDFDict }).getInfoDict();
  const put = (key: string, value: string | null) => {
    const name = PDFName.of(key);
    const text = value?.trim();
    if (text) dict.set(name, PDFHexString.fromText(text));
    else dict.delete(name);
  };
  put('Title', info.title);
  put('Author', info.author);
  put('Subject', info.subject);
  put('Keywords', info.keywords);
}

/** The five characters that cannot appear raw in XML, as what they must be written as. */
const XML_TEXT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const xmlText = (value: string) => value.replace(/[&<>"']/g, (ch) => XML_TEXT[ch]);

/**
 * The four properties XMP keeps, and where each one lives in the packet: the
 * element, and the kind of RDF list inside it (a title is an alternative, an
 * author is a sequence).
 */
const XMP_FIELDS = [
  { key: 'title', element: 'dc:title', list: 'Alt' },
  { key: 'author', element: 'dc:creator', list: 'Seq' },
  { key: 'subject', element: 'dc:description', list: 'Alt' },
  { key: 'keywords', element: 'pdf:Keywords', list: 'Alt' },
] as const;

/**
 * An XMP packet with the four properties set to what the document says, or
 * null when this is not a packet that can be edited safely.
 *
 * A reader that finds an XMP packet believes it over the information
 * dictionary, so a stale packet is a title the person set and no reader shows.
 * Each property is therefore rebuilt where it already stands, and a property
 * the packet never had is added in a description of its own, with the names
 * it needs declared there. Everything else in the packet - the tool that made
 * the file, its dates, its other metadata - is left exactly as it was.
 */
function xmpWithProperties(xml: string, info: DocInfo): string | null {
  if (!/<rdf:RDF[\s>]/.test(xml) || !/<\/rdf:RDF>/.test(xml)) return null;
  let out = xml;
  for (const { key, element, list } of XMP_FIELDS) {
    const value = info[key];
    const standing = new RegExp(`<${element}(\\s[^>]*)?>[\\s\\S]*?</${element}>`).exec(out);
    if (standing) {
      // a cleared property is taken out, not written empty
      const replacement = value
        ? `<${element}><rdf:${list}><rdf:li${list === 'Alt' ? ' xml:lang="x-default"' : ''}>${xmlText(value)}</rdf:li></rdf:${list}></${element}>`
        : '';
      out = out.replace(standing[0], replacement);
      continue;
    }
    if (!value) continue;
    const added = `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">`
      + `<${element}><rdf:${list}><rdf:li${list === 'Alt' ? ' xml:lang="x-default"' : ''}>${xmlText(value)}</rdf:li></rdf:${list}></${element}>`
      + '</rdf:Description>';
    out = out.replace(/<\/rdf:RDF>/, `${added}</rdf:RDF>`);
  }
  return out;
}

/**
 * Keeps the file's XMP packet in step with its information dictionary.
 *
 * Most files that come from Word, a browser or an office suite carry an XMP
 * packet, and Acrobat and Foxit show that packet rather than the dictionary:
 * a new title written only into the dictionary is a title those readers never
 * show. A packet that cannot be edited safely is dropped rather than left
 * disagreeing with the dictionary, and a file with no packet is left with
 * none.
 */
function syncXmp(out: PDFDocument, info: DocInfo) {
  const ref = out.catalog.get(PDFName.of('Metadata'));
  if (!(ref instanceof PDFRef)) return;
  let xml: string | null = null;
  try {
    const stream = out.context.lookup(ref);
    if (stream instanceof PDFRawStream) xml = new TextDecoder('utf-8').decode(decodePDFRawStream(stream).decode());
  } catch {
    xml = null;
  }
  const next = xml === null ? null : xmpWithProperties(xml, info);
  if (next === null) {
    out.catalog.delete(PDFName.of('Metadata'));
    return;
  }
  out.context.assign(ref, out.context.flateStream(new TextEncoder().encode(next), { Type: 'Metadata', Subtype: 'XML' }));
}

/** The document's own properties, as the save needs them. */
interface Properties {
  info: DocInfo;
  /** True when they were changed in this document, so the XMP packet has to follow. */
  edited: boolean;
}

async function finish(out: PDFDocument, writer: Writer, warnings: string[], needsCleanUp: boolean, options: ExportOptions, lang: string | null = null, properties: Properties | null = null): Promise<ExportResult> {
  if (typeof CompressionStream !== 'undefined') await compressNewContent(out);
  // the document's own language, in the catalog where a reader looks for it.
  // A document with none says nothing, rather than carrying the last file's.
  if (lang) out.catalog.set(PDFName.of('Lang'), PDFString.of(lang));
  else out.catalog.delete(PDFName.of('Lang'));
  // and its own title, author, subject and keywords, in the information
  // dictionary: the properties window of every reader shows these
  // only when they were changed here: a file that came with its own strings
  // keeps them exactly as they are, byte for byte, and a title this code reads
  // with the wrong encoding cannot be written back as something else
  if (properties?.edited) {
    writeInfo(out, properties.info);
    // the packet, where the file has one: a reader believes it over the
    // dictionary, so it has to say the same thing
    syncXmp(out, properties.info);
  }
  if (options.dropSignatureBoxes) hideSignatureBoxes(out);
  out.setProducer('InkLeaf PDF');
  out.setModificationDate(new Date());
  const saved = await out.save({ useObjectStreams: true, updateFieldAppearances: false, objectsPerTick: PDF_LIB_STEP });
  const version = versionFor.get(out);
  if (version) stampVersion(saved, version);
  let bytes: Uint8Array = saved;
  // Only needed when pages were dropped: their content would otherwise linger
  // unreferenced in the file. It's a full re-parse, so skip it when we can.
  if (needsCleanUp) {
    try {
      bytes = await core.finalize(saved);
    } catch (err) {
      console.warn('finalize failed', err);
      // The un-cleaned file still holds the deleted pages' content, so a file
      // that's kept or sent on must not be made from it.
      if (options.requireCleanUp) throw new CleanUpRefused(t('Couldn’t remove the deleted pages’ content, so nothing was saved or sent. Try again.'), { cause: err });
    }
  }
  return { bytes, warnings: [...new Set([...warnings, ...writer.warnings])] };
}

/**
 * Builds a PDF from the current state of `doc`. Pass `pageIds` to export
 * only some pages (for Extract), in document order.
 */
export async function exportPdf(doc: EditorDoc, pageIds?: string[], options: ExportOptions = {}): Promise<ExportResult> {
  const [result] = await exportBatch(doc, [pageIds ?? null], options);
  return result;
}

/**
 * Builds several PDFs at once (for Split). The source files are read and
 * redacted once for the whole batch rather than once per output file.
 * A null group means the whole document.
 */
export async function exportBatch(doc: EditorDoc, groups: (string[] | null)[], options: ExportOptions = {}): Promise<ExportResult[]> {
  // An XFA form is saved by pdf.js, with what was typed into it written into
  // the form's own data, so it stays an XFA form (xfa.ts)
  const xfa = xfaOf(doc);
  if (xfa) {
    if (groups.some((g) => g)) throw new ExportRefused(t('Pages can’t be taken out of an XFA form. Use File › Save as a Regular PDF first, then work on that copy.'));
    if (xfaUnsaveable(doc)) throw new ExportRefused(t('Comments, drawings and page changes can’t be kept in an XFA form. Use File › Save as a Regular PDF to keep them.'));
    const bytes = await saveXfa(xfa, doc.xfaSaveBase ?? doc.sources.get(doc.mainSource)!.bytes, options.beforeWrite);
    return groups.map(() => ({ bytes, warnings: [] }));
  }
  await loadFontMetrics();
  const groupPages = groups.map((ids) => {
    const wanted = ids ? new Set(ids) : null;
    const pages = doc.pages.filter((p) => !wanted || wanted.has(p.id));
    if (!pages.length) throw new ExportRefused(t('There are no pages to save.'));
    return pages;
  });

  // 1. Strip redacted and replaced text out of the source files first, while
  //    page numbers still refer to the originals.
  const warnings: string[] = [];
  const everyPage = [...new Set(groupPages.flat())];
  const sourceBytes = new Map<string, Uint8Array>();
  for (const [srcId, jobs] of redactionJobs(doc, everyPage)) {
    const { pdf, report } = await core.redact(doc.sources.get(srcId)!.bytes, jobs);
    sourceBytes.set(srcId, pdf);
    warnings.push(...report.warnings);
  }
  const bytesFor = (srcId: string) => sourceBytes.get(srcId) ?? doc.sources.get(srcId)!.bytes;

  const results: ExportResult[] = [];
  const parsed = new Map<string, Promise<PDFDocument>>();
  let formsWriter: Writer | null = null;

  /** Each source parsed once per batch; the main one gets its forms filled. */
  const source = (srcId: string) => {
    let pending = parsed.get(srcId);
    if (!pending) {
      pending = PDFDocument.load(bytesFor(srcId), { updateMetadata: false, parseSpeed: PDF_LIB_STEP }).then(async (pdf) => {
        if (srcId === doc.mainSource) {
          pdf.registerFontkit(fontkit);
          formsWriter = new Writer(pdf, doc, options);
          await fillForms(pdf, doc, formsWriter);
        }
        return pdf;
      });
      parsed.set(srcId, pending);
    }
    return pending;
  };

  for (const pages of groupPages) {
    const isWhole = pages.length === doc.pages.length;

    if (isWhole) {
      // 2a. The whole document: keep the main file as the base so its forms,
      //     bookmarks and metadata survive.
      const out = await PDFDocument.load(bytesFor(doc.mainSource), { updateMetadata: false, parseSpeed: PDF_LIB_STEP });
      out.registerFontkit(fontkit);
      const writer = new Writer(out, doc, options);
      await fillForms(out, doc, writer);

      const mainPages = out.getPages();
      const copied = new Map<string, Map<number, PDFPage>>();
      for (const srcId of new Set(pages.map((p) => p.src))) {
        if (srcId === doc.mainSource) continue;
        const indices = [...new Set(pages.filter((p) => p.src === srcId).map((p) => p.index))];
        const result = await out.copyPages(await source(srcId), indices);
        copied.set(srcId, new Map(indices.map((index, i) => [index, result[i]])));
      }
      const targets = pages.map((p) =>
        p.src === doc.mainSource ? mainPages[p.index] : copied.get(p.src)!.get(p.index)!,
      );

      const unchanged = targets.length === mainPages.length && targets.every((t, i) => t === mainPages[i]);
      if (!unchanged) {
        // Append everything in the new order, then drop the original run from
        // the front. Pages that weren't re-added fall out of the page tree,
        // and the clean-up pass removes their content from the file.
        const originalCount = out.getPageCount();
        for (const page of targets) out.addPage(page);
        for (let i = 0; i < originalCount; i++) out.removePage(0);
      }
      for (let i = 0; i < pages.length; i++) await decoratePage(out.getPage(i), pages[i], doc, writer);
      await finishPages(out, pages, doc, writer);
      writeAttachments(out, doc);
      dropDeadLinks(out);
      keepVersion(out, [...new Set(pages.map((p) => p.src))].map(bytesFor));
      results.push(await finish(out, writer, warnings, !unchanged, options, doc.lang, { info: doc.documentInfo, edited: doc.propertiesEdited }));
      continue;
    }

    // 2b. Some pages: start a fresh file and copy just those in. A copied page
    //     can still drag others along (a link, a comment or a form field
    //     pointing at them), so this gets the clean-up pass too.
    const out = await PDFDocument.create();
    out.registerFontkit(fontkit);
    const writer = new Writer(out, doc, options);
    const copiedPages: PDFPage[] = new Array(pages.length);
    for (const srcId of new Set(pages.map((p) => p.src))) {
      const positions = pages.map((p, i) => (p.src === srcId ? i : -1)).filter((i) => i >= 0);
      const result = await out.copyPages(await source(srcId), positions.map((i) => pages[i].index));
      positions.forEach((pos, k) => (copiedPages[pos] = result[k]));
    }
    for (const page of copiedPages) out.addPage(page);
    for (let i = 0; i < pages.length; i++) await decoratePage(out.getPage(i), pages[i], doc, writer);
    await finishPages(out, pages, doc, writer);
    dropDeadLinks(out);
    keepVersion(out, [...new Set(pages.map((p) => p.src))].map(bytesFor));
    const result = await finish(out, writer, warnings, true, options, doc.lang, { info: doc.documentInfo, edited: doc.propertiesEdited });
    if (formsWriter) result.warnings = [...new Set([...result.warnings, ...(formsWriter as Writer).warnings])];
    results.push(result);
  }
  return results;
}
