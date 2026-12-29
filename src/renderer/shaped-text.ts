// SPDX-License-Identifier: GPL-3.0-or-later
// Reading text a PDF stored as shaped glyphs.
//
// A PDF made by a browser (Chrome's print-to-PDF, Google Docs, Slack) or by
// Word sets Arabic in the joined forms the font drew: the font's ToUnicode
// maps each glyph to a presentation form (U+FE8E, ...), and the page draws
// them left to right, which for Arabic is the reverse of the order they are
// read in. Acrobat and poppler put the letters back and turn them round on the
// way out, so `pdftotext` looks right; pdf.js hands the forms over as they are,
// so copying a line gives "ﺮﻴﺧﻷا" instead of "الأخير", and searching for a word
// finds nothing.
//
// These helpers give back the letters the document says: the plain letter
// instead of its joined form, in reading order. Text that is already stored
// that way (a PDF from LibreOffice or from this app, say) is left untouched,
// which is what the presence of the joined forms tells apart.

/** The blocks the joined forms live in: Arabic presentation forms A and B, and Hebrew's. */
const FORMS = /[\uFB1D-\uFB4F\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Hebrew and Arabic letters (the joined forms included), but not their digits. */
const RTL = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** Latin letters, the scripts written alongside Arabic, and every kind of digit. */
/* eslint-disable-next-line no-misleading-character-class -- script ranges, combining marks included on purpose */
const LTR = /[A-Za-z\u00C0-\u024F\u0370-\u058F\u0900-\u0DFF\u0E00-\u0E7F\u3000-\u9FFF\uAC00-\uD7AF0-9\u0660-\u0669\u06F0-\u06F9\u066B\u066C]/;

/** True when the text holds the joined forms a shaped font maps its glyphs to. */
export const isShaped = (text: string) => FORMS.test(text);

/**
 * The letter behind each joined form: "ﺮ" becomes "ر", "ﻻ" becomes "لا".
 * Everything else is left exactly as it was, so a PDF that already stores
 * letters keeps its own text (accents, ligatures and all).
 */
export function baseLetters(text: string): string {
  if (!FORMS.test(text)) return text;
  let out = '';
  for (const ch of text) out += FORMS.test(ch) ? ch.normalize('NFKC') : ch;
  return out;
}

export type Direction = 'rtl' | 'ltr' | 'none';

/** Which way a character reads. Punctuation and spaces read either way. */
export function directionOf(ch: string): Direction {
  if (LTR.test(ch)) return 'ltr';
  if (RTL.test(ch)) return 'rtl';
  return 'none';
}

/** One run of a line that reads one way, with the spaces and marks around it. */
export interface ReadingRun<T> {
  items: T[];
  direction: Direction;
}

/**
 * A line's runs in the order they're read: a right-to-left line is drawn from
 * its last word to its first, so its runs come back to front, and the letters
 * inside a right-to-left run are drawn back to front too. Runs of Latin or of
 * digits keep their own order — a number is written the same way either way
 * round.
 */
export function readingRuns<T>(items: readonly T[], direction: (item: T) => Direction): ReadingRun<T>[] {
  const runs: ReadingRun<T>[] = [];
  for (const item of items) {
    const dir = direction(item);
    const last = runs[runs.length - 1];
    if (!last) {
      runs.push({ items: [item], direction: dir });
    } else if (dir === 'none') {
      // a space or a comma belongs to the run it sits in
      last.items.push(item);
    } else if (last.direction === 'none') {
      last.items.push(item);
      last.direction = dir;
    } else if (last.direction === dir) {
      last.items.push(item);
    } else {
      runs.push({ items: [item], direction: dir });
    }
  }
  return runs;
}

/** The same runs, put in reading order. */
export function inReadingOrder<T>(items: readonly T[], direction: (item: T) => Direction): T[] {
  return readingRuns(items, direction)
    .reverse()
    .flatMap((run) => (run.direction === 'rtl' ? [...run.items].reverse() : run.items));
}

/**
 * A line (or a block of them) as it reads: joined forms turned back into
 * letters, and right-to-left lines put in reading order. Text with no joined
 * forms in it is returned untouched.
 */
export function readingOrder(text: string): string {
  if (!isShaped(text)) return text;
  return text
    .split('\n')
    .map((line) => {
      if (!isShaped(line)) return line;
      const letters = baseLetters(line);
      const chars = [...letters];
      // a run's trailing space ends up in front once the line is turned round
      return inReadingOrder(chars, directionOf).join('').trim();
    })
    .join('\n');
}

/** The parts of a pdf.js text item these helpers need. */
export interface ShapedItem {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
}

const isText = (item: ShapedItem): item is { str: string; transform: number[]; width: number } =>
  typeof item.str === 'string' && Array.isArray(item.transform) && typeof item.width === 'number';

/** Where an item sits on the page: its baseline, and the size it's set in. */
function place(item: { transform: number[] }) {
  const [a, b, c, d, , f] = item.transform;
  return { y: f, angle: (Math.atan2(b, a) * 180) / Math.PI, size: Math.hypot(c, d) || Math.hypot(a, b) || 1 };
}

const sameLine = (p: ReturnType<typeof place>, q: ReturnType<typeof place>) =>
  Math.abs(p.angle - q.angle) < 1 && Math.abs(p.y - q.y) <= Math.max(p.size, q.size) * 0.5;

/**
 * A page's text items with the shaped lines put back in reading order, each
 * item carrying the plain letter instead of the joined form. Items that
 * aren't text (marked content) stay where they are, and lines with no joined
 * forms in them are left exactly as pdf.js gave them.
 */
export function readableItems<T>(items: readonly T[]): T[] {
  const list = items as readonly (T & ShapedItem)[];
  const slots: number[] = [];
  list.forEach((item, i) => { if (isText(item)) slots.push(i); });
  const text = slots.map((i) => list[i] as T & { str: string; transform: number[]; width: number });
  if (!text.some((item) => isShaped(item.str))) return list.slice();

  // into lines, in the order they're drawn
  const lines: (typeof text)[] = [];
  for (const item of text) {
    const last = lines[lines.length - 1];
    if (last && sameLine(place(last[0]), place(item))) last.push(item);
    else lines.push([item]);
  }

  const ordered: typeof text = [];
  for (const line of lines) {
    const lineText = line.map((item) => item.str).join('');
    if (!isShaped(lineText)) {
      for (const item of line) ordered.push(item);
      continue;
    }
    // A shaped line is drawn from its last word to its first, so the whole
    // line turns round; the letters of a word are the glyphs themselves, so
    // turning the glyphs round is what puts the word right. A run of digits
    // (and Latin beside it) is written the same way either way round, so it
    // stays as it is and travels as one piece.
    const atoms: { ltr: boolean; items: (typeof text) }[] = [];
    for (const item of line) {
      const letter = firstLetter(item.str);
      const ltr = letter !== '' && directionOf(letter) === 'ltr';
      const last = atoms[atoms.length - 1];
      // A space or a dash carries no direction of its own. Inside a Latin run
      // it belongs to the run, or "Rent for the flat 2026" is turned round a
      // word at a time and comes out "flat 2026 Rent for the". Beside a
      // right-to-left word it stays a piece of its own, which is what keeps
      // the spaces between Arabic words in place when the line turns round.
      if (last && last.ltr && (ltr || letter === '')) last.items.push(item);
      else atoms.push({ ltr, items: [item] });
    }
    const turned = [...atoms].reverse();
    // the space at the end of a line is drawn at its left edge, so it comes
    // out in front once the line is turned round: put it back at the end
    const first = turned[0];
    if (first && !first.ltr && first.items.length === 1 && !first.items[0].str.trim() && turned.length > 1) {
      turned.push(turned.shift()!);
    }
    for (const atom of turned) {
      for (const item of atom.items) ordered.push({ ...item, str: baseLetters(item.str) });
    }
  }

  const out = list.slice();
  slots.forEach((slot, i) => { out[slot] = ordered[i] as T & ShapedItem; });
  return out;
}

function firstLetter(text: string): string {
  for (const ch of text) if (directionOf(ch) !== 'none') return ch;
  return '';
}

/**
 * A page's text stream with the same reading applied to it, for the text
 * layer: pdf.js hands the words over in the order the page drew them, which
 * for a shaped line is back to front, and the browser copies a selection in
 * the order it finds them in.
 */
export function readableStream<T>(source: ReadableStream<{ items: T[] }>): ReadableStream<{ items: T[] }> {
  // the page's text arrives a few items at a time, and a line can only be put
  // right once all of it is here: it is held until the page is done
  let held: { items: T[] } | null = null;
  let all: T[] = [];
  // the chunk's other fields are pdf.js's too: `styles` arrives with the text
  // and a layer that loses it has runs with no style at all
  let extra: Record<string, unknown> = {};
  return source.pipeThrough(new TransformStream<{ items: T[] }, { items: T[] }>({
    transform(chunk) {
      held ??= chunk;
      const { items, ...rest } = chunk as { items: T[] } & Record<string, unknown>;
      extra = { ...extra, ...rest };
      all = all.concat(items);
    },
    flush(controller) {
      if (held) controller.enqueue({ ...held, ...extra, items: readableItems(all) } as { items: T[] });
    },
  }));
}

/**
 * One run of a PDF's own text as it reads: the joined forms a shaped font maps
 * its glyphs to, back to the letters. This is the half that lives inside a
 * run — which runs make a line, which way a line reads and where a gap is a
 * word space belong to pageText (text-finder.ts).
 */
export function decodeRun(text: string): string {
  return baseLetters(text);
}
