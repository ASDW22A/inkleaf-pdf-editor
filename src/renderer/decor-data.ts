// SPDX-License-Identifier: GPL-3.0-or-later
// A decor block read from a file, in the shape this version uses: the
// watermark, the background, page numbers, header and footer. This is the one
// decoder for every version of that block, and nothing else parses an older
// shape.
//
// It lives apart from the watermark window (watermark.ts) so that reading a
// file's marks back (own-marks.ts) does not have to pull the window in.

import { t } from '../shared/i18n';
import type { PageRangeChoice } from '../shared/page-range';
import type { Band, Decor, FontFamily, HeaderFooter, PageNumbers, PageRange, Watermark } from './types';

export type WatermarkLayer = 'watermark' | 'background';

/** A mark that has never been set up: 72 pt, red, see-through, across the page's middle. */
export function defaultWatermark(layer: WatermarkLayer): Watermark {
  return {
    text: { text: '', size: 72, color: '#c4314b', font: 'sans', bold: false, italic: false },
    picture: null,
    rotation: 0,
    opacity: layer === 'background' ? 0.3 : 0.5,
    // a background goes behind the page, a watermark on top of it, as in Foxit
    behind: layer === 'background',
    tiling: false,
    scaleMode: 'page',
    scale: 50,
    anchor: 'center',
    offsetX: 0,
    offsetY: 0,
    range: ALL_PAGES,
  };
}

export const ANCHORS: Watermark['anchor'][] = [
  'top-left', 'top', 'top-right',
  'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
];

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * A watermark read from anywhere (an older version's saved file, or a template
 * on disk) as the settings this version uses. The old shape was a bare string
 * with a size, a colour, an opacity and a diagonal flag; that becomes a text
 * watermark at 45° when it was diagonal, and at nothing else it would lose.
 */
/**
 * A decor block, in the shape the current build writes, whatever version it
 * came out of. This is the one decoder: every reader of a decor block from a
 * file goes through it, and nothing else parses an older shape.
 *
 * Documented defaults for what an older writer could leave out:
 *   - no block at all          -> null (nothing to draw)
 *   - text as a bare string    -> that string, 72pt, the default colour, rotated
 *                                 only if `diagonal` was set (the shape before
 *                                 this window existed)
 *   - text object without words-> an empty string, so the mark falls back to its
 *                                 picture or draws nothing
 *   - no font                  -> 'sans'; no family -> none; bold/italic false
 *   - no range, or a range with from/to and no text -> that range, in the
 *                                 control's shape; no pages list is kept
 *   - no scaleMode             -> 'page'; no scale -> the layer's default
 *   - no anchor                -> 'center'; no offsets -> 0
 */
export function decodeWatermark(raw: unknown, layer: WatermarkLayer): Watermark | null {
  return normalizeWatermark(raw, layer);
}

export function normalizeWatermark(raw: unknown, layer: WatermarkLayer): Watermark | null {
  if (!isRecord(raw)) return null;
  const base = defaultWatermark(layer);
  // the shape before this window existed: { text: string, size, color, opacity, diagonal }
  if (typeof raw.text === 'string') {
    return {
      ...base,
      text: { ...base.text!, text: raw.text, size: Number(raw.size) || 72, color: typeof raw.color === 'string' ? raw.color : base.text!.color },
      opacity: typeof raw.opacity === 'number' ? raw.opacity : base.opacity,
      rotation: raw.diagonal ? 45 : 0,
      scaleMode: 'natural',
      scale: 100,
    };
  }
  const text = isRecord(raw.text) ? raw.text : null;
  const picture = isRecord(raw.picture) && typeof raw.picture.asset === 'string' ? raw.picture : null;
  if (!text && !picture) return null;
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return {
    text: text
      ? {
        text: typeof text.text === 'string' ? text.text : '',
        size: num(text.size, 72),
        color: typeof text.color === 'string' ? text.color : base.text!.color,
        font: (text.font === 'serif' || text.font === 'mono' ? text.font : 'sans') as FontFamily,
        family: typeof text.family === 'string' ? text.family : undefined,
        bold: text.bold === true,
        italic: text.italic === true,
      }
      : null,
    picture: picture
      ? {
        asset: String(picture.asset),
        name: typeof picture.name === 'string' ? picture.name : t('Picture'),
        page: typeof picture.page === 'number' ? picture.page : undefined,
        pages: typeof picture.pages === 'number' ? picture.pages : undefined,
        width: num(picture.width, 0),
        height: num(picture.height, 0),
      }
      : null,
    rotation: num(raw.rotation, 0),
    opacity: Math.max(0, Math.min(1, num(raw.opacity, base.opacity))),
    behind: typeof raw.behind === 'boolean' ? raw.behind : base.behind,
    tiling: raw.tiling === true,
    scaleMode: raw.scaleMode === 'natural' ? 'natural' : 'page',
    scale: num(raw.scale, base.scale),
    anchor: ANCHORS.includes(raw.anchor as Watermark['anchor']) ? (raw.anchor as Watermark['anchor']) : 'center',
    offsetX: num(raw.offsetX, 0),
    offsetY: num(raw.offsetY, 0),
    range: normalizeRange(raw.range),
  };
}

/** Every page, as the shared control writes it. */
export const ALL_PAGES: PageRangeChoice = { mode: 'all', text: '', subset: 'all', reverse: false };

export function normalizeRange(raw: unknown): PageRange {
  if (!isRecord(raw)) return ALL_PAGES;
  const subset = raw.subset === 'odd' || raw.subset === 'even' ? raw.subset : 'all';
  // a saved watermark from before the shared control says from/to; it is the
  // same range, written the way the control writes it
  if (raw.mode === 'range' && typeof raw.text !== 'string') {
    const from = Number(raw.from) || 1;
    const to = Number(raw.to) || from;
    return { mode: 'range', text: `${from}-${to}`, subset, reverse: false };
  }
  if (raw.mode === 'range') return { mode: 'range', text: String(raw.text), subset, reverse: raw.reverse === true };
  if (raw.mode === 'current') return { mode: 'current', text: '', subset, reverse: false };
  if (raw.mode === 'selected') return { mode: 'selected', text: '', subset, reverse: false };
  return ALL_PAGES;
}


/**
 * A whole decoration set read from a file, in the shape this version uses.
 * A file saved before the watermark window existed has a bare-string
 * watermark; that becomes a text watermark, and nothing else about the file
 * changes.
 */
export function normalizeDecor(raw: unknown): Decor | null {
  if (!isRecord(raw)) return null;
  const watermark = normalizeWatermark(raw.watermark, 'watermark');
  const background = normalizeWatermark(raw.background, 'background');
  const numbers = isRecord(raw.numbers) ? (raw.numbers as unknown as PageNumbers) : null;
  const header = isRecord(raw.header) ? (raw.header as unknown as Band) : null;
  const footer = isRecord(raw.footer) ? (raw.footer as unknown as Band) : null;
  const hf = normalizeHf(raw.hf);
  return { watermark, background, numbers, header, footer, hf };
}

/**
 * The Header and Footer window's six slots, in today's shape, from a file
 * written by any build. Documented defaults for what an older writer could
 * leave out:
 *   - no block                 -> null
 *   - a slot list shorter than three, or not strings -> padded with ''
 *   - no font                  -> sans, 9pt, the dark grey the old bands used
 *   - no margin                -> 12.7pt (half an inch) on every edge
 *   - no numbers               -> 1, western digits
 *   - no bates                 -> null; no date -> the locale's own
 *   - no range, or an unknown mode -> every page
 */
function normalizeHf(raw: unknown): HeaderFooter | null {
  if (!isRecord(raw)) return null;
  const slots = (v: unknown): [string, string, string] => {
    const list = Array.isArray(v) ? v : [];
    return [0, 1, 2].map((i) => (typeof list[i] === 'string' ? list[i] : '')) as [string, string, string];
  };
  const font = isRecord(raw.font) ? raw.font : {};
  const margin = isRecord(raw.margin) ? raw.margin : {};
  const numbers = isRecord(raw.numbers) ? raw.numbers : {};
  const range = isRecord(raw.range) ? raw.range : {};
  const mode = range.mode === 'current' || range.mode === 'range' || range.mode === 'odd' || range.mode === 'even' ? range.mode : 'all';
  const n = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return {
    header: slots(raw.header),
    footer: slots(raw.footer),
    font: {
      font: (font.font === 'serif' || font.font === 'mono' ? font.font : 'sans') as FontFamily,
      family: typeof font.family === 'string' ? font.family : undefined,
      size: n(font.size, 9),
      color: typeof font.color === 'string' ? font.color : '#444444',
      bold: font.bold === true,
      italic: font.italic === true,
    },
    margin: { top: n(margin.top, 12.7), bottom: n(margin.bottom, 12.7), left: n(margin.left, 12.7), right: n(margin.right, 12.7) },
    numbers: {
      start: n(numbers.start, 1),
      format: (typeof numbers.format === 'string' ? numbers.format : 'western') as HeaderFooter['numbers']['format'],
    },
    bates: isRecord(raw.bates) ? (raw.bates as unknown as HeaderFooter['bates']) : null,
    date: isRecord(raw.date) ? (raw.date as unknown as HeaderFooter['date']) : undefined,
    range: { mode, from: n(range.from, 1), to: n(range.to, 1), reverse: range.reverse === true } as HeaderFooter['range'],
  };
}
