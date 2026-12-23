// SPDX-License-Identifier: GPL-3.0-or-later
// Add Watermark, and Add Background, which is the same window in Foxit and is
// the same window here.
//
// A watermark is a word, a picture or one page of another PDF, stamped across
// the pages: turned to any angle, see-through, tiled across the page, held to
// one of nine places on it, on top of the page or behind it, and on all the
// pages or a range of them. The window draws the pages as it goes, so what it
// shows is where the mark lands, on whichever page is on screen in it.
//
// The marks themselves are made here (watermarkMarks) from the settings and
// the page, and drawn by the same code as any other text or picture, so the
// preview, the pages on screen and the saved PDF agree.

import { msg, t } from '../shared/i18n';
import type { EditorDoc } from './document';
import { measureText } from './fonts';
import { displayToUser, rotateVec } from './geometry';
import { pageRange } from './page-range';
import { resolvePageRange, type PageRangeChoice } from '../shared/page-range';
import { readNumber, ltr } from './numerals';
import { pageViewport } from './pdf';
import { drawAnnots, type Transform } from './render';
import { h, icon, imageFileToDataUrl, modal, promptDialog } from './ui';
import { chooseSignature } from './signature';
import type { Annot, Band, Decor, FontFamily, HeaderFooter, ImageAnnot, PageNumbers, PageRange, PageRef, TextAnnot, Watermark } from './types';
import { logCaught } from './debug-log';

/** Which of the two the window is adding, or changing. */
export type WatermarkLayer = 'watermark' | 'background';

/** The marks one page gets: those behind its own content, and those on top. */
export interface DecorMarks {
  behind: Annot[];
  front: Annot[];
}

// --- the settings -------------------------------------------------------------------------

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

const ANCHORS: Watermark['anchor'][] = [
  'top-left', 'top', 'top-right',
  'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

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
const ALL_PAGES: PageRangeChoice = { mode: 'all', text: '', subset: 'all', reverse: false };

function normalizeRange(raw: unknown): PageRange {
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
 * The pages a range means, zero-based. A watermark that has already been
 * applied carries the pages it was applied to, and those are the answer: "this
 * page" was settled in the window, when there was a page on screen, and saving
 * later has no page on screen to ask.
 */
function pagesOf(range: PageRange | undefined, total: number, current: number | null): number[] {
  // read through the same conversion the window uses: a mark saved by an
  // earlier build has a range with from/to and no pages, and one older still
  // has no range at all - both are every page, and both must export
  const choice = normalizeRange(range);
  const kept = (choice as { pages?: number[] }).pages;
  if (Array.isArray(kept)) return kept;
  return resolvePageRange(choice, total, current).pages;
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

// --- the marks ---------------------------------------------------------------------------

/** How far apart tiled copies sit, beyond the mark's own size, in points. */
const TILE_GAP = 0.45;
/** Never more copies than this, whatever the page and the settings ask for. */
const MAX_TILES = 400;

/**
 * The marks one page gets from a watermark, in that page's user space. Empty
 * when the watermark is on other pages, or has nothing to draw.
 */
export function watermarkMarks(doc: EditorDoc, ref: PageRef, raw: Watermark | null): DecorMarks {
  const out: DecorMarks = { behind: [], front: [] };
  // every mark is decoded on the way in: a mark that came out of a file saved
  // by an earlier build is in that build's shape, and nothing below here may
  // assume today's
  const w = raw ? decodeWatermark(raw, raw.behind ? 'background' : 'watermark') : null;
  if (!w) return out;
  const index = doc.pageIndex(ref.id);
  if (index < 0) return out;
  if (!pagesOf(w.range, doc.pages.length, null).includes(index)) return out;

  const box = doc.viewBox(ref);
  const pageRotation = doc.displayRotation(ref);
  const { width: pw, height: ph } = doc.displaySize(ref);
  const turn = w.rotation;
  const ids = w.behind ? out.behind : out.front;

  const text = w.text && w.text.text.trim() ? w.text : null;
  const picture = text ? null : w.picture;
  const asset = picture ? doc.assets.get(picture.asset) : null;
  if (!text && !picture) return out;

  // The mark's own size before the scale is applied: for words, their width at
  // the given size; for a picture, its size in points.
  let naturalWidth = 0;
  let naturalHeight = 0;
  if (text) {
    const measured = measureText({ ...text, underline: false, background: null, align: 'center' });
    naturalWidth = Math.max(measured.width, text.size * 0.3);
    naturalHeight = measured.height;
  } else if (picture) {
    naturalWidth = picture.width || (asset ? asset.width * 0.75 : 0);
    naturalHeight = picture.height || (asset ? asset.height * 0.75 : 0);
  }
  if (!naturalWidth || !naturalHeight) return out;

  // The scale: a share of the page's width, or a share of the mark's own size.
  const target = w.scaleMode === 'page' ? (pw * w.scale) / 100 : (naturalWidth * w.scale) / 100;
  const k = Math.max(0.02, Math.min(50, target / naturalWidth));

  // The area the turned mark covers, which is what the page's edges measure to.
  const rad = (turn * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const bw = naturalWidth * k * c + naturalHeight * k * s;
  const bh = naturalWidth * k * s + naturalHeight * k * c;

  /** One copy, centred on a point in the page as it is shown. */
  const copy = (id: string, cx: number, cy: number) => {
    if (text) {
      const style = {
        ...text,
        size: text.size * k,
        underline: false,
        background: null,
        align: 'center' as const,
        opacity: w.opacity,
      };
      const { width, height } = measureText(style);
      // the top-left corner of the block, turned about its centre
      const [rx, ry] = rotateVec(-width / 2, height / 2, turn);
      const [x, y] = displayToUser(box, pageRotation, cx + rx, cy - ry);
      const mark: TextAnnot = { id, type: 'text', x, y, angle: pageRotation + turn, ...style };
      ids.push(mark);
      return;
    }
    if (!picture) return;
    const [ux, uy] = displayToUser(box, pageRotation, cx, cy);
    const mark: ImageAnnot = {
      id,
      type: 'image',
      x: ux - bw / 2,
      y: uy - bh / 2,
      w: bw,
      h: bh,
      angle: pageRotation + turn,
      // the box is what the turned picture covers; this says what shape it is
      ratio: naturalWidth / naturalHeight,
      asset: picture.asset,
      opacity: w.opacity,
    };
    ids.push(mark);
  };

  const tag = w.behind ? 'bg' : 'wm';
  if (w.tiling) {
    // Copies along the mark's own lines: rows run with the turn, the way a
    // tiled watermark reads, and the grid reaches the page's corners.
    const gap = Math.min(bw, bh) * TILE_GAP + 8;
    const su = bw + gap;
    const sv = bh + gap;
    const ux = Math.cos(rad), uy = -Math.sin(rad);
    const vx = Math.sin(rad), vy = Math.cos(rad);
    const diag = Math.hypot(pw, ph);
    const n = Math.min(24, Math.ceil(diag / su) + 1);
    const m = Math.min(24, Math.ceil(diag / sv) + 1);
    let count = 0;
    for (let j = -m; j <= m && count < MAX_TILES; j++) {
      for (let i = -n; i <= n && count < MAX_TILES; i++) {
        const cx = pw / 2 + i * su * ux + j * sv * vx;
        const cy = ph / 2 + i * su * uy + j * sv * vy;
        // a copy whose area misses the page entirely isn't worth drawing
        if (cx + bw / 2 < 0 || cx - bw / 2 > pw || cy + bh / 2 < 0 || cy - bh / 2 > ph) continue;
        copy(`decor-${tag}-${j + m}-${i + n}`, cx, cy);
        count++;
      }
    }
    return out;
  }

  // One copy, held to its place on the page: the distances are from the page's
  // edge to the edge of the mark, which is what the window's fields say.
  const horizontal = w.anchor.includes('left') ? 'left' : w.anchor.includes('right') ? 'right' : 'center';
  const vertical = w.anchor.startsWith('top') ? 'top' : w.anchor.startsWith('bottom') ? 'bottom' : 'center';
  const cx = horizontal === 'left' ? w.offsetX + bw / 2 : horizontal === 'right' ? pw - w.offsetX - bw / 2 : pw / 2;
  const cy = vertical === 'top' ? w.offsetY + bh / 2 : vertical === 'bottom' ? ph - w.offsetY - bh / 2 : ph / 2;
  copy(`decor-${tag}`, cx, cy);
  return out;
}

// --- the window ---------------------------------------------------------------------------

const COLOURS = ['#c4314b', '#888888', '#1d3f91', '#1f8a5b', '#1a1a1a'];

const TEMPLATES_KEY = 'inkleaf.watermark.templates';

interface SavedTemplate {
  name: string;
  settings: Watermark;
}

function readTemplates(): SavedTemplate[] {
  try {
    const raw = JSON.parse(localStorage.getItem(TEMPLATES_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x) => isRecord(x) && typeof x.name === 'string') : [];
  } catch (err) {
    logCaught('watermark.ts readTemplates', err);
    return [];
  }
}

function writeTemplates(list: SavedTemplate[]) {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list));
  } catch (err) {
    logCaught('watermark.ts writeTemplates', err);
    // a full or locked store just means no templates; the watermark still works
  }
}

/**
 * The window. `layer` picks which of the two it edits: the watermark, which
 * sits on top of the page by default, or the background, which sits behind it.
 */
export async function watermarkDialog(doc: EditorDoc, layer: WatermarkLayer, currentPageIndex = 0): Promise<void> {
  const existing = layer === 'watermark' ? doc.decor.watermark : doc.decor.background;
  const draft: Watermark = existing
    ? { ...existing, text: existing.text ? { ...existing.text } : null, picture: existing.picture ? { ...existing.picture } : null }
    : defaultWatermark(layer);
  if (!draft.text && !draft.picture) draft.text = defaultWatermark(layer).text;
  const total = doc.pages.length;

  const label = (text: string, input: HTMLElement) =>
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, text), input);

  // --- the source: words, a picture, or a signature --------------------------
  const textRadio = h('input', { type: 'radio', name: 'wm-source', checked: !!draft.text });
  const fileRadio = h('input', { type: 'radio', name: 'wm-source', checked: !draft.text });
  const signatureRadio = h('input', { type: 'radio', name: 'wm-source', checked: false });
  const textInput = h('input', { class: 'field-input', value: draft.text?.text ?? '', placeholder: t('Draft'), maxlength: '120' });
  const font = h('select', { class: 'field-input' },
    new Option(t('Sans'), 'sans'), new Option(t('Serif'), 'serif'), new Option(t('Monospaced'), 'mono'));
  font.value = draft.text?.font ?? 'sans';
  const size = ltr(h('input', { class: 'field-input', type: 'number', min: '4', max: '400', step: '1', value: String(Math.round(draft.text?.size ?? 72)) })) as HTMLInputElement;
  const bold = h('input', { type: 'checkbox', checked: draft.text?.bold ?? false });
  const italic = h('input', { type: 'checkbox', checked: draft.text?.italic ?? false });

  let colour = draft.text?.color ?? '#c4314b';
  const swatches = h('div', { class: 'swatch-grid' }, ...COLOURS.map((value) => {
    const swatch = h('button', { class: 'swatch', style: `--swatch:${value}`, 'aria-pressed': String(value === colour), type: 'button' });
    swatch.addEventListener('click', () => {
      colour = value;
      swatches.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', String(x === swatch)));
      sync();
    });
    return swatch;
  }));
  const customColour = h('input', { class: 'colour-input', type: 'color', value: colour, 'aria-label': msg('Colour') });
  customColour.addEventListener('input', () => {
    colour = customColour.value;
    swatches.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    sync();
  });

  const fileName = h('span', { class: 'file-name', dir: 'auto' }, draft.picture?.name ?? t('No picture chosen'));
  const pageField = ltr(h('input', { class: 'field-input', type: 'number', min: '1', max: '1', step: '1', value: String(draft.picture?.page ?? 1) })) as HTMLInputElement;
  const pageRow = h('label', { class: 'field wm-page-field' }, h('span', { class: 'field-label' }, t('Page')), pageField);
  const browse = h('button', { class: 'btn', type: 'button' }, t('Browse…'));
  const picker = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,application/pdf', class: 'file-picker' });

  const textSection = h('div', { class: 'wm-text' },
    h('div', { class: 'wm-row wm-row-3' },
      label(t('Font'), font),
      label(t('Size (pt)'), size),
      h('div', { class: 'wm-style' },
        h('label', { class: 'check' }, bold, ` ${t('Bold')}`),
        h('label', { class: 'check' }, italic, ` ${t('Italic')}`))),
    label(t('Colour'), h('div', { class: 'wm-colour' }, swatches, customColour)));
  const fileSection = h('div', { class: 'wm-file' },
    h('div', { class: 'wm-row' }, browse, fileName),
    pageRow,
    picker);

  // A signature is a picture he already made, so it becomes the mark's picture
  // and everything below (rotation, opacity, tiling, the place, the range, the
  // preview and the saved file) is the picture path, unchanged.
  let signaturePicked = false;
  const signatureName = h('span', { class: 'file-name', dir: 'auto' }, t('No signature chosen'));
  const chooseSignatureButton = h('button', { class: 'btn', type: 'button' }, t('Choose…'));
  const signatureSection = h('div', { class: 'wm-signature' },
    h('div', { class: 'wm-row' }, chooseSignatureButton, signatureName),
    h('p', { class: 'field-hint' }, t('A saved signature, or draw one now.')));

  // --- how it looks ----------------------------------------------------------
  const rotation = ltr(h('input', { class: 'field-input', type: 'number', min: '-360', max: '360', step: '1', value: String(draft.rotation) })) as HTMLInputElement;
  const opacity = h('input', { class: 'field-input wm-opacity', type: 'range', min: '1', max: '100', step: '1', value: String(Math.round(draft.opacity * 100)) }) as HTMLInputElement;
  const opacityValue = h('span', { class: 'field-hint', dir: 'ltr' }, `${Math.round(draft.opacity * 100)}%`);
  const tiling = h('input', { type: 'checkbox', checked: draft.tiling });

  const pageScaleOn = h('input', { type: 'checkbox', checked: draft.scaleMode === 'page' });
  const pageScale = ltr(h('input', { class: 'field-input', type: 'number', min: '1', max: '1000', step: '1', value: String(draft.scale) })) as HTMLInputElement;
  const naturalScaleOn = h('input', { type: 'checkbox', checked: draft.scaleMode === 'natural' });
  const naturalScale = ltr(h('input', { class: 'field-input', type: 'number', min: '1', max: '1000', step: '1', value: String(draft.scaleMode === 'natural' ? draft.scale : 100) })) as HTMLInputElement;
  // A signature at half the page is a poster, not a watermark: the first one
  // taken sets natural size, unless he has already set a scale himself.
  let scaleTouched = false;

  const appearance = h('button', { class: 'btn', type: 'button' }, t('Appearance Options…'));
  const layerNote = h('span', { class: 'field-hint' }, draft.behind ? t('Behind the page') : t('On top of the page'));
  appearance.addEventListener('click', () => void chooseAppearance());

  // The nine places, laid out as they sit on the page. Left stays left in
  // Arabic: this is the page's geometry, not a sentence, so it never mirrors.
  const anchorInputs = new Map<Watermark['anchor'], HTMLInputElement>();
  const anchorGrid = h('div', { class: 'wm-anchors', dir: 'ltr', role: 'radiogroup', 'aria-label': msg('Position') });
  for (const place of ANCHORS) {
    const input = h('input', { type: 'radio', name: 'wm-anchor', checked: draft.anchor === place, 'aria-label': anchorName(place) });
    input.addEventListener('change', sync);
    anchorInputs.set(place, input);
    anchorGrid.append(h('label', { class: 'wm-anchor', title: anchorName(place) }, input, h('span')));
  }
  const offsetX = ltr(h('input', { class: 'field-input', type: 'number', min: '0', max: '2000', step: '1', value: String(draft.offsetX) })) as HTMLInputElement;
  const offsetY = ltr(h('input', { class: 'field-input', type: 'number', min: '0', max: '2000', step: '1', value: String(draft.offsetY) })) as HTMLInputElement;
  const offsetXLabel = h('span', { class: 'field-label' }, t('Horizontal distance'));
  const offsetYLabel = h('span', { class: 'field-label' }, t('Vertical distance'));

  // --- which pages -----------------------------------------------------------
  // The range control reports a change as it is built, before the preview and
  // the counters below exist; nothing is drawn until the window is up.
  let ready = false;
  // "this page" is the page in front of them, not the first page of a range
  const range = pageRange({ pageCount: total, current: null, value: draft.range, onChange: () => sync() });

  // --- templates -------------------------------------------------------------
  const templateSelect = h('select', { class: 'field-input' }, new Option(t('None'), ''));
  const refreshTemplates = () => {
    const chosen = templateSelect.value;
    templateSelect.replaceChildren(new Option(t('None'), ''), ...readTemplates().map((x) => new Option(x.name, x.name)));
    templateSelect.value = readTemplates().some((x) => x.name === chosen) ? chosen : '';
  };
  refreshTemplates();
  templateSelect.addEventListener('change', () => {
    const found = readTemplates().find((x) => x.name === templateSelect.value);
    if (!found) return;
    applyTemplate(found.settings);
  });
  const saveTemplate = h('button', { class: 'btn', type: 'button' }, t('Save as Template…'));
  saveTemplate.addEventListener('click', () => void saveTemplateAs());
  const deleteTemplate = h('button', { class: 'btn btn-quiet', type: 'button', title: t('Delete this template') }, icon('trash-2'));
  deleteTemplate.addEventListener('click', () => {
    const name = templateSelect.value;
    if (!name) return;
    writeTemplates(readTemplates().filter((x) => x.name !== name));
    refreshTemplates();
  });

  // --- the preview -----------------------------------------------------------
  const previewCanvas = h('canvas', { class: 'wm-preview-canvas' }) as HTMLCanvasElement;
  const previewNote = h('p', { class: 'wm-preview-note' });
  const counter = h('span', { class: 'wm-page-count', dir: 'ltr' });
  const slider = h('input', { class: 'wm-slider', type: 'range', min: '1', max: String(total), step: '1', value: '1' }) as HTMLInputElement;
  const prev = h('button', { class: 'icon-btn', type: 'button', 'aria-label': msg('Previous page'), title: msg('Previous page') }, icon('chevron-left'));
  const next = h('button', { class: 'icon-btn', type: 'button', 'aria-label': msg('Next page'), title: msg('Next page') }, icon('chevron-right'));
  const showPreview = h('input', { type: 'checkbox', checked: true });
  const previewPanel = h('aside', { class: 'wm-preview' },
    h('div', { class: 'wm-preview-frame' }, previewCanvas),
    h('div', { class: 'wm-preview-nav' }, prev, slider, next),
    h('div', { class: 'wm-preview-line' }, counter),
    previewNote);

  // Start on the page the person is looking at, so the first thing they see is
  // the mark where they will look for it.
  let shown = Math.max(0, Math.min(total - 1, currentPageIndex));
  // "this page" in the range control is the page on screen, and it moves with
  // the preview, so the control hears about it
  range.setState({ current: shown });
  slider.value = String(shown + 1);

  prev.addEventListener('click', () => go(shown - 1));
  next.addEventListener('click', () => go(shown + 1));
  slider.addEventListener('input', () => go(Number(slider.value) - 1));
  showPreview.addEventListener('change', () => draw());

  // --- wiring ----------------------------------------------------------------
  const body = h('div', { class: 'wm-dialog' },
    h('div', { class: 'wm-templates' },
      h('label', { class: 'field wm-template-field' },
        h('span', { class: 'field-label' }, t('Select Template')),
        h('div', { class: 'wm-template-row' }, templateSelect, saveTemplate, deleteTemplate))),
    h('div', { class: 'wm-body' },
      h('div', { class: 'wm-controls' },
        // which pages first: it is the thing most people change, and at a
        // laptop's height everything below it is a scroll away
        h('div', { class: 'wm-range' }, range.el),
        h('label', { class: 'check strong' }, textRadio, ` ${t('Text')}`),
        textInput,
        textSection,
        h('label', { class: 'check strong' }, fileRadio, ` ${t('File')}`),
        fileSection,
        h('label', { class: 'check strong wm-signature-choice' }, signatureRadio, ` ${t('Signature')}`),
        signatureSection,
        h('div', { class: 'wm-row' }, label(t('Rotation (°)'), rotation), label(t('Opacity'), h('div', { class: 'wm-opacity-row' }, opacity, opacityValue))),
        h('label', { class: 'check' }, tiling, ` ${t('Multiline watermark tiling')}`),
        h('div', { class: 'wm-row' },
          label(t('Scale relative to target page'), h('div', { class: 'wm-scale' }, pageScaleOn, pageScale, h('span', { class: 'field-hint', dir: 'ltr' }, '%'))),
          label(t('Absolute scale'), h('div', { class: 'wm-scale' }, naturalScaleOn, naturalScale, h('span', { class: 'field-hint', dir: 'ltr' }, '%')))),
        h('div', { class: 'wm-row wm-row-end' }, appearance, layerNote),
        h('div', { class: 'wm-position' },
          h('div', { class: 'wm-anchor-wrap' }, anchorGrid),
          h('div', { class: 'wm-offsets' }, h('label', { class: 'field' }, offsetXLabel, offsetX), h('label', { class: 'field' }, offsetYLabel, offsetY))),
        h('label', { class: 'check' }, showPreview, ` ${t('Show Preview')}`)),
      previewPanel));

  const go = (index: number) => {
    shown = Math.max(0, Math.min(total - 1, index));
    slider.value = String(shown + 1);
    // "this page" follows the preview: the page in front of them, not the one
    // the window opened on
    range.setState({ current: shown });
    sync();
  };

  /** The settings as they stand in the window, for the preview and for OK. */
  const settings = (): Watermark => {
    const scaleOnPage = pageScaleOn.checked;
    const words = textRadio.checked;
    // a signature that has not been chosen yet is no picture at all, so OK on
    // the empty Signature source cannot quietly apply the picture left behind
    const signatureMissing = signatureRadio.checked && !signaturePicked;
    return {
      ...draft,
      // which of the three it is: the words, the picture, or the signature
      text: words
        ? {
          text: textInput.value,
          size: readNumber(size, 72, 4, 400),
          color: colour,
          font: font.value as FontFamily,
          bold: bold.checked,
          italic: italic.checked,
        }
        : null,
      picture: words || signatureMissing ? null : draft.picture,
      rotation: readNumber(rotation, 0, -360, 360),
      opacity: readNumber(opacity, 50, 1, 100) / 100,
      tiling: tiling.checked,
      scaleMode: scaleOnPage ? 'page' : 'natural',
      scale: scaleOnPage ? readNumber(pageScale, 50, 1, 1000) : readNumber(naturalScale, 100, 1, 1000),
      anchor: [...anchorInputs].find(([, input]) => input.checked)?.[0] ?? 'center',
      offsetX: readNumber(offsetX, 0, 0, 2000),
      offsetY: readNumber(offsetY, 0, 0, 2000),
      range: range.value(),
    };
  };

  function sync() {
    if (!ready) return;
    const useText = textRadio.checked;
    const useSignature = signatureRadio.checked;
    textSection.hidden = !useText;
    textInput.hidden = !useText;
    fileSection.hidden = useText || useSignature;
    signatureSection.hidden = !useSignature;
    pageRow.hidden = useSignature;
    // one scale decides; the other is off while it does
    pageScale.disabled = !pageScaleOn.checked;
    naturalScale.disabled = pageScaleOn.checked;
    pageField.max = String(draft.picture?.pages ?? 1);
    pageField.disabled = !draft.picture?.pages;
    const place = [...anchorInputs].find(([, input]) => input.checked)?.[0] ?? 'center';
    const horizontal = place.includes('left') ? 'left' : place.includes('right') ? 'right' : null;
    const vertical = place.startsWith('top') ? 'top' : place.startsWith('bottom') ? 'bottom' : null;
    offsetXLabel.textContent = horizontal === 'right' ? t('Distance from the right edge') : t('Distance from the left edge');
    offsetYLabel.textContent = vertical === 'bottom' ? t('Distance from the bottom edge') : t('Distance from the top edge');
    offsetX.disabled = !horizontal || tiling.checked;
    offsetY.disabled = !vertical || tiling.checked;
    layerNote.textContent = draft.behind ? t('Behind the page') : t('On top of the page');
    opacityValue.textContent = `${Math.round(Number(opacity.value))}%`;
    counter.textContent = t('Page {page} of {total}', { page: shown + 1, total });
    void draw();
  }

  pageScaleOn.addEventListener('change', () => {
    if (pageScaleOn.checked) naturalScaleOn.checked = false;
    sync();
  });
  naturalScaleOn.addEventListener('change', () => {
    if (naturalScaleOn.checked) pageScaleOn.checked = false;
    sync();
  });
  for (const el of [textInput, size, rotation, opacity, pageScale, naturalScale, offsetX, offsetY, tiling]) {
    el.addEventListener('input', sync);
    el.addEventListener('change', sync);
  }
  for (const el of [font, bold, italic]) {
    el.addEventListener('input', sync);
    el.addEventListener('change', sync);
  }
  textRadio.addEventListener('change', () => {
    // the first radio of the pair takes the focus to the words
    if (textRadio.checked) textInput.focus();
    sync();
  });
  for (const el of [pageScaleOn, naturalScaleOn, pageScale, naturalScale]) {
    // his own scale is kept: taking a signature only sets the default
    el.addEventListener('change', () => { scaleTouched = true; });
  }
  fileRadio.addEventListener('change', () => {
    if (fileRadio.checked && !draft.picture) browse.focus();
    sync();
  });
  signatureRadio.addEventListener('change', () => {
    if (signatureRadio.checked) chooseSignatureButton.focus();
    sync();
  });
  chooseSignatureButton.addEventListener('click', () => void takeSignature());

  browse.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => void takeFile(picker.files?.[0] ?? null));
  pageField.addEventListener('change', () => void takePage());

  // --- taking a signature ----------------------------------------------------
  async function takeSignature() {
    const dataUrl = await chooseSignature('signature');
    if (!dataUrl) return;
    const asset = await doc.addAsset(dataUrl);
    // the same conversion a picture file gets: pixels at 96 to points at 72
    draft.picture = { asset: asset.id, name: t('Signature'), width: (asset.width * 72) / 96, height: (asset.height * 72) / 96 };
    signaturePicked = true;
    signatureRadio.checked = true;
    signatureName.textContent = t('Signature');
    if (!scaleTouched) {
      pageScaleOn.checked = false;
      naturalScaleOn.checked = true;
      naturalScale.value = '100';
    }
    sync();
  }

  // --- taking a picture ------------------------------------------------------
  let pickedFile: { bytes: Uint8Array; name: string } | null = null;

  async function takeFile(file: File | null) {
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isPdf = /\.pdf$/i.test(file.name) || (bytes[0] === 0x25 && bytes[1] === 0x50);
    pickedFile = { bytes, name: file.name };
    fileRadio.checked = true;
    if (isPdf) {
      const { loadPdf } = await import('./pdf');
      const pdf = await loadPdf(bytes);
      try {
        draft.picture = { ...(draft.picture ?? { asset: '', name: file.name, width: 0, height: 0 }), name: file.name, pages: pdf.numPages, page: 1 };
        pageField.max = String(pdf.numPages);
        pageField.value = '1';
      } finally {
        void pdf.loadingTask.destroy();
      }
      await takePage();
    } else {
      const dataUrl = await imageFileToDataUrl(file, 3000);
      const asset = await doc.addAsset(dataUrl);
      draft.picture = { asset: asset.id, name: file.name, width: (asset.width * 72) / 96, height: (asset.height * 72) / 96 };
      fileName.textContent = file.name;
      pageField.max = '1';
      pageField.value = '1';
      fileRadio.checked = true;
    }
    sync();
  }

  async function takePage() {
    if (!pickedFile || !draft.picture?.pages) return;
    const { loadPdf } = await import('./pdf');
    const pdf = await loadPdf(pickedFile.bytes);
    try {
      const wanted = Math.max(1, Math.min(pdf.numPages, Math.round(Number(pageField.value) || 1)));
      const page = await pdf.getPage(wanted);
      // 150 dpi keeps a large watermark sharp without a huge picture in the file
      const scale = 150 / 72;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const asset = await doc.addAsset(canvas.toDataURL('image/png'));
      canvas.width = canvas.height = 0;
      // the page's own size in points is what 100% absolute scale means
      const natural = page.getViewport({ scale: 1 });
      draft.picture = {
        asset: asset.id,
        name: pickedFile.name,
        page: wanted,
        pages: pdf.numPages,
        width: natural.width,
        height: natural.height,
      };
      pageField.value = String(wanted);
      fileName.textContent = t('{name}, page {page}', { name: pickedFile.name, page: wanted });
    } finally {
      void pdf.loadingTask.destroy();
    }
    sync();
  }

  // --- appearance ------------------------------------------------------------
  async function chooseAppearance() {
    const behind = h('input', { type: 'radio', name: 'wm-layer', checked: draft.behind });
    const front = h('input', { type: 'radio', name: 'wm-layer', checked: !draft.behind });
    const choice = await modal({
      title: t('Appearance Options'),
      body: h('div', {},
        h('p', { class: 'modal-text' }, t('Where the mark sits against the page itself.')),
        h('label', { class: 'check strong' }, behind, ` ${t('Behind the page')}`),
        h('p', { class: 'field-hint' }, t('The page’s own text and pictures cover it, the way a watermark on the paper under the ink looks.')),
        h('label', { class: 'check strong' }, front, ` ${t('On top of the page')}`),
        h('p', { class: 'field-hint' }, t('It lies over the page’s text, the way a stamp does.'))),
      buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('OK'), value: 'ok', primary: true }],
    });
    if (choice !== 'ok') return;
    draft.behind = behind.checked;
    sync();
  }

  // --- templates -------------------------------------------------------------
  function applyTemplate(saved: Watermark) {
    const copy = normalizeWatermark(saved, layer);
    if (!copy) return;
    Object.assign(draft, copy);
    textInput.value = copy.text?.text ?? '';
    font.value = copy.text?.font ?? 'sans';
    size.value = String(Math.round(copy.text?.size ?? 72));
    bold.checked = copy.text?.bold ?? false;
    italic.checked = copy.text?.italic ?? false;
    colour = copy.text?.color ?? colour;
    customColour.value = colour;
    swatches.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', String(x.getAttribute('style')?.includes(colour))));
    rotation.value = String(copy.rotation);
    opacity.value = String(Math.round(copy.opacity * 100));
    tiling.checked = copy.tiling;
    pageScaleOn.checked = copy.scaleMode === 'page';
    naturalScaleOn.checked = copy.scaleMode === 'natural';
    pageScale.value = String(copy.scale);
    naturalScale.value = String(copy.scale);
    textRadio.checked = !!copy.text;
    fileRadio.checked = !copy.text;
    for (const [place, input] of anchorInputs) input.checked = place === copy.anchor;
    offsetX.value = String(copy.offsetX);
    offsetY.value = String(copy.offsetY);
    fileName.textContent = copy.picture?.name ?? t('No picture chosen');
    sync();
  }

  async function saveTemplateAs() {
    const name = await promptDialog(t('Save as Template'), t('Name'), {
      value: textInput.value.trim() || t('My watermark'),
      validate: (value) => (value.trim() ? null : t('Give the template a name.')),
    });
    if (!name) return;
    const list = readTemplates().filter((x) => x.name !== name.trim());
    list.push({ name: name.trim(), settings: settings() });
    writeTemplates(list);
    refreshTemplates();
    templateSelect.value = name.trim();
  }

  // --- the preview -----------------------------------------------------------
  /** One page drawn once, without the mark, and kept while the window is open. */
  const pagePictures = new Map<number, { canvas: HTMLCanvasElement; width: number; height: number }>();
  let drawing = 0;

  async function pagePicture(index: number): Promise<{ canvas: HTMLCanvasElement; width: number; height: number } | null> {
    const cached = pagePictures.get(index);
    if (cached) return cached;
    const ref = doc.pages[index];
    if (!ref) return null;
    const page = await doc.sources.get(ref.src)!.pdf.getPage(ref.index + 1);
    const { width, height } = doc.displaySize(ref);
    const scale = Math.min(320 / width, 400 / height);
    const viewport = pageViewport(page, scale, doc.displayRotation(ref), ref.crop, ref.resize);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d')!;
    // no white behind it: the mark that goes behind the page has to show through
    await page.render({ canvas, canvasContext: ctx, viewport, background: 'rgba(0,0,0,0)' } as unknown as Parameters<typeof page.render>[0]).promise;
    const picture = { canvas, width, height };
    pagePictures.set(index, picture);
    return picture;
  }

  async function draw() {
    const mine = ++drawing;
    const ref = doc.pages[shown];
    if (!ref) return;
    const picture = await pagePicture(shown);
    if (!picture || mine !== drawing) return;
    const current = settings();
    const onThisPage = pagesOf(current.range, total, shown).includes(shown);
    const marks = showPreview.checked && onThisPage ? watermarkMarks(doc, ref, { ...current, range: ALL_PAGES }) : { behind: [], front: [] };

    const width = picture.canvas.width;
    const height = picture.canvas.height;
    if (previewCanvas.width !== width || previewCanvas.height !== height) {
      previewCanvas.width = width;
      previewCanvas.height = height;
    }
    const ctx = previewCanvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);

    const scale = width / picture.width;
    const page = await doc.sources.get(ref.src)!.pdf.getPage(ref.index + 1);
    const viewport = pageViewport(page, scale, doc.displayRotation(ref), ref.crop, ref.resize);
    const transform = viewport.transform as Transform;
    if (marks.behind.length) drawAnnots(ctx, transform, marks.behind, doc.images);
    ctx.drawImage(picture.canvas, 0, 0);
    if (marks.front.length) drawAnnots(ctx, transform, marks.front, doc.images);

    previewNote.textContent = onThisPage
      ? ''
      : pagesOf(current.range, total, shown).length === total
        ? ''
        : t('This page isn’t one of the pages chosen above, so it has no mark.');
  }

  ready = true;
  const choice = await modal({
    title: layer === 'background' ? t('Add Background') : t('Add Watermark'),
    size: 'lg',
    remember: 'watermark',
    body,
    buttons: [
      ...(existing ? [{ label: t('Remove'), value: 'remove', danger: true }] : []),
      { label: t('Cancel'), value: 'cancel' },
      { label: t('OK'), value: 'ok', primary: true },
    ],
    validate: () => {
      if (textRadio.checked && !textInput.value.trim()) {
        textInput.focus();
        return false;
      }
      if (signatureRadio.checked && !signaturePicked) {
        chooseSignatureButton.focus();
        return false;
      }
      if (!textRadio.checked && !signatureRadio.checked && !draft.picture) {
        browse.focus();
        return false;
      }
      return true;
    },
    onOpen: () => {
      sync();
      void draw();
    },
  });

  if (choice === 'remove') {
    doc.setDecor(layer === 'background' ? { ...doc.decor, background: null } : { ...doc.decor, watermark: null });
    return;
  }
  if (choice !== 'ok') return;

  const final = settings();
  const text = textRadio.checked ? final.text : null;
  const picture = textRadio.checked ? null : final.picture;
  if (!text?.text.trim() && !picture) return;
  const saved: Watermark = { ...final, text: text && text.text.trim() ? text : null, picture };
  doc.setDecor(layer === 'background' ? { ...doc.decor, background: saved } : { ...doc.decor, watermark: saved });
}

function anchorName(place: Watermark['anchor']): string {
  switch (place) {
    case 'top-left': return t('Top left');
    case 'top': return t('Top');
    case 'top-right': return t('Top right');
    case 'left': return t('Left');
    case 'right': return t('Right');
    case 'bottom-left': return t('Bottom left');
    case 'bottom': return t('Bottom');
    case 'bottom-right': return t('Bottom right');
    default: return t('Centre');
  }
}
