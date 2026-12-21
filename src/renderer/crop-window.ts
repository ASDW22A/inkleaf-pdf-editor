// SPDX-License-Identifier: GPL-3.0-or-later
// Set Page Dimensions: the crop window, built to Foxit's (spec 1.3).
//
// The page is in front of you with the crop box drawn on it: drag the box, and
// the margin fields follow; type a margin, and the box moves. The same margins
// go onto a range of pages, with a strip of previews showing what each page in
// the range will look like afterwards, mixed orientations included: every page
// is cropped from its own edges, not from one absolute rectangle.
//
// Nothing touches the document until OK. Cancel leaves the pages as they were,
// and a crop hides rather than deletes, so Reset (or Ctrl+Z) brings the page
// back.

import { num, pageNum, parseNumber, t } from '../shared/i18n';
import type { EditorDoc, Source } from './document';
import { pageViewport, type PDFPageProxy } from './pdf';
import type { Box, PageRef } from './types';
import { h, modal, toast } from './ui';
import { logCaught } from './debug-log';

// --- units --------------------------------------------------------------------

type Unit = 'mm' | 'cm' | 'in' | 'pt';

/** Points in one of each. A PDF point is 1/72 inch. */
const PT_PER: Record<Unit, number> = { mm: 72 / 25.4, cm: 72 / 2.54, in: 72, pt: 1 };

/** How many decimals a unit is shown with: millimetres don't need hundredths. */
const UNIT_DECIMALS: Record<Unit, number> = { mm: 0, cm: 1, in: 2, pt: 0 };

const unitName = (unit: Unit) => ({ mm: t('mm'), cm: t('cm'), in: t('inch'), pt: t('pt') })[unit];

const toShown = (points: number, unit: Unit) => points / PT_PER[unit];
const fromShown = (value: number, unit: Unit) => value * PT_PER[unit];

// --- the page's four boxes ----------------------------------------------------

/**
 * The boxes a PDF page can carry, in the page's own user space (points from
 * its bottom-left corner). pdf.js only tells us the crop box, so these come
 * from the file's own page dictionary; `has` says which ones the file really
 * writes, so Show All Boxes draws the ones that exist and no invented ones.
 */
interface PageBoxes {
  media: Box;
  crop: Box;
  art: Box;
  trim: Box;
  bleed: Box;
  has: Record<BoxType, boolean>;
}

type BoxType = 'crop' | 'art' | 'trim' | 'bleed';

const BOX_NAMES: Record<BoxType, string> = { crop: 'CropBox', art: 'ArtBox', trim: 'TrimBox', bleed: 'BleedBox' };

/**
 * Their names stay as the PDF specification writes them: a PDF editor's
 * users know CropBox and TrimBox, and an Arabic spelling of them would be a
 * guess at a term that already has one.
 */

const BOX_COLOURS: Record<BoxType, string> = { crop: '#14201b', art: '#c4314b', trim: '#1f8a5b', bleed: '#1d3f91' };

const boxesBySource = new Map<string, Promise<PageBoxes[]>>();

/** One source's page boxes, read once and kept (the file's bytes don't change under a crop). */
function boxesOf(source: Source): Promise<PageBoxes[]> {
  let pending = boxesBySource.get(source.id);
  if (!pending) {
    pending = readBoxes(source);
    boxesBySource.set(source.id, pending);
  }
  return pending;
}

async function readBoxes(source: Source): Promise<PageBoxes[]> {
  const { PDFDocument, PDFName } = await import('pdf-lib');
  const pdf = await PDFDocument.load(source.bytes, { ignoreEncryption: true, updateMetadata: false });
  const out: PageBoxes[] = [];
  for (let i = 0; i < pdf.getPageCount(); i++) {
    const page = pdf.getPage(i);
    const rect = (r: { x: number; y: number; width: number; height: number }): Box => ({ x: r.x, y: r.y, w: r.width, h: r.height });
    // pdf-lib answers with the crop box (and then the media box) for a box the
    // file doesn't carry, so ask the dictionary itself which ones are there
    const has = {
      crop: !!page.node.get(PDFName.of('CropBox')),
      art: !!page.node.get(PDFName.of('ArtBox')),
      trim: !!page.node.get(PDFName.of('TrimBox')),
      bleed: !!page.node.get(PDFName.of('BleedBox')),
    };
    out.push({
      media: rect(page.getMediaBox()),
      crop: rect(page.getCropBox()),
      art: rect(page.getArtBox()),
      trim: rect(page.getTrimBox()),
      bleed: rect(page.getBleedBox()),
      has,
    });
  }
  return out;
}

/** The page's boxes, falling back to the size pdf.js reported if the file won't parse. */
async function boxesFor(doc: EditorDoc, ref: PageRef): Promise<PageBoxes> {
  const source = doc.sources.get(ref.src)!;
  try {
    const list = await boxesOf(source);
    const found = list[ref.index];
    if (found) return found;
  } catch (err) {
    logCaught('crop-window.ts boxesFor', err);
    // a damaged page dictionary: the crop box pdf.js read is still good enough
  }
  const info = doc.info(ref);
  const [x0, y0, x1, y1] = info.view;
  const whole: Box = { x: 0, y: 0, w: info.width, h: info.height };
  const view: Box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  return { media: whole, crop: view, art: view, trim: view, bleed: view, has: { crop: false, art: false, trim: false, bleed: false } };
}

// --- the page-range control ---------------------------------------------------

/**
 * The shared page-range control (another agent is building it). This is the
 * shape the crop window codes against: one value, the pages it picks out, and
 * a change listener. `rangeControl` below is the stand-in that draws the same
 * controls until the shared one lands; swapping it is this one import.
 */
export interface PageRangeValue {
  mode: 'all' | 'range' | 'selected';
  from: number;
  to: number;
  subset: 'all' | 'even' | 'odd' | 'landscape' | 'portrait';
}

export interface PageRangeControl {
  el: HTMLElement;
  value(): PageRangeValue;
  /** The 1-based page numbers it picks out, in order, with the subset applied. */
  pages(): number[];
  set(value: Partial<PageRangeValue>): void;
  onChange(listener: () => void): void;
}

/**
 * The stand-in for the shared page-range control: all pages, or a first and a
 * last, plus the subset Foxit offers (odd, even, landscape, portrait).
 */
function rangeControl(total: number, isLandscape: (page: number) => boolean, onChange: () => void, chosen: number[] = []): PageRangeControl {
  const value: PageRangeValue = { mode: chosen.length ? 'selected' : 'all', from: 1, to: total, subset: 'all' };
  let listener = onChange;

  const field = (label: string, initial: number) => {
    const input = h('input', { class: 'field-input crop-num', type: 'text', inputmode: 'numeric', dir: 'ltr', 'aria-label': label, value: pageNum(initial) }) as HTMLInputElement;
    input.addEventListener('input', () => {
      const parsed = parseNumber(input.value);
      if (parsed !== null) {
        if (input === fromInput) value.from = Math.min(Math.max(1, Math.round(parsed)), total);
        else value.to = Math.min(Math.max(1, Math.round(parsed)), total);
      }
      listener();
    });
    input.addEventListener('blur', () => (input.value = pageNum(input === fromInput ? value.from : value.to)));
    return input;
  };

  const all = h('input', { type: 'radio', name: 'crop-range', value: 'all' }) as HTMLInputElement;
  const some = h('input', { type: 'radio', name: 'crop-range', value: 'range' }) as HTMLInputElement;
  const these = h('input', { type: 'radio', name: 'crop-range', value: 'selected' }) as HTMLInputElement;
  const theseText = h('span', {}, t('Selected pages ({count})', { count: chosen.length }));
  if (value.mode === 'selected') these.checked = true;
  const fromInput = field(t('First page'), 1);
  const toInput = field(t('Last page'), total);
  const row = h('div', { class: 'crop-range-row' }, fromInput, h('span', { class: 'crop-dash' }, '–'), toInput);
  const subset = h('select', { class: 'field-input', 'aria-label': t('Which pages') },
    new Option(t('All pages in the range'), 'all'),
    new Option(t('Odd pages only'), 'odd'),
    new Option(t('Even pages only'), 'even'),
    new Option(t('Landscape pages'), 'landscape'),
    new Option(t('Portrait pages'), 'portrait'),
  ) as HTMLSelectElement;

  const sync = () => {
    row.hidden = value.mode !== 'range';
    fromInput.disabled = toInput.disabled = value.mode !== 'range';
    listener();
  };
  all.addEventListener('change', () => { value.mode = 'all'; sync(); });
  some.addEventListener('change', () => { value.mode = 'range'; sync(); });
  these.addEventListener('change', () => { value.mode = 'selected'; sync(); });
  subset.addEventListener('change', () => { value.subset = subset.value as PageRangeValue['subset']; listener(); });

  const el = h('div', { class: 'crop-range' },
    h('div', { class: 'crop-radios' },
      h('label', { class: 'crop-radio' }, all, h('span', {}, t('All pages'))),
      // the pages picked in the thumbnails, offered only when there is more than one
      ...(chosen.length ? [h('label', { class: 'crop-radio' }, these, theseText)] : []),
      h('label', { class: 'crop-radio' }, some, h('span', {}, t('Pages from–to')), row)),
    h('label', { class: 'crop-row' }, h('span', { class: 'crop-row-label' }, t('Which pages')), subset),
  );
  row.hidden = true;

  return {
    el,
    value: () => ({ ...value }),
    pages: () => {
      // the pages picked in the thumbnails are the pages, exactly: the subset
      // filters a range, and nothing else is chosen here to filter
      if (value.mode === 'selected') return chosen.filter((n) => n >= 1 && n <= total);
      const first = value.mode === 'all' ? 1 : Math.min(value.from, value.to);
      const last = value.mode === 'all' ? total : Math.max(value.from, value.to);
      const picked: number[] = [];
      for (let n = first; n <= last; n++) {
        const odd = n % 2 === 1;
        if (value.subset === 'odd' && !odd) continue;
        if (value.subset === 'even' && odd) continue;
        if (value.subset === 'landscape' && !isLandscape(n)) continue;
        if (value.subset === 'portrait' && isLandscape(n)) continue;
        picked.push(n);
      }
      return picked;
    },
    set: (next) => {
      Object.assign(value, next);
      fromInput.value = pageNum(value.from);
      toInput.value = pageNum(value.to);
      subset.value = value.subset;
      all.checked = value.mode === 'all';
      some.checked = value.mode === 'range';
      these.checked = value.mode === 'selected';
      row.hidden = value.mode !== 'range';
      fromInput.disabled = toInput.disabled = value.mode !== 'range';
      listener();
    },
    onChange: (fn) => { listener = fn; },
  };
}

// --- rectangles ---------------------------------------------------------------

/** A rectangle in preview pixels (from the top-left of the page as shown). */
interface Rect { x: number; y: number; w: number; h: number }

interface Margins { top: number; bottom: number; left: number; right: number }

const ZERO_MARGINS: Margins = { top: 0, bottom: 0, left: 0, right: 0 };

/** The box as it lands on screen, in a viewport's coordinates. */
function rectOf(vp: { convertToViewportPoint: (x: number, y: number) => number[] }, box: Box): Rect {
  const [x0, y0] = vp.convertToViewportPoint(box.x, box.y);
  const [x1, y1] = vp.convertToViewportPoint(box.x + box.w, box.y + box.h);
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

/** The box behind a rectangle on screen (the page may be turned). */
function boxOf(vp: { convertToPdfPoint: (x: number, y: number) => number[] }, rect: Rect): Box {
  const [ax, ay] = vp.convertToPdfPoint(rect.x, rect.y);
  const [bx, by] = vp.convertToPdfPoint(rect.x + rect.w, rect.y + rect.h);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

/**
 * The four margins between the box the margins are measured from and the crop
 * box, in points, as they read on screen: top is the top of the page as shown.
 * On a turned page that is a side edge in the file, which is why the margins
 * are worked out from the viewport rather than from the raw coordinates.
 */
function marginsBetween(inner: Rect, outer: Rect, scale: number): Margins {
  return {
    top: (inner.y - outer.y) / scale,
    bottom: (outer.y + outer.h - inner.y - inner.h) / scale,
    left: (inner.x - outer.x) / scale,
    right: (outer.x + outer.w - inner.x - inner.w) / scale,
  };
}

/** The crop rectangle the margins leave inside the outer rectangle. */
function rectFromMargins(outer: Rect, margins: Margins, scale: number): Rect {
  const px = (points: number) => points * scale;
  return {
    x: outer.x + px(margins.left),
    y: outer.y + px(margins.top),
    w: outer.w - px(margins.left + margins.right),
    h: outer.h - px(margins.top + margins.bottom),
  };
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The thinnest a page may be cropped to, in points. */
const MIN_SIDE = 12;

// --- remembered unit ----------------------------------------------------------

const UNIT_KEY = 'inkleaf.crop.unit';

function rememberedUnit(): Unit {
  try {
    const saved = localStorage.getItem(UNIT_KEY);
    if (saved === 'mm' || saved === 'cm' || saved === 'in' || saved === 'pt') return saved;
  } catch (err) {
    logCaught('crop-window.ts rememberedUnit', err);
    // no storage (a locked-down profile): millimetres will do
  }
  return 'mm';
}

function rememberUnit(unit: Unit) {
  try {
    localStorage.setItem(UNIT_KEY, unit);
  } catch (err) {
    logCaught('crop-window.ts rememberUnit', err);
    // not worth telling anyone about
  }
}

// --- the window ---------------------------------------------------------------

export interface CropWindowOptions {
  /** The page to show first: the one on screen when the window opened. */
  pageId?: string;
  /** A rectangle dragged on the page before the window opened, in its user space. */
  box?: Box;
  /** The pages picked in the thumbnails, 1-based, so the window can offer them. */
  picked?: number[];
}

/** The page as it is drawn in the preview: its viewport, scale and boxes. */
interface PageView {
  ref: PageRef;
  page: PDFPageProxy;
  vp: ReturnType<typeof pageViewport>;
  scale: number;
  boxes: PageBoxes;
}

/**
 * Opens Set Page Dimensions for `doc`. Resolves once the window has closed and
 * whatever was chosen has been applied.
 */
export async function openCropWindow(doc: EditorDoc, options: CropWindowOptions = {}) {
  const pages = doc.pages;
  if (!pages.length) return;

  // --- what the window holds ---------------------------------------------------
  let unit = rememberedUnit();
  let boxType: BoxType = 'crop';
  let margins: Margins = { ...ZERO_MARGINS };
  /** 'margins' after a margin was typed or the box dragged, 'size' after a page size was. */
  let mode: 'margins' | 'size' = 'margins';
  let size = { w: 0, h: 0 };
  let showAll = false;
  let constrain = false;
  let removeWhite = false;
  /** The margins Remove White Margins replaced, put back when it's switched off. */
  let keptMargins: Margins = { ...ZERO_MARGINS };
  let view: PageView | null = null;
  let rangePages: number[] = [];
  let shown = 1;

  const pageIsLandscape = (n: number) => {
    const ref = pages[n - 1];
    const { width, height } = doc.displaySize(ref);
    return width > height;
  };

  const boxesNow = async (ref: PageRef) => boxesFor(doc, ref);

  /** The box the margins are measured from: the one chosen, or the crop box if the file has no such box. */
  const baseBox = (boxes: PageBoxes) => (boxes.has[boxType] ? boxes[boxType] : boxes.crop);

  /** Where the crop box sits on screen for a page, given the window's state. */
  const rectFor = (page: PageView): Rect => {
    const base = rectOf(page.vp, baseBox(page.boxes));
    if (mode !== 'size') return rectFromMargins(base, margins, page.scale);
    const media = rectOf(page.vp, page.boxes.media);
    const w = Math.min(size.w * page.scale, media.w);
    const h = Math.min(size.h * page.scale, media.h);
    const x = clamp(base.x + base.w / 2 - w / 2, media.x, media.x + media.w - w);
    const y = clamp(base.y + base.h / 2 - h / 2, media.y, media.y + media.h - h);
    return { x, y, w, h };
  };

  /** The crop box in the page's own coordinates, for a page, from the window's state. */
  const boxFor = (page: PageView): Box => boxOf(page.vp, rectFor(page));

  /** Keeps a margin inside the page: no negative margins, and a page at least MIN_SIDE thick. */
  const saneMargins = (page: PageView, wanted: Margins): Margins => {
    const base = rectOf(page.vp, baseBox(page.boxes));
    const width = base.w / page.scale;
    const height = base.h / page.scale;
    const top = clamp(wanted.top, 0, Math.max(0, height - MIN_SIDE - Math.max(0, wanted.bottom)));
    const bottom = clamp(wanted.bottom, 0, Math.max(0, height - MIN_SIDE - top));
    const left = clamp(wanted.left, 0, Math.max(0, width - MIN_SIDE - Math.max(0, wanted.right)));
    const right = clamp(wanted.right, 0, Math.max(0, width - MIN_SIDE - left));
    return { top, bottom, left, right };
  };

  // --- the controls ------------------------------------------------------------
  const select = (label: string, options: [string, string][]) =>
    h('select', { class: 'field-input', 'aria-label': label }, ...options.map(([v, l]) => new Option(l, v))) as HTMLSelectElement;

  const boxTypeSelect = select(t('Margins measured from'), (['crop', 'art', 'trim', 'bleed'] as BoxType[]).map((b): [string, string] => [b, BOX_NAMES[b]]));
  const showAllBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const constrainBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const removeWhiteBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const unitSelect = select(t('Units'), (['mm', 'cm', 'in', 'pt'] as Unit[]).map((u): [string, string] => [u, unitName(u)]));

  /** One margin: a field with the unit beside it. */
  const marginField = (key: keyof Margins, label: string) => {
    const input = h('input', { class: 'field-input crop-num', type: 'text', inputmode: 'decimal', dir: 'ltr', 'aria-label': label }) as HTMLInputElement;
    const unitTag = h('span', { class: 'crop-unit' });
    input.addEventListener('input', () => {
      const value = parseNumber(input.value);
      if (value === null || !view) return;
      margins = saneMargins(view, { ...margins, [key]: fromShown(Math.max(0, value), unit) });
      mode = 'margins';
      if (removeWhite) {
        removeWhite = false;
        removeWhiteBox.checked = false;
      }
      draw();
      syncSizeFields();
    });
    input.addEventListener('blur', () => syncMarginFields());
    return { input, unitTag, el: h('label', { class: 'crop-field' }, h('span', { class: 'crop-field-label' }, label), h('span', { class: 'crop-input-row' }, input, unitTag)) };
  };

  const topField = marginField('top', t('Top'));
  const bottomField = marginField('bottom', t('Bottom'));
  const leftField = marginField('left', t('Left'));
  const rightField = marginField('right', t('Right'));

  const zeroButton = h('button', { class: 'btn small', type: 'button' }, t('Set margins to zero'));
  const resetButton = h('button', { class: 'btn small', type: 'button' }, t('Reset page size'));

  // page size: a preset list, then a width and a height
  const sizePresets: [string, [number, number] | null][] = [
    ['', null],
    ['A4', [595.28, 841.89]],
    ['A5', [419.53, 595.28]],
    ['A3', [841.89, 1190.55]],
    ['Letter', [612, 792]],
    ['Legal', [612, 1008]],
    ['Tabloid', [792, 1224]],
  ];
  const presetSelect = select(t('Page size'), sizePresets.map(([name]): [string, string] => [name || 'custom', name || t('Custom')]));
  const sizeField = (key: 'w' | 'h', label: string) => {
    const input = h('input', { class: 'field-input crop-num', type: 'text', inputmode: 'decimal', dir: 'ltr', 'aria-label': label }) as HTMLInputElement;
    const unitTag = h('span', { class: 'crop-unit' });
    input.addEventListener('input', () => {
      const value = parseNumber(input.value);
      if (value === null || value <= 0 || !view) return;
      size = { ...size, [key]: fromShown(value, unit) };
      mode = 'size';
      draw();
      syncMarginFields();
    });
    input.addEventListener('blur', () => syncSizeFields());
    return { input, unitTag, el: h('label', { class: 'crop-field' }, h('span', { class: 'crop-field-label' }, label), h('span', { class: 'crop-input-row' }, input, unitTag)) };
  };
  const widthField = sizeField('w', t('Width'));
  const heightField = sizeField('h', t('Height'));

  const range = rangeControl(pages.length, pageIsLandscape, () => onRangeChanged(), options.picked ?? []);
  const rangeSummary = h('p', { class: 'field-hint' });

  const controls = h('div', { class: 'crop-controls' },
    h('section', { class: 'crop-group' },
      h('h3', { class: 'crop-heading' }, t('Margins')),
      h('label', { class: 'crop-row' }, h('span', { class: 'crop-row-label' }, t('Measured from')), boxTypeSelect),
      h('label', { class: 'crop-check' }, showAllBox, h('span', {}, t('Show all boxes'))),
      h('div', { class: 'crop-margins' }, topField.el, bottomField.el, leftField.el, rightField.el),
      h('label', { class: 'crop-row' }, h('span', { class: 'crop-row-label' }, t('Units')), unitSelect),
      h('label', { class: 'crop-check' }, constrainBox, h('span', {}, t('Constrain proportions'))),
      h('label', { class: 'crop-check' }, removeWhiteBox, h('span', {}, t('Remove white margins'))),
      h('div', { class: 'crop-buttons' }, zeroButton, resetButton),
    ),
    h('section', { class: 'crop-group' },
      h('h3', { class: 'crop-heading' }, t('Page size')),
      h('label', { class: 'crop-row' }, h('span', { class: 'crop-row-label' }, t('Standard sizes')), presetSelect),
      h('div', { class: 'crop-margins' }, widthField.el, heightField.el),
    ),
    h('section', { class: 'crop-group' },
      h('h3', { class: 'crop-heading' }, t('Page range')),
      range.el,
      rangeSummary,
    ),
  );

  // the note sits under both columns, outside the scrolling one, so the window
  // cannot cut off the sentence that explains what the crop does
  const note = h('p', { class: 'field-hint crop-note' }, t('What falls outside the box is hidden, not deleted. The crop can be undone later.'));

  // --- the preview -------------------------------------------------------------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const canvas = h('canvas', { class: 'crop-canvas' });
  const boxesSvg = document.createElementNS(SVG_NS, 'svg');
  boxesSvg.setAttribute('class', 'crop-boxes');
  const grips = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se'];
  const rectEl = h('div', { class: 'crop-frame', 'data-grip': 'move' },
    ...grips.map((g) => h('span', { class: `crop-grip crop-grip-${g}`, 'data-grip': g })));
  const stage = h('div', { class: 'crop-stage' }, canvas, boxesSvg, rectEl);

  const rtl = () => document.documentElement.dir === 'rtl';
  const counter = h('span', { class: 'crop-counter' });
  const backButton = h('button', { class: 'btn small crop-step', type: 'button', 'aria-label': t('Previous page') }, rtl() ? '›' : '‹');
  const onButton = h('button', { class: 'btn small crop-step', type: 'button', 'aria-label': t('Next page') }, rtl() ? '‹' : '›');
  const scrub = h('input', { class: 'crop-scrub', type: 'range', min: '0', max: '0', step: '1', 'aria-label': t('Page') }) as HTMLInputElement;
  const strip = h('div', { class: 'crop-strip' });
  const stripNote = h('p', { class: 'field-hint crop-strip-note' });
  const preview = h('div', { class: 'crop-preview' },
    stage,
    h('div', { class: 'crop-nav' }, backButton, counter, onButton, scrub),
    stripNote,
    strip,
  );

  const body = h('div', { class: 'crop-window' }, controls, preview, note);

  // --- drawing what the state says ---------------------------------------------
  const MAX_STAGE = { w: 520, h: 470 };
  let stripItems: { frame: HTMLElement; page: PageView }[] = [];

  function draw() {
    if (!view) return;
    const rect = rectFor(view);
    rectEl.style.left = `${rect.x}px`;
    rectEl.style.top = `${rect.y}px`;
    rectEl.style.width = `${rect.w}px`;
    rectEl.style.height = `${rect.h}px`;

    boxesSvg.replaceChildren();
    boxesSvg.setAttribute('width', canvas.style.width);
    boxesSvg.setAttribute('height', canvas.style.height);
    if (showAll) {
      for (const type of ['bleed', 'trim', 'art', 'crop'] as BoxType[]) {
        if (!view.boxes.has[type]) continue;
        const r = rectOf(view.vp, view.boxes[type]);
        const el = document.createElementNS(SVG_NS, 'rect');
        el.setAttribute('x', String(r.x));
        el.setAttribute('y', String(r.y));
        el.setAttribute('width', String(r.w));
        el.setAttribute('height', String(r.h));
        el.setAttribute('fill', 'none');
        el.setAttribute('stroke', BOX_COLOURS[type]);
        el.setAttribute('stroke-width', '1.5');
        boxesSvg.append(el);
      }
    }
    for (const item of stripItems) {
      const r = rectFor(item.page);
      item.frame.style.left = `${r.x}px`;
      item.frame.style.top = `${r.y}px`;
      item.frame.style.width = `${r.w}px`;
      item.frame.style.height = `${r.h}px`;
    }
    drawCounter();
  }

  function drawCounter() {
    const total = rangePages.length;
    const at = rangePages.indexOf(shown) + 1;
    counter.replaceChildren(
      h('span', {}, t('Page')),
      h('bdi', { dir: 'ltr', class: 'crop-digit' }, pageNum(at)),
      h('span', {}, t('of')),
      h('bdi', { dir: 'ltr', class: 'crop-digit' }, pageNum(total)),
    );
    scrub.max = String(Math.max(0, total - 1));
    scrub.value = String(Math.max(0, at - 1));
    scrub.disabled = total < 2;
    backButton.disabled = at <= 1;
    onButton.disabled = at >= total;
  }

  /** The margin fields as the state has them. */
  function syncMarginFields() {
    if (!view) return;
    const rect = rectFor(view);
    const base = rectOf(view.vp, baseBox(view.boxes));
    const current = marginsBetween(rect, base, view.scale);
    margins = current;
    for (const [field, key] of [[topField, 'top'], [bottomField, 'bottom'], [leftField, 'left'], [rightField, 'right']] as const) {
      if (document.activeElement !== field.input) field.input.value = num(toShown(current[key], unit), UNIT_DECIMALS[unit]);
      field.unitTag.textContent = unitName(unit);
    }
  }

  /** The page-size fields as the state has them. */
  function syncSizeFields() {
    if (!view) return;
    const rect = rectFor(view);
    size = { w: rect.w / view.scale, h: rect.h / view.scale };
    for (const [field, key] of [[widthField, 'w'], [heightField, 'h']] as const) {
      if (document.activeElement !== field.input) field.input.value = num(toShown(size[key], unit), UNIT_DECIMALS[unit]);
      field.unitTag.textContent = unitName(unit);
    }
    // the preset list follows the numbers: a size that matches A4 says so
    presetSelect.value = sizePresets.find(([, s]) => s && Math.abs(s[0] - size.w) < 2 && Math.abs(s[1] - size.h) < 2)?.[0] || 'custom';
  }

  // --- drawing a page ----------------------------------------------------------
  let ready = false;

  async function viewFor(n: number): Promise<PageView> {
    const ref = pages[n - 1];
    const boxes = await boxesNow(ref);
    const source = doc.sources.get(ref.src)!;
    const page = await source.pdf.getPage(ref.index + 1);
    const rotation = doc.displayRotation(ref);
    const one = pageViewport(page, 1, rotation, boxes.media);
    const scale = Math.min(MAX_STAGE.w / one.width, MAX_STAGE.h / one.height);
    return { ref, page, vp: pageViewport(page, scale, rotation, boxes.media), scale, boxes };
  }

  async function drawPage(page: PageView) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const hi = pageViewport(page.page, page.scale * dpr, doc.displayRotation(page.ref), page.boxes.media);
    canvas.width = Math.max(1, Math.round(hi.width));
    canvas.height = Math.max(1, Math.round(hi.height));
    canvas.style.width = `${page.vp.width.toFixed(1)}px`;
    canvas.style.height = `${page.vp.height.toFixed(1)}px`;
    stage.style.width = canvas.style.width;
    stage.style.height = canvas.style.height;
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.page.render({ canvas, canvasContext: ctx, viewport: hi }).promise;
  }

  async function showPage(n: number) {
    if (!rangePages.includes(n)) n = rangePages[0] ?? 1;
    shown = n;
    const page = await viewFor(n);
    await drawPage(page);
    view = page;
    if (!ready) {
      ready = true;
      // start where the page is now: the box dragged before the window opened,
      // or the crop it already has, or its whole edge
      const base = rectOf(page.vp, baseBox(page.boxes));
      const start = options.box && options.pageId === page.ref.id ? options.box : (page.ref.crop ?? baseBox(page.boxes));
      margins = saneMargins(page, marginsBetween(rectOf(page.vp, start), base, page.scale));
      keptMargins = { ...margins };
    }
    syncMarginFields();
    syncSizeFields();
    draw();
  }

  /** The pages in the range, small, each with the crop box it will get. */
  async function drawStrip() {
    strip.replaceChildren();
    stripItems = [];
    const shownPages = rangePages.slice(0, 8);
    for (const n of shownPages) {
      const page = await viewFor(n);
      const frame = h('div', { class: 'crop-thumb-frame' });
      const thumb = h('div', { class: 'crop-thumb', 'data-page': String(n) }, frame);
      const scale = (page.scale * 64) / page.vp.height;
      const small: PageView = { ...page, vp: pageViewport(page.page, scale, doc.displayRotation(page.ref), page.boxes.media), scale };
      const c = h('canvas', { class: 'crop-thumb-canvas' });
      const vp = small.vp;
      c.width = Math.max(1, Math.round(vp.width));
      c.height = Math.max(1, Math.round(vp.height));
      c.style.width = `${Math.round(vp.width)}px`;
      c.style.height = `${Math.round(vp.height)}px`;
      const ctx = c.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
      thumb.prepend(c);
      thumb.classList.toggle('is-shown', n === shown);
      thumb.addEventListener('click', () => void goTo(n));
      strip.append(thumb);
      stripItems.push({ frame, page: small });
    }
    const rest = rangePages.length - shownPages.length;
    stripNote.textContent = rest > 0 ? t('The first {n} pages of the range, and {rest} more', { n: shownPages.length, rest }) : t('How the pages in the range will look');
    draw();
  }

  async function goTo(n: number) {
    if (!rangePages.includes(n) || n === shown) return;
    await showPage(n);
    for (const el of strip.querySelectorAll<HTMLElement>('.crop-thumb')) el.classList.toggle('is-shown', Number(el.dataset.page) === n);
  }

  function onRangeChanged() {
    rangePages = range.pages();
    const total = rangePages.length;
    rangeSummary.textContent = total
      ? range.value().mode === 'selected'
        ? t('Selected pages ({count})', { count: total })
        : t('{count, plural, one {# page} other {# pages}} in the range', { count: total })
      : t('No page matches that range.');
    // which pages those are, as their own left-to-right run
    if (total) rangeSummary.append(' ', h('span', { dir: 'ltr', class: 'ltr-run' }, rangePages.join(', ')));
    if (!total) {
      view = null;
      rectEl.style.display = 'none';
      strip.replaceChildren();
      stripItems = [];
      counter.replaceChildren();
      return;
    }
    rectEl.style.display = '';
    if (!rangePages.includes(shown)) shown = rangePages[0];
    void showPage(shown).then(() => drawStrip());
  }

  // --- the box, dragged --------------------------------------------------------
  type Grip = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move';
  let drag: { grip: Grip; x: number; y: number; rect: Rect; bounds: Rect } | null = null;

  function applyRect(rect: Rect) {
    if (!view) return;
    const base = rectOf(view.vp, baseBox(view.boxes));
    margins = saneMargins(view, marginsBetween(rect, base, view.scale));
    mode = 'margins';
    if (removeWhite) {
      removeWhite = false;
      removeWhiteBox.checked = false;
    }
    syncMarginFields();
    syncSizeFields();
    draw();
  }

  stage.addEventListener('pointerdown', (event) => {
    const grip = (event.target as HTMLElement).closest<HTMLElement>('[data-grip]')?.dataset.grip as Grip | undefined;
    if (!grip || !view) return;
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    drag = { grip, x: event.clientX, y: event.clientY, rect: rectFor(view), bounds: rectOf(view.vp, view.boxes.media) };
    rectEl.classList.add('is-dragging');
  });

  stage.addEventListener('pointermove', (event) => {
    if (!drag || !view) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const start = drag.rect;
    const bounds = drag.bounds;
    const min = MIN_SIDE * view.scale;
    const next = { ...start };
    if (drag.grip === 'move') {
      next.x = clamp(start.x + dx, bounds.x, bounds.x + bounds.w - start.w);
      next.y = clamp(start.y + dy, bounds.y, bounds.y + bounds.h - start.h);
    } else {
      if (drag.grip.includes('e')) next.w = start.w + dx;
      if (drag.grip.includes('s')) next.h = start.h + dy;
      if (drag.grip.includes('w')) {
        next.w = start.w - dx;
        next.x = start.x + dx;
      }
      if (drag.grip.includes('n')) {
        next.h = start.h - dy;
        next.y = start.y + dy;
      }
      next.w = Math.max(min, next.w);
      next.h = Math.max(min, next.h);
      if (drag.grip.includes('w')) next.x = start.x + start.w - next.w;
      if (drag.grip.includes('n')) next.y = start.y + start.h - next.h;
      if (constrain && start.w > 0 && start.h > 0) {
        // the same shape, whichever way it's pulled
        const ratio = start.w / start.h;
        if (drag.grip.length === 2) {
          if (Math.abs(next.w - start.w) >= Math.abs(next.h - start.h)) next.h = next.w / ratio;
          else next.w = next.h * ratio;
        } else if (drag.grip === 'e' || drag.grip === 'w') {
          next.h = next.w / ratio;
          next.y = start.y + start.h / 2 - next.h / 2;
        } else {
          next.w = next.h * ratio;
          next.x = start.x + start.w / 2 - next.w / 2;
        }
        if (drag.grip.includes('w')) next.x = start.x + start.w - next.w;
        if (drag.grip.includes('n')) next.y = start.y + start.h - next.h;
      }
      // never past the paper
      if (next.x < bounds.x) { next.w -= bounds.x - next.x; next.x = bounds.x; }
      if (next.y < bounds.y) { next.h -= bounds.y - next.y; next.y = bounds.y; }
      if (next.x + next.w > bounds.x + bounds.w) next.w = bounds.x + bounds.w - next.x;
      if (next.y + next.h > bounds.y + bounds.h) next.h = bounds.y + bounds.h - next.y;
      if (next.w < min || next.h < min) return;
    }
    applyRect(next);
  });

  const endDrag = () => {
    drag = null;
    rectEl.classList.remove('is-dragging');
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  // --- the rest of the controls ------------------------------------------------
  boxTypeSelect.addEventListener('change', () => {
    boxType = boxTypeSelect.value as BoxType;
    draw();
  });
  showAllBox.addEventListener('change', () => {
    showAll = showAllBox.checked;
    draw();
  });
  constrainBox.addEventListener('change', () => {
    constrain = constrainBox.checked;
  });
  unitSelect.addEventListener('change', () => {
    unit = unitSelect.value as Unit;
    rememberUnit(unit);
    syncMarginFields();
    syncSizeFields();
  });
  presetSelect.addEventListener('change', () => {
    const preset = sizePresets.find(([name]) => name === presetSelect.value)?.[1];
    if (!preset) return;
    size = { w: preset[0], h: preset[1] };
    mode = 'size';
    syncMarginFields();
    syncSizeFields();
    draw();
  });
  zeroButton.addEventListener('click', () => {
    margins = { ...ZERO_MARGINS };
    mode = 'margins';
    removeWhite = false;
    removeWhiteBox.checked = false;
    syncSizeFields();
    draw();
  });
  resetButton.addEventListener('click', () => {
    // the page as the file has it: measured from its own crop box, no margins
    boxType = 'crop';
    boxTypeSelect.value = 'crop';
    margins = { ...ZERO_MARGINS };
    mode = 'margins';
    removeWhite = false;
    removeWhiteBox.checked = false;
    syncMarginFields();
    syncSizeFields();
    draw();
  });
  removeWhiteBox.addEventListener('change', () => {
    removeWhite = removeWhiteBox.checked;
    if (removeWhite) {
      keptMargins = { ...margins };
      void whiteMargins();
    } else {
      margins = { ...keptMargins };
      syncMarginFields();
      syncSizeFields();
      draw();
    }
  });
  backButton.addEventListener('click', () => {
    const at = rangePages.indexOf(shown);
    if (at > 0) void goTo(rangePages[at - 1]);
  });
  onButton.addEventListener('click', () => {
    const at = rangePages.indexOf(shown);
    if (at >= 0 && at < rangePages.length - 1) void goTo(rangePages[at + 1]);
  });
  scrub.addEventListener('input', () => {
    const n = rangePages[Number(scrub.value)];
    if (n) void goTo(n);
  });

  // --- white margins -----------------------------------------------------------
  /** The part of a canvas that isn't paper white: where the page's content is. */
  function contentRect(source: HTMLCanvasElement): Rect | null {
    const ctx = source.getContext('2d');
    if (!ctx || !source.width || !source.height) return null;
    const { width, height } = source;
    const data = ctx.getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * width * 4;
      for (let x = 0; x < width; x++) {
        const i = row + x * 4;
        // a scanned page's paper isn't pure white either, so "not white" is
        // generous: only what is clearly lighter than paper is left out
        if (data[i] < 244 || data[i + 1] < 244 || data[i + 2] < 244) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  /** Crops to the page's own content, from the picture already on screen. */
  async function whiteMargins() {
    if (!view) return;
    const found = contentRect(canvas);
    if (!found) return;
    const ratio = canvas.width / Math.max(1, view.vp.width);
    const css = { x: found.x / ratio, y: found.y / ratio, w: found.w / ratio, h: found.h / ratio };
    const base = rectOf(view.vp, baseBox(view.boxes));
    margins = saneMargins(view, marginsBetween(css, base, view.scale));
    syncMarginFields();
    syncSizeFields();
    draw();
  }

  // --- open the window ---------------------------------------------------------
  rangePages = range.pages();
  const first = options.pageId ? pages.findIndex((p) => p.id === options.pageId) + 1 : 1;
  shown = rangePages.includes(first) ? first : (rangePages[0] ?? 1);
  unitSelect.value = unit;

  const choice = await modal({
    title: t('Set Page Dimensions'),
    body,
    size: 'lg',
    remember: 'crop',
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Apply'), value: 'ok', primary: true },
    ],
    // a range that picks out no page has nothing to apply to
    validate: () => rangePages.length > 0,
    onOpen: () => onRangeChanged(),
  });
  if (choice !== 'ok' || !rangePages.length) return;

  // --- and what it does --------------------------------------------------------
  /** A page's viewport at scale 1, where a margin in points is a margin in pixels. */
  async function exactView(ref: PageRef): Promise<PageView> {
    const boxes = await boxesNow(ref);
    const source = doc.sources.get(ref.src)!;
    const page = await source.pdf.getPage(ref.index + 1);
    const rotation = doc.displayRotation(ref);
    return { ref, page, vp: pageViewport(page, 1, rotation, boxes.media), scale: 1, boxes };
  }

  /** A page cropped to its own content, for Remove White Margins across a range. */
  async function whiteBoxFor(page: PageView): Promise<Box> {
    const scale = 1.5;
    const vp = pageViewport(page.page, scale, doc.displayRotation(page.ref), page.boxes.media);
    const picture = document.createElement('canvas');
    picture.width = Math.max(1, Math.round(vp.width));
    picture.height = Math.max(1, Math.round(vp.height));
    const ctx = picture.getContext('2d', { alpha: false })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, picture.width, picture.height);
    await page.page.render({ canvas: picture, canvasContext: ctx, viewport: vp }).promise;
    const found = contentRect(picture);
    if (!found) return boxFor(page);
    const box = boxOf(vp, found);
    return box.w > MIN_SIDE && box.h > MIN_SIDE ? box : boxFor(page);
  }

  const entries: { pageId: string; box: Box | null }[] = [];
  for (const n of rangePages) {
    const page = await exactView(pages[n - 1]);
    const box = removeWhite ? await whiteBoxFor(page) : boxFor(page);
    // a page cropped to the box it already has needs no crop of its own, and
    // that is also how Reset gives a page its original size back
    const same = Math.abs(box.x - page.boxes.crop.x) < 0.5 && Math.abs(box.y - page.boxes.crop.y) < 0.5
      && Math.abs(box.w - page.boxes.crop.w) < 0.5 && Math.abs(box.h - page.boxes.crop.h) < 0.5;
    entries.push({ pageId: page.ref.id, box: same ? null : box });
  }
  doc.setCrops(entries);

  const cropped = entries.filter((e) => e.box).length;
  if (cropped) toast(t('Cropped {count, plural, one {# page} other {# pages}}. Ctrl+Z undoes it.', { count: cropped }), 'success');
  else toast(t('The pages are back to their original size.'), 'success');
}
