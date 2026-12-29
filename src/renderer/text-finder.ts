// SPDX-License-Identifier: GPL-3.0-or-later
import { core } from './core';
import { foldWithMap } from './text-search';
import { documentFont, type DocumentFont } from './custom-fonts';
import type { EditorDoc } from './document';
import { BASELINE, LINE_HEIGHT, measureText } from './fonts';
import { newId, rotateVec, unionBox } from './geometry';
import { pageFontFacts } from './pdf-fonts';
import type { Box, FontFamily, ReplaceAnnot, TextAlign, TextStyle } from './types';
import type { PDFPageProxy } from './pdf';
import { decodeRun, isShaped } from './shaped-text';
import type { PageView, Viewer } from './viewer';

export interface TextRun {
  str: string;
  /** Baseline start in user space. */
  x: number;
  y: number;
  /** Length along the baseline, in points. */
  width: number;
  size: number;
  /** Counter-clockwise, degrees. */
  angle: number;
  font: FontFamily;
  bold: boolean;
  italic: boolean;
  /** The font's name inside the PDF, e.g. "ABCDEF+Calibri". */
  fontName: string;
}

const cache = new WeakMap<object, Promise<TextRun[]>>();

export const ASCENT = 0.9;
export const DESCENT = 0.24;

/**
 * How far a run's glyphs actually reach above and below the baseline: the ink,
 * as against ASCENT and DESCENT, which are the roomier typographic line box
 * (hit-testing a line shouldn't need the exact pixel).
 *
 * Every box that becomes a redaction rect has to be the ink box. The core
 * takes out each glyph a box touches, not only the ones it swallows whole, so
 * a cover built on the line box would reach into the descenders of the line
 * above and take that line out with it.
 *
 * Both sit a little inside the core's own glyph box (0.75 above the baseline,
 * 0.22 below, core/src/redact.rs): a cover still has to reach the glyph to take
 * it out, and must not reach the next line.
 */
export const INK_ASCENT = 0.72;
export const INK_DESCENT = 0.21;

function guessFamily(family: string, name: string): FontFamily {
  const s = `${family} ${name}`.toLowerCase();
  if (/mono|courier|consol|menlo/.test(s)) return 'mono';
  if (/serif|times|georgia|garamond|roman|cambria|minion|book/.test(s) && !/sans/.test(s)) return 'serif';
  return 'sans';
}

/** Text runs on a page with enough geometry to hit-test and replace them. */
export function textRuns(view: PageView): Promise<TextRun[]> {
  return pageRuns(view.pdfPage!);
}

/** The same, for a page that may not be on screen (Find, Compare). */
export function pageRuns(page: PDFPageProxy): Promise<TextRun[]> {
  let pending = cache.get(page);
  if (!pending) {
    pending = readRuns(page);
    cache.set(page, pending);
  }
  return pending;
}

/**
 * A page's runs, read the same way whether the page has ever been drawn: the
 * fonts are waited for (pdf-fonts.ts), so a page nobody has drawn still knows
 * its weights, its slants and the names Edit text needs to find the file's own
 * font. A page that lost a font that way is not kept, so the next read can
 * correct it rather than the rest of the session repeating it.
 */
async function readRuns(page: PDFPageProxy): Promise<TextRun[]> {
  const content = await page.getTextContent();
  const facts = await pageFontFacts(page, content.items.flatMap((item) => ('str' in item && item.str.trim() ? [item.fontName] : [])));
  const runs: TextRun[] = [];
  let lost = false;
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const [a, b, c, d, e, f] = item.transform as number[];
    const size = Math.hypot(c, d) || Math.hypot(a, b);
    if (!size || !item.width) continue;
    const style = content.styles[item.fontName] ?? { fontFamily: '' };
    if ((style as { vertical?: boolean }).vertical) continue;

    const font = facts.get(item.fontName);
    if (font?.missing) lost = true;
    const name = font?.name ?? '';
    runs.push({
      // a shaped font maps its glyphs to joined forms: back to the letters.
      // Only for text that really is shaped - a run of ordinary letters is
      // left exactly as pdf.js gave it, or its offsets stop matching the page
      str: isShaped(item.str) ? decodeRun(item.str) : item.str,
      x: e,
      y: f,
      width: item.width,
      size,
      angle: (Math.atan2(b, a) * 180) / Math.PI,
      font: guessFamily(style.fontFamily, name),
      bold: font?.bold ?? false,
      italic: font?.italic ?? false,
      fontName: name,
    });
  }
  if (lost) cache.delete(page);
  return runs;
}

export function runAt(runs: TextRun[], x: number, y: number, tol = 1): TextRun | null {
  for (const run of runs) {
    const [lx, ly] = rotateVec(x - run.x, y - run.y, -run.angle);
    if (lx >= -tol && lx <= run.width + tol && ly >= -run.size * DESCENT - tol && ly <= run.size * ASCENT + tol) {
      return run;
    }
  }
  return null;
}

/** The area a run occupies, as an axis-aligned box in user space. */
export function runBox(run: TextRun, pad = 0.6): Box {
  const corner = (lx: number, ly: number): [number, number] => {
    const [dx, dy] = rotateVec(lx, ly, run.angle);
    return [run.x + dx, run.y + dy];
  };
  const top = run.size * INK_ASCENT, bottom = -run.size * INK_DESCENT;
  return unionBox([corner(-pad, bottom), corner(run.width + pad, bottom), corner(-pad, top), corner(run.width + pad, top)]);
}

export type RGB = [number, number, number];

const hex = ([r, g, b]: RGB) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const distance = (p: RGB, q: RGB) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

// A letter's colour can only be read where its ink covers a whole pixel. At a
// small zoom one pixel of the page is a blend of the letter and the paper
// around it, and the "ink" sampled from it came out a washed-out grey: editing
// a red heading at 30% zoom saved it a pale pink. Below this many device
// pixels to a point the page is drawn again, off screen and larger, and the
// colours are read from that picture instead of the one on screen.
const MIN_INK_PIXELS = 4;
const SAMPLE_SCALE = 4;
const MAX_SAMPLE_PIXELS = 20_000_000;

/** Device pixels the page's current picture puts on one point of the page. */
function pixelsPerPoint(view: PageView): number {
  const source = view.base.width ? view.base : view.preview;
  const css = view.viewport?.width || source.width || 1;
  return (source.width / css) * (view.viewport?.scale ?? 1);
}

/** The page drawn off screen at `scale`, and the two readers colorsAround wants. */
async function offscreenPicture(view: PageView, scale: number) {
  const page = view.pdfPage;
  if (!page) return null;
  const viewport = page.getViewport({ scale, rotation: view.viewport?.rotation ?? 0 });
  if (!viewport.width || !viewport.height || viewport.width * viewport.height > MAX_SAMPLE_PIXELS) return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport } as never).promise;
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  const sample = (x: number, y: number): RGB => {
    const px = Math.max(0, Math.min(width - 1, Math.round(x)));
    const py = Math.max(0, Math.min(height - 1, Math.round(y)));
    const i = (py * width + px) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const toPixels = (x: number, y: number) => viewport.convertToViewportPoint(x, y) as [number, number];
  return { sample, toPixels };
}

/**
 * Works out the background and ink colours of a run by looking at the
 * rendered page: the background is the most common colour just outside the
 * run's box, the ink is whatever inside differs from it the most. The page on
 * screen is used when it is sharp enough for the ink to cover its pixels;
 * below that the page is drawn again, off screen, at SAMPLE_SCALE.
 */
async function sampleColors(viewer: Viewer, view: PageView, box: Box): Promise<{ background: string; ink: string }> {
  if (pixelsPerPoint(view) < MIN_INK_PIXELS) {
    const sharp = await offscreenPicture(view, SAMPLE_SCALE).catch(() => null);
    if (sharp) return colorsAround(sharp.sample, sharp.toPixels, box);
  }
  return colorsAround((x, y) => view.sample(x, y), (x, y) => viewer.toLocal(view, x, y), box);
}

/**
 * The same, for any picture of a page: `sample` reads a pixel, `toPixels`
 * turns a point on the page (user space) into that picture's coordinates.
 * Translate PDF uses it on pages drawn off screen.
 */
export function colorsAround(
  sample: (x: number, y: number) => RGB,
  toPixels: (x: number, y: number) => [number, number],
  box: Box,
): { background: string; ink: string } {
  const view = { sample };
  const corners = [toPixels(box.x, box.y), toPixels(box.x + box.w, box.y + box.h)];
  const x0 = Math.min(corners[0][0], corners[1][0]), x1 = Math.max(corners[0][0], corners[1][0]);
  const y0 = Math.min(corners[0][1], corners[1][1]), y1 = Math.max(corners[0][1], corners[1][1]);

  const counts = new Map<string, { rgb: RGB; n: number }>();
  const edge = 2;
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const points: [number, number][] = [
      [x0 + (x1 - x0) * t, y0 - edge],
      [x0 + (x1 - x0) * t, y1 + edge],
      [x0 - edge, y0 + (y1 - y0) * t],
      [x1 + edge, y0 + (y1 - y0) * t],
    ];
    for (const [px, py] of points) {
      const rgb = view.sample(px, py);
      // bucket similar shades together so anti-aliasing doesn't win
      const key = rgb.map((v) => v >> 3).join(',');
      const entry = counts.get(key);
      if (entry) entry.n++;
      else counts.set(key, { rgb, n: 1 });
    }
  }
  const background = [...counts.values()].sort((a, b) => b.n - a.n)[0]?.rgb ?? [255, 255, 255];

  let ink: RGB = [0, 0, 0];
  let best = 0;
  for (let i = 1; i < 24; i++) {
    for (let j = 1; j < 6; j++) {
      const rgb = view.sample(x0 + ((x1 - x0) * i) / 24, y0 + ((y1 - y0) * j) / 6);
      const d = distance(rgb, background);
      if (d > best) {
        best = d;
        ink = rgb;
      }
    }
  }
  if (best < 60) ink = background[0] + background[1] + background[2] > 380 ? [0, 0, 0] : [255, 255, 255];
  return { background: hex(background), ink: hex(ink) };
}

export async function replacementFor(viewer: Viewer, view: PageView, run: TextRun): Promise<ReplaceAnnot> {
  const cover = runBox(run);
  const { background, ink } = await sampleColors(viewer, view, cover);
  const size = Math.round(run.size * 10) / 10;
  // our text frame starts at the top of the line box, a little above the baseline
  const [dx, dy] = rotateVec(0, size * BASELINE, run.angle);
  return {
    id: newId('r'),
    type: 'replace',
    x: run.x + dx,
    y: run.y + dy,
    angle: run.angle,
    text: run.str,
    original: run.str,
    size,
    font: run.font,
    bold: run.bold,
    italic: run.italic,
    color: ink,
    cover: { ...cover, color: background },
  };
}

/**
 * Whether a paragraph's lines look like prose that wrapped: every line but the
 * last runs nearly the whole width of the block, and the last one stops short.
 * A column of short entries — a table's cells, a list of amounts — is grouped
 * as a paragraph by paragraphOf but is not wrapped prose, and re-flowing it
 * would run its entries together into one line.
 */
export function looksWrapped(lines: readonly TextRun[][]): boolean {
  if (lines.length < 2) return false;
  const widths = lines.map((line) => {
    const boxes = line.map((r) => runBox(r));
    const left = Math.min(...boxes.map((b) => b.x));
    const right = Math.max(...boxes.map((b) => b.x + b.w));
    return { w: right - left };
  });
  const block = Math.max(...widths.map((l) => l.w));
  if (block <= 0) return false;
  const filled = widths.slice(0, -1);
  return filled.every((l) => l.w >= block * 0.75) && widths[widths.length - 1].w <= block * 0.98;
}

/**
 * Whether the block's words all share one style. One replacement mark carries
 * one style, so re-flowing a paragraph with a larger word in it, or a bold
 * name, would quietly restyle the words that differ: those blocks are edited a
 * line at a time instead.
 */
export function blockHasOtherStyles(lines: readonly TextRun[][], runs: readonly TextRun[], run: TextRun): boolean {
  const boxes = lines.flat().map((r) => runBox(r));
  const left = Math.min(...boxes.map((b) => b.x));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const top = Math.max(...boxes.map((b) => b.y + b.h));
  const bottom = Math.min(...boxes.map((b) => b.y));
  const same = (a: TextRun) => Math.abs(a.size - run.size) < 0.6 && a.bold === run.bold && a.italic === run.italic && a.font === run.font;
  return runs.some((r) => {
    if (same(r)) return false;
    const b = runBox(r);
    return b.x < right && b.x + b.w > left && b.y < top && b.y + b.h > bottom;
  });
}

/**
 * Whether the block's last line runs to its right edge, so its words carry on
 * somewhere else — the next page, the next column — and re-flowing what is
 * here would move words that belong to what is not.
 */
export function blockLinesRunOff(lines: readonly TextRun[][]): boolean {
  if (lines.length < 2) return false;
  const widths = lines.map((line) => {
    const boxes = line.map((r) => runBox(r));
    return Math.max(...boxes.map((b) => b.x + b.w)) - Math.min(...boxes.map((b) => b.x));
  });
  const block = Math.max(...widths);
  return block > 0 && widths[widths.length - 1] > block * 0.98;
}

/**
 * A whole paragraph as one mark, so an edit to any of its lines re-wraps the
 * paragraph inside its own block: the words are laid out again from the block's
 * left margin to its right one, the lines below move up or down, and the run he
 * edited keeps its font, size and colour. The cover hides the words the file
 * draws underneath, exactly as a one-line replacement does.
 */
/**
 * The alignment a paragraph already has, read from where its lines sit inside
 * the block they make together: flush to the right edge with a ragged left one
 * is right-aligned (what an Arabic paragraph usually is), flush to both edges
 * is justified, and a short last line says nothing either way. A single line
 * has no second edge to compare with, so it keeps the plain left default.
 */
export function paragraphAlign(lines: readonly TextRun[][]): TextAlign {
  const boxes = lines.map((line) => {
    const b = line.map((r) => runBox(r));
    return { left: Math.min(...b.map((x) => x.x)), right: Math.max(...b.map((x) => x.x + x.w)) };
  });
  if (boxes.length < 2) return 'left';
  const left = Math.min(...boxes.map((b) => b.left));
  const right = Math.max(...boxes.map((b) => b.right));
  if (!(right - left > 0)) return 'left';
  const tol = 1.5;
  const flushLeft = (b: { left: number }) => b.left - left <= tol;
  const flushRight = (b: { right: number }) => right - b.right <= tol;
  // the last line of a paragraph is short by nature, so the rest vote first
  const body = boxes.slice(0, -1);
  const last = boxes[boxes.length - 1];
  // justified: every body line reaches both edges. Two of them are needed to
  // say so, because one line is the block's own width by definition.
  if (body.length >= 2 && body.every((b) => flushLeft(b) && flushRight(b))) return 'justify';
  // right-aligned: the body ends together on the right, and at least one line
  // starts further in than the block's left edge
  if (body.every(flushRight) && body.some((b) => !flushLeft(b))) return 'right';
  if (body.every(flushLeft) && body.some((b) => !flushRight(b))) return 'left';
  // a two-line paragraph has only one body line, so its last line decides
  if (body.every(flushRight) && flushRight(last) && !flushLeft(last)) return 'right';
  if (body.every(flushLeft) && flushLeft(last) && !flushRight(last)) return 'left';
  const centred = boxes.every((b) => Math.abs((b.left - left) - (right - b.right)) <= Math.max(2, (right - left) * 0.02));
  return centred ? 'center' : 'left';
}

export async function paragraphReplacement(viewer: Viewer, view: PageView, lines: TextRun[][], run: TextRun): Promise<ReplaceAnnot> {
  const boxes = lines.map((line) => {
    const b = line.map((r) => runBox(r));
    return {
      left: Math.min(...b.map((x) => x.x)),
      right: Math.max(...b.map((x) => x.x + x.w)),
      bottom: Math.min(...b.map((x) => x.y)),
      top: Math.max(...b.map((x) => x.y + x.h)),
    };
  });
  const left = Math.min(...boxes.map((b) => b.left));
  const right = Math.max(...boxes.map((b) => b.right));
  const bottom = Math.min(...boxes.map((b) => b.bottom));
  const top = Math.max(...boxes.map((b) => b.top));
  const cover = { x: left, y: bottom, w: right - left, h: top - bottom };
  const { background, ink } = await sampleColors(viewer, view, cover);
  const size = Math.round(run.size * 10) / 10;
  const [dx, dy] = rotateVec(0, size * BASELINE, run.angle);
  // the paragraph's words as one flowing string: its old line breaks are not
  // breaks any more once it re-wraps, and keeping them would wrap each old line
  // again on top of the block's own measure (bolding one word was enough to
  // turn four lines into six, with orphan words)
  const text = lines.map((line) => lineText(line)).join(' ');
  // the frame starts at the top of the first line's box, a little above its baseline
  const firstLine = lines[0];
  const firstBaseline = Math.max(...firstLine.map((r) => r.y));
  // How far apart the file set this paragraph's own baselines, in sizes: kept on
  // the mark so one edited word does not close the paragraph up to the usual
  // 1.2. A paragraph of one line has no spacing to measure and says nothing.
  const baselineOf = (line: TextRun[]) => Math.max(...line.map((r) => r.y));
  const step = lines.length > 1 ? (baselineOf(lines[0]) - baselineOf(lines[lines.length - 1])) / (lines.length - 1) : 0;
  const measuredLeading = step > 0 ? Math.round((step / size) * 1000) / 1000 : 0;
  return {
    id: newId('r'),
    type: 'replace',
    x: left + dx,
    y: firstBaseline + dy,
    angle: run.angle,
    text,
    original: text,
    size,
    font: run.font,
    bold: run.bold,
    italic: run.italic,
    color: ink,
    // the paragraph keeps the edge it already had: a right-aligned Arabic
    // paragraph that re-wraps left-aligned is not the same paragraph
    align: paragraphAlign(lines),
    wrap: right - left,
    ...(measuredLeading > 0 && Math.abs(measuredLeading - LINE_HEIGHT) > 0.01 ? { leading: measuredLeading } : {}),
    cover: { ...cover, color: background },
  };
}

/**
 * Whether a line is set one way throughout: one size, one face, one slant. A
 * mark carries one style, so a line drawn in pieces of different styles cannot
 * be retyped as one without restyling the words that differ.
 */
export function lineHasOneStyle(line: TextLine): boolean {
  const first = line.runs[0];
  if (!first) return false;
  return line.runs.every((r) => Math.abs(r.size - first.size) < 0.6 && r.bold === first.bold
    && r.italic === first.italic && r.font === first.font && Math.abs(r.angle - first.angle) < 0.5);
}

/**
 * One line retyped as a single mark over the space its runs take.
 *
 * A word the file drew as several runs - every Arabic word in a page printed
 * by Chrome, and every word on a page OCR has read - is one word on the page,
 * and the only way to write it back is the whole line at once: a mark covers a
 * box and carries a string, so half a word cannot be put back into the run
 * that held half of it.
 */
export async function lineReplacement(viewer: Viewer, view: PageView, line: TextLine): Promise<ReplaceAnnot> {
  const runs = line.runs;
  const boxes = runs.map((r) => runBox(r));
  const left = Math.min(...boxes.map((b) => b.x));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.min(...boxes.map((b) => b.y));
  const top = Math.max(...boxes.map((b) => b.y + b.h));
  const cover = { x: left, y: bottom, w: right - left, h: top - bottom };
  const { background, ink } = await sampleColors(viewer, view, cover);
  const first = runs[0];
  const size = Math.round(first.size * 10) / 10;
  const [dx, dy] = rotateVec(0, size * BASELINE, first.angle);
  const baseline = Math.max(...runs.map((r) => r.y));
  return {
    id: newId('r'),
    type: 'replace',
    x: left + dx,
    y: baseline + dy,
    angle: first.angle,
    text: line.text,
    original: line.text,
    size,
    font: first.font,
    bold: first.bold,
    italic: first.italic,
    color: ink,
    // a line that reads right to left keeps its right edge, the way an Arabic
    // line does: shorter words leave the gap at the left, not at the start
    align: readsRtl({ y: baseline, size: first.size, runs }) ? 'right' : 'left',
    cover: { ...cover, color: background },
  };
}

/**
 * The paragraph a line belongs to: its own line, and the lines above and
 * below that line up with it in the same column, stopping at a blank gap, a
 * change of size, or a line that doesn't overlap it. Lines come back top to
 * bottom, each with its runs left to right.
 *
 * Worked in the clicked run's own frame, so a turned page groups the same way
 * an upright one does.
 */
export function paragraphOf(runs: readonly TextRun[], run: TextRun): TextRun[][] {
  const frame = (r: TextRun) => {
    const [x0, y] = rotateVec(r.x - run.x, r.y - run.y, -run.angle);
    const [x1] = rotateVec(r.x + r.width - run.x, r.y - run.y, -run.angle);
    return { x0: Math.min(x0, x1), x1: Math.max(x0, x1), y, r };
  };
  const parts = runs
    .filter((r) => Math.abs(r.angle - run.angle) < 1 && Math.abs(r.size - run.size) < 0.6)
    .map(frame);
  if (!parts.length) return [[run]];

  // one entry per line, top to bottom
  const lines: { y: number; parts: typeof parts }[] = [];
  for (const p of [...parts].sort((a, b) => b.y - a.y)) {
    const line = lines.find((l) => Math.abs(l.y - p.y) < p.r.size * 0.5);
    if (line) line.parts.push(p);
    else lines.push({ y: p.y, parts: [p] });
  }
  const at = lines.findIndex((l) => l.parts.some((p) => p.r === run));
  if (at < 0) return [[run]];

  const column = { left: Math.min(...lines[at].parts.map((p) => p.x0)), right: Math.max(...lines[at].parts.map((p) => p.x1)) };
  const joins = (line: { y: number; parts: typeof parts }, previous: number) => {
    const size = line.parts[0].r.size;
    if (Math.abs(previous - line.y) > size * 1.8) return false;
    return line.parts.some((p) => p.x0 < column.right && p.x1 > column.left);
  };
  let first = at;
  let last = at;
  while (first > 0 && joins(lines[first - 1], lines[first].y)) first--;
  while (last < lines.length - 1 && joins(lines[last + 1], lines[last].y)) last++;

  return lines.slice(first, last + 1).map((l) => l.parts.sort((a, b) => a.x0 - b.x0).map((p) => p.r));
}

/** The words of one line, in reading order. */
export function lineText(line: readonly TextRun[]): string {
  let out = '';
  for (const r of line) {
    const next = r.str;
    if (out && next && !/\s$/.test(out) && !/^\s/.test(next)) out += ' ';
    out += next;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Breaks a paragraph's words into lines no wider than `width`, measuring them
 * the way they will be drawn. Returns the text of each line; a word longer
 * than the line is left on a line of its own rather than cut.
 */
export function breakLines(text: string, style: TextStyle & { text: string }, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const fits = (candidate: string) => measureText({ ...style, text: candidate }).width <= width;
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (!line || fits(candidate)) {
      line = candidate;
      continue;
    }
    lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

const familyLookups = new WeakMap<TextRun, Promise<DocumentFont>>();

/**
 * The run's own embedded font, when it's safe to type with (see
 * documentFont), or why there is none. Cached per run, so hovering a line
 * warms it up and the click that follows usually finds it ready.
 */
export function originalFamily(doc: EditorDoc, view: PageView, run: TextRun): Promise<DocumentFont> {
  let pending = familyLookups.get(run);
  if (!pending) {
    const source = doc.sources.get(view.ref.src);
    pending = !source || !run.fontName
      ? Promise.resolve({ family: null, reason: 'missing' as const })
      : documentFont(
          source.id,
          run.fontName,
          async () => (await core.fontFile(source.bytes, view.ref.index, run.fontName)).data,
          { text: run.str, width: run.width, size: run.size },
          { bold: run.bold, italic: run.italic },
          // the file itself, for the character map a subset left out
          () => source.bytes,
        ).catch(() => ({ family: null, reason: 'unreadable' as const }));
    familyLookups.set(run, pending);
  }
  return pending;
}

/** Resolves to `fallback` if `promise` takes longer than `ms`. */
export function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

// --- searching ------------------------------------------------------------------

let measurer: CanvasRenderingContext2D | null = null;

/**
 * Where characters [from, to) of a run sit along its baseline, in points.
 * PDFs don't tell us each letter's width here, so this shares the run's
 * known length out in proportion to how wide a similar font draws them.
 */
export function runSpan(run: TextRun, from: number, to: number): [number, number] {
  measurer ??= document.createElement('canvas').getContext('2d')!;
  const family = run.font === 'mono' ? 'monospace' : run.font === 'serif' ? 'serif' : 'sans-serif';
  measurer.font = `${run.bold ? '700 ' : ''}${run.italic ? 'italic ' : ''}20px ${family}`;
  const full = measurer.measureText(run.str).width || 1;
  const k = run.width / full;
  return [measurer.measureText(run.str.slice(0, from)).width * k, measurer.measureText(run.str.slice(0, to)).width * k];
}

/** The box covering part of a run, axis-aligned in user space. */
export function spanBox(run: TextRun, x0: number, x1: number): Box {
  const corner = (lx: number, ly: number): [number, number] => {
    const [dx, dy] = rotateVec(lx, ly, run.angle);
    return [run.x + dx, run.y + dy];
  };
  const top = run.size * ASCENT, bottom = -run.size * DESCENT;
  return unionBox([corner(x0, bottom), corner(x1, bottom), corner(x0, top), corner(x1, top)]);
}

/** Corners of part of a run in user space: top-left, top-right, bottom-left. */
export type Quad = [[number, number], [number, number], [number, number]];

export function spanQuad(run: TextRun, x0: number, x1: number): Quad {
  const corner = (lx: number, ly: number): [number, number] => {
    const [dx, dy] = rotateVec(lx, ly, run.angle);
    return [run.x + dx, run.y + dy];
  };
  const top = run.size * ASCENT, bottom = -run.size * DESCENT;
  return [corner(x0, top), corner(x1, top), corner(x0, bottom)];
}

/**
 * One line of a page's text as pageText joined it: the line's own words, and
 * where it and each of its runs start in the page's `text`.
 */
export interface TextLine {
  /** Where the line's first character sits in PageText.text. */
  start: number;
  text: string;
  runs: TextRun[];
  /** Where each run starts inside `text`. */
  starts: number[];
}

/**
 * A page's text as one string, plus where each run starts in it, so a match
 * can be traced back to the runs it covers. `norm` is the same text folded to
 * the form a search compares (text-search.ts), and `normMap` says where each
 * folded character came from in `text`. `lines` is the same text line by line,
 * so a match can be traced to the line it sits in even when that line was drawn
 * as several runs.
 */
export interface PageText {
  text: string;
  runs: TextRun[];
  starts: number[];
  norm: string;
  normMap: number[];
  lines: TextLine[];
}

/**
 * Chinese, Japanese and Korean letters. These scripts don't put spaces
 * between words, and vertical text often comes out one letter per run.
 */
const CJK = /^(?:[\u3000-\u303f\u3040-\u30ff\u3100-\u312f\u3130-\u318f\u31a0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]|[\ud840-\ud87f][\udc00-\udfff])$/;

/** Letters that read right to left: Arabic, Hebrew, Syriac, Thaana, NKo. */
const RTL = /[\u0590-\u05ff\u0600-\u06ff\u0700-\u074f\u0750-\u077f\u0780-\u07bf\ufb1d-\ufdff\ufe70-\ufeff]/;
const LETTER = /[\p{L}]/u;

/** One line of a page: runs sharing a baseline, in the order the file drew them. */
export interface Line {
  y: number;
  size: number;
  runs: TextRun[];
}

/**
 * Runs grouped into lines, top to bottom, each line in the order the file drew
 * it. A page whose text is turned is left in one line, in its own order: the
 * grouping below is for upright text.
 */
function linesOf(runs: readonly TextRun[]): Line[] {
  if (runs.some((r) => Math.abs(r.angle) > 0.5)) return [{ y: 0, size: 0, runs: [...runs] }];
  const lines: Line[] = [];
  for (const run of runs) {
    const line = lines.find((l) => Math.abs(l.y - run.y) <= run.size * 0.5);
    if (line) {
      line.runs.push(run);
      line.size = Math.max(line.size, run.size);
    } else lines.push({ y: run.y, size: run.size, runs: [run] });
  }
  return lines.sort((a, b) => b.y - a.y);
}

/** Whether a line reads right to left: most of its letters are Arabic or Hebrew. */
function readsRtl(line: Line): boolean {
  let rtl = 0, ltr = 0;
  for (const run of line.runs) {
    for (const ch of run.str) {
      if (!LETTER.test(ch)) continue;
      if (RTL.test(ch)) rtl++;
      else ltr++;
    }
  }
  return rtl > ltr;
}

/**
 * Whether a space belongs between two runs of a line. A gap wider than a fifth
 * of the letter size is a word space; runs that touch were one word in the
 * file, cut apart by the way it draws its glyphs, and joining them with a
 * space would hide the word from a search.
 */
function gapIsSpace(prev: TextRun, run: TextRun, rtl: boolean): boolean {
  if (/\s$/.test(prev.str) || /^\s/.test(run.str)) return false;
  const [along] = rotateVec(run.x - prev.x, run.y - prev.y, -prev.angle);
  const gap = rtl ? -along - run.width : along - prev.width;
  return gap > run.size * 0.2;
}

/**
 * A page's lines, top to bottom, as pageText reads them.
 */
export async function pageLines(page: PDFPageProxy): Promise<Line[]> {
  const runs = await pageRuns(page);
  // a page set in columns - vertical Chinese is one character per run, down a
  // column - is left in the order the file drew it: grouping by baseline would
  // put the tops of neighbouring columns on one line, and 上古 would read as
  // 上昔古在. Grouping is for text that runs along the line.
  const perRun = runs.filter((r) => [...r.str.trim()].length <= 1).length;
  const columned = runs.length > 1 && perRun > runs.length / 2
    && runs.some((r) => CJK.test([...r.str][0] ?? ''));
  return columned ? [{ y: 0, size: 0, runs: [...runs] }] : linesOf(runs);
}

/** One line's text as it reads, with its runs in reading order and where each starts. */
export interface LineText {
  text: string;
  runs: TextRun[];
  starts: number[];
}

/**
 * One line's text in the order a person reads it: a line stored right to left
 * is turned round, and runs that touch are joined without a space (a gap wider
 * than a fifth of the letter size is a word space).
 */
export function readLine(line: Line): LineText {
  const rtl = readsRtl(line);
  const items = rtl ? [...line.runs].sort((a, b) => b.x - a.x) : line.runs;
  let text = '';
  const starts: number[] = [];
  items.forEach((run, i) => {
    starts.push(text.length);
    text += run.str;
    const next = items[i + 1];
    if (!next) return;
    if (/\s$/.test(run.str)) return;
    // no space between two CJK runs, or 上古 split into 上 and 古 could only be found as "上 古"
    const last = [...run.str].pop() ?? '', first = [...next.str][0] ?? '';
    if (CJK.test(last) && CJK.test(first)) return;
    if (gapIsSpace(run, next, rtl)) text += ' ';
  });
  return { text, runs: items, starts };
}

/**
 * A page's text, in the order a person reads it. Each line is read in its own
 * direction, so a line the file stores right to left one glyph at a time comes
 * out as the words on the page rather than backwards, and runs that touch are
 * joined without a space.
 */
export async function pageText(page: PDFPageProxy): Promise<PageText> {
  const lines = await pageLines(page);
  let text = '';
  const starts: number[] = [];
  const ordered: TextRun[] = [];
  const perLine: TextLine[] = [];
  for (const line of lines) {
    const read = readLine(line);
    const at = text.length;
    read.runs.forEach((run, i) => {
      starts.push(at + read.starts[i]);
      ordered.push(run);
    });
    perLine.push({ start: at, text: read.text, runs: read.runs, starts: read.starts });
    text += read.text + ' ';
  }
  const folded = foldWithMap(text);
  return { text, runs: ordered, starts, norm: folded.text, normMap: folded.map, lines: perLine };
}

/** Shapes covering characters [from, to) of a page's (or a line's) joined text, turned with it. */
export function matchQuads(pt: Pick<PageText, 'runs' | 'starts'>, from: number, to: number): Quad[] {
  const quads: Quad[] = [];
  for (let i = 0; i < pt.runs.length; i++) {
    const start = pt.starts[i], end = start + pt.runs[i].str.length;
    if (end <= from || start >= to) continue;
    const a = Math.max(from, start) - start, b = Math.min(to, end) - start;
    if (b <= a) continue;
    const [x0, x1] = runSpan(pt.runs[i], a, b);
    quads.push(spanQuad(pt.runs[i], x0, x1));
  }
  return quads;
}

/**
 * Places a quad over a page as an absolutely positioned element, given a
 * function from user space to the element's local CSS pixels.
 */
export function placeQuad(el: HTMLElement, quad: Quad, toLocal: (x: number, y: number) => [number, number], pad = 0) {
  const [tl, tr, bl] = quad.map(([x, y]) => toLocal(x, y));
  const width = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]);
  const height = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  const angle = Math.atan2(tr[1] - tl[1], tr[0] - tl[0]);
  Object.assign(el.style, {
    left: `${tl[0] - pad}px`,
    top: `${tl[1] - pad}px`,
    width: `${width + pad * 2}px`,
    height: `${height + pad * 2}px`,
    transformOrigin: `${pad}px ${pad}px`,
    transform: angle ? `rotate(${angle}rad)` : '',
  });
}

