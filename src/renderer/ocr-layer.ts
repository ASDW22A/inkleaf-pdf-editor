// SPDX-License-Identifier: GPL-3.0-or-later
// The invisible text layer laid over a recognised page.
//
// Tesseract can hand back a PDF holding only its text, but for a line written
// right to left it writes that text with a mirrored matrix (a = -1): the
// letters are in reading order and are painted from the right. Readers take
// the mirror for a half turn, so the layer comes back upside down and with its
// words reversed - pdf.js, which draws this app's pages, reports every Arabic
// run at 180 degrees and hands its letters back the other way round.
//
// So the layer is written here instead, word by word, where Tesseract found
// them, with the plain left-to-right matrices every reader agrees on. The
// letters of a word go down in the order they are painted, which is how this
// app's own Arabic files carry them and what a reader turns back into reading
// order, and each letter is encoded on its own: a word handed to a shaper in
// one piece comes back as joined forms and ligatures, and a reader then finds
// the letters of a ligature in the wrong order.

import { PDFDocument, PDFOperator, type PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

/** One recognised word, in the pixels of the picture Tesseract was given. */
export interface LayerWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** One recognised line: its words and the baseline they sit on. */
export interface LayerLine {
  words: LayerWord[];
  /** The baseline, in pixels from the top of the picture. */
  baseline: number;
}

export interface Layer {
  /** The picture's size, in pixels; the layer uses them as points. */
  width: number;
  height: number;
  lines: LayerLine[];
}

/** The font files the layer is written with. */
export interface LayerFonts {
  /** The face for a letter: the Arabic one for Arabic, the other for the rest. */
  face: (arabic: boolean) => Promise<Uint8Array>;
}

/** Arabic letters, and the ones it shares with the other right-to-left scripts. */
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
/** Letters of any right-to-left script, to tell which side a line starts on. */
const RTL = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/**
 * Marks Tesseract puts around a Latin word inside an Arabic line. Each word
 * already has its own place in the layer, so they say nothing and are dropped.
 */
const MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const clean = (text: string) => text.replace(MARKS, '').trim();

/** Commands written as they are: pdf-lib has no operator for a whole text block. */
function raw(text: string): PDFOperator {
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

/** A word's letters, in the order they are painted, in one script at a time. */
function painted(text: string): { text: string; arabic: boolean }[] {
  const letters = RTL.test(text) ? [...text].reverse() : [...text];
  const runs: { text: string; arabic: boolean }[] = [];
  for (const ch of letters) {
    const arabic = ARABIC.test(ch);
    const last = runs[runs.length - 1];
    if (last && last.arabic === arabic) last.text += ch;
    else runs.push({ text: ch, arabic });
  }
  return runs;
}

/**
 * A page holding the text of a recognised picture and nothing else. It is
 * sized in the picture's own pixels and laid over the page by the caller, so
 * every word keeps the place Tesseract found it.
 */
export async function textLayerPdf(layer: Layer, fonts: LayerFonts): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  const page = out.addPage([Math.max(1, layer.width), Math.max(1, layer.height)]);
  const faces = new Map<boolean, { font: PDFFont; tag: string }>();
  const faceFor = async (arabic: boolean) => {
    let face = faces.get(arabic);
    if (!face) {
      const font = await out.embedFont(await fonts.face(arabic), { subset: true });
      const tag = page.node.newFontDictionary(arabic ? 'IkOcrArabic' : 'IkOcrLatin', font.ref).toString();
      face = { font, tag };
      faces.set(arabic, face);
    }
    return face;
  };

  const commands: string[] = ['q', 'BT', '3 Tr'];
  for (const line of layer.lines) {
    const words = line.words
      .map((w) => ({ ...w, text: clean(w.text) }))
      .filter((w) => w.text && w.x1 > w.x0);
    if (!words.length) continue;
    const right = words.some((w) => RTL.test(w.text));
    // read from the side the line starts on, so the layer's order is the
    // order the words are read in
    words.sort((l, r) => (right ? r.x1 - l.x1 : l.x0 - r.x0));
    const lineHeight = Math.max(...words.map((w) => w.y1 - w.y0));
    const y = layer.height - line.baseline;
    for (const word of words) {
      const runs = await Promise.all(painted(word.text).map(async (run) => ({ ...run, face: await faceFor(run.arabic) })));
      // the size that makes the word as wide as the box Tesseract found: the
      // width is what selection and editing go by, and a word that fills its
      // box keeps its place on the page. The line says how tall it may be.
      const unit = runs.reduce((n, run) => n + [...run.text].reduce((m, ch) => m + run.face.font.widthOfTextAtSize(ch, 1), 0), 0);
      const fit = unit > 0 ? (word.x1 - word.x0) / unit : lineHeight;
      const size = Math.min(Math.max(fit, lineHeight * 0.5), lineHeight * 1.1);
      const natural = runs.reduce((n, run) => n + [...run.text].reduce((m, ch) => m + run.face.font.widthOfTextAtSize(ch, size), 0), 0);
      const stretch = natural > 0 ? Math.min(Math.max((100 * (word.x1 - word.x0)) / natural, 50), 200) : 100;
      let x = word.x0;
      for (const run of runs) {
        // one code per letter, all in one showing: nothing joins two of them
        const codes = [...run.text].map((ch) => run.face.font.encodeText(ch).toString().slice(1, -1)).join('');
        commands.push(`/${run.face.tag} ${size.toFixed(2)} Tf ${stretch.toFixed(2)} Tz 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm <${codes}> Tj`);
        x += [...run.text].reduce((n, ch) => n + run.face.font.widthOfTextAtSize(ch, size), 0);
      }
    }
  }
  commands.push('ET', 'Q');
  page.pushOperators(raw(commands.join('\n')));
  return out.save();
}
