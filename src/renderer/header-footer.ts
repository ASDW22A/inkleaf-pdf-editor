// SPDX-License-Identifier: GPL-3.0-or-later
// The Header and Footer window, laid out the way Foxit's "Add Header and
// Footer" is: six slots across the top and bottom of the page, a saved
// template to start from, one type and one margin for all six, a page range,
// and a preview that pages through the document so every slot can be seen
// where it will land.
//
// Page numbers and Bates numbers are not windows of their own here. They are
// macros inserted into a slot, each with its own small settings dialog, as in
// Foxit.

import { parseNumber, parseWhole } from '../shared/digits';
import { msg, pageNum, t } from '../shared/i18n';
import { allFamilies, getFamily } from './custom-fonts';
import { batesNumber, decorMarks, formatNumber, hfDate, hfPages, hfPlacements, type HfPlacement } from './decor';
import type { EditorDoc } from './document';
import { cssFamily } from './fonts';
import { pageRange } from './page-range';
import type { PageRangeChoice, PageRangeValue } from '../shared/page-range';
import type { HfRange } from './types';
import { pageViewport } from './pdf';
import { drawAnnots, type Transform } from './render';
import type { FontFamily, HeaderFooter, HfBates, HfDateFormat, NumberFormat, TextAlign } from './types';
import { h, icon, modal, toast } from './ui';
import { logCaught } from './debug-log';

/** Points to millimetres, for the margin fields. */
const PT_TO_MM = 25.4 / 72;

/**
 * Wraps a run of Latin or numeric text in bidi isolates, so a number stays a
 * number inside an Arabic sentence instead of jumping to the other side of
 * its label.
 */
const iso = (text: string) => `\u2068${text}\u2069`;
const MM_TO_PT = 72 / 25.4;

const TEMPLATES_KEY = 'inkleaf.hf.templates';

interface HfTemplate {
  name: string;
  hf: HeaderFooter;
}

/** A blank header and footer: no text, 12.7 mm margins, western page numbers. */
function blank(total: number): HeaderFooter {
  return {
    header: ['', '', ''],
    footer: ['', '', ''],
    font: { font: 'sans', size: 9, color: '#444444', bold: false, italic: false },
    margin: { top: 36, bottom: 36, left: 36, right: 36 },
    numbers: { format: 'western', start: 1 },
    bates: null,
    date: { format: 'locale' },
    range: { mode: 'all', from: 1, to: Math.max(1, total), reverse: false },
  };
}

/** The settings the window opens with: what the document has, or a blank set. */
function startingHf(doc: EditorDoc, total: number): HeaderFooter {
  const decor = doc.decor;
  if (decor.hf) return structuredClone(decor.hf);
  const base = blank(total);
  // a header or footer set in the older Watermark & numbers window carries over
  if (decor.header) {
    base.header = [decor.header.left, decor.header.center, decor.header.right];
    base.font.size = decor.header.size;
  }
  if (decor.footer) {
    base.footer = [decor.footer.left, decor.footer.center, decor.footer.right];
    base.font.size = decor.footer.size;
  }
  return base;
}

function readTemplates(): HfTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    const list = raw ? (JSON.parse(raw) as HfTemplate[]) : [];
    return Array.isArray(list) ? list.filter((item) => item && typeof item.name === 'string' && item.hf) : [];
  } catch (err) {
    logCaught('header-footer.ts readTemplates', err);
    return [];
  }
}

function writeTemplates(list: HfTemplate[]) {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list));
  } catch (err) {
    logCaught('header-footer.ts writeTemplates', err);
    /* just not remembered */
  }
}

const FORMATS: [NumberFormat, string][] = [
  ['western', '1, 2, 3'],
  ['arabic-indic', '١, ٢, ٣'],
  ['roman-lower', 'i, ii, iii'],
  ['roman-upper', 'I, II, III'],
  ['letters-lower', 'a, b, c'],
  ['letters-upper', 'A, B, C'],
];

const MACROS: [string, string, string][] = [
  ['page', msg('Page number'), '{page}'],
  ['total', msg('Total pages'), '{total}'],
  ['file', msg('File name'), '{file}'],
  ['date', msg('Date'), '{date}'],
  ['bates', msg('Bates number'), '{bates}'],
];

/**
 * Opens the Header and Footer window for `doc`. `current` is the page on
 * screen, where the preview starts.
 */
export async function headerFooterDialog(doc: EditorDoc, current = 0): Promise<void> {
  const total = doc.pages.length;
  const draft = startingHf(doc, total);
  let templates = readTemplates();
  let templateName = '';

  // --- the six slots -------------------------------------------------------

  const slots: Record<string, HTMLInputElement> = {};
  let active: HTMLInputElement | null = null;
  const slot = (where: 'header' | 'footer', align: TextAlign, index: number) => {
    const input = h('input', {
      class: 'field-input hf-slot',
      type: 'text',
      dir: 'auto',
      spellcheck: 'false',
      value: draft[where][index],
      'aria-label': `${where === 'header' ? t('Header') : t('Footer')}, ${align === 'left' ? t('Left') : align === 'center' ? t('Centre') : t('Right')}`,
    }) as HTMLInputElement;
    input.addEventListener('focus', () => (active = input));
    input.addEventListener('input', () => {
      draft[where][index] = input.value;
      redraw();
    });
    slots[`${where}-${align}`] = input;
    return input;
  };

  // the row of three boxes keeps the page's own order in every language: the
  // left box sits on the left, because that is where its text lands
  // a label above each box: a placeholder disappears the moment a field has
  // text, and a row with one field filled then reads as a different shape
  const slotRow = (where: 'header' | 'footer') => {
    const label = (align: TextAlign) => h('span', { class: 'hf-slot-label' },
      align === 'left' ? t('Left') : align === 'center' ? t('Centre') : t('Right'));
    return h('div', { class: 'hf-slots', dir: 'ltr' },
      h('label', { class: 'hf-slot-field' }, label('left'), slot(where, 'left', 0)),
      h('label', { class: 'hf-slot-field' }, label('center'), slot(where, 'center', 1)),
      h('label', { class: 'hf-slot-field' }, label('right'), slot(where, 'right', 2)));
  };

  // --- the macros ----------------------------------------------------------

  const macroMenu = h('select', { class: 'field-input hf-macro', 'aria-label': t('Macro') },
    ...MACROS.map(([key, label]) => new Option(t(label), key))) as HTMLSelectElement;
  const insertMacro = async () => {
    const key = macroMenu.value;
    const target = active ?? slots['header-left'];
    if (key === 'bates' && !draft.bates) {
      const bates = await batesDialog(draft.bates ?? { digits: 6, start: 1, increment: 1, prefix: '', suffix: '', rotate: 0 }, total);
      if (!bates) return;
      draft.bates = bates;
    }
    const token = MACROS.find(([k]) => k === key)?.[2] ?? '';
    const at = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? at;
    target.value = `${target.value.slice(0, at)}${token}${target.value.slice(end)}`;
    target.focus();
    target.setSelectionRange(at + token.length, at + token.length);
    const [where, align] = (Object.keys(slots).find((k) => slots[k] === target) ?? 'header-left').split('-');
    const index = align === 'left' ? 0 : align === 'center' ? 1 : 2;
    draft[where as 'header' | 'footer'][index] = target.value;
    redraw();
  };
  const insertButton = h('button', { class: 'btn hf-insert', type: 'button', onclick: () => void insertMacro() }, t('Insert'));

  // --- page-number format --------------------------------------------------

  const numberSettings = h('button', { class: 'btn small', type: 'button' }, t('Page number format…'));
  numberSettings.addEventListener('click', () => void (async () => {
    const next = await numberFormatDialog(draft, total);
    if (next) {
      draft.numbers = next;
      redraw();
    }
  })());

  const dateSettings = h('button', { class: 'btn small', type: 'button' }, t('Date format…'));
  dateSettings.addEventListener('click', () => void (async () => {
    const next = await dateFormatDialog(draft);
    if (next) {
      draft.date = next;
      if (!hasDateMacro()) insertMacroToken('{date}');
      redraw();
    }
  })());

  const batesSettings = h('button', { class: 'btn small', type: 'button' }, t('Bates number…'));
  batesSettings.addEventListener('click', () => void (async () => {
    const next = await batesDialog(draft.bates ?? { digits: 6, start: 1, increment: 1, prefix: '', suffix: '', rotate: 0 }, total);
    if (next) {
      draft.bates = next;
      if (!hasBatesMacro()) insertBatesMacro();
      redraw();
    }
  })());

  const hasBatesMacro = () =>
    [...draft.header, ...draft.footer].some((text) => /\{bates\}/i.test(text));

  const hasDateMacro = () =>
    [...draft.header, ...draft.footer].some((text) => /\{date\}/i.test(text));

  /** Puts a token in the focused slot, so a settings button is a complete path. */
  function insertMacroToken(token: string) {
    const target = active ?? slots['header-right'];
    const at = target.selectionStart ?? target.value.length;
    target.value = `${target.value.slice(0, at)}${token}${target.value.slice(at)}`;
    const [where, align] = (Object.keys(slots).find((k) => slots[k] === target) ?? 'header-right').split('-');
    draft[where as 'header' | 'footer'][align === 'left' ? 0 : align === 'center' ? 1 : 2] = target.value;
    target.focus();
  }

  function insertBatesMacro() {
    insertMacroToken('{bates}');
  }

  // --- type ---------------------------------------------------------------

  const fontSelect = h('select', { class: 'field-input hf-font', 'aria-label': t('Font') },
    ...standardFontOptions(), ...familyOptions()) as HTMLSelectElement;
  fontSelect.value = draft.font.family ? `family:${draft.font.family}` : `font:${draft.font.font}`;
  fontSelect.addEventListener('change', () => {
    const [kind, key] = fontSelect.value.split(':');
    if (kind === 'family') {
      draft.font.family = key;
    } else {
      draft.font.family = undefined;
      draft.font.font = key as FontFamily;
    }
    redraw();
  });

  const sizeField = h('input', {
    class: 'field-input hf-size', type: 'text', inputmode: 'decimal', dir: 'ltr', value: String(draft.font.size),
    'aria-label': t('Size (pt)'),
  }) as HTMLInputElement;
  sizeField.addEventListener('input', () => {
    const value = parseNumber(sizeField.value);
    if (value !== null && value >= 4 && value <= 96) {
      draft.font.size = value;
      redraw();
    }
  });
  sizeField.addEventListener('change', () => {
    draft.font.size = parseWhole(sizeField.value, draft.font.size, 4, 96);
    sizeField.value = String(draft.font.size);
    redraw();
  });

  const colour = h('input', { class: 'hf-colour', type: 'color', value: draft.font.color, 'aria-label': t('Colour') }) as HTMLInputElement;
  colour.addEventListener('input', () => {
    draft.font.color = colour.value;
    redraw();
  });

  const styleButton = (label: string, kind: 'bold' | 'italic') => {
    const button = h('button', {
      class: 'btn small hf-style', type: 'button', 'aria-pressed': String(draft.font[kind]), title: label,
    }, kind === 'bold' ? h('b', {}, 'B') : h('i', {}, 'I'));
    button.addEventListener('click', () => {
      draft.font[kind] = !draft.font[kind];
      button.setAttribute('aria-pressed', String(draft.font[kind]));
      redraw();
    });
    return button;
  };

  // --- margins ------------------------------------------------------------

  const marginField = (which: 'top' | 'bottom' | 'left' | 'right', label: string) => {
    const input = h('input', {
      class: 'field-input hf-margin', type: 'text', inputmode: 'decimal', dir: 'ltr',
      value: mm(draft.margin[which]), 'aria-label': label,
    }) as HTMLInputElement;
    const read = () => {
      const value = parseNumber(input.value);
      if (value === null || value < 0 || value > 200) return;
      draft.margin[which] = value * MM_TO_PT;
      redraw();
    };
    input.addEventListener('input', read);
    input.addEventListener('change', () => {
      draft.margin[which] = Math.max(0, Math.min(200, parseNumber(input.value) ?? draft.margin[which] * PT_TO_MM)) * MM_TO_PT;
      input.value = mm(draft.margin[which]);
      redraw();
    });
    return input;
  };

  // --- the page range -----------------------------------------------------

  // the shared page-range control, the same one the print and watermark
  // windows use: the window's own HfRange is the shape that gets saved
  const toChoice = (r: HfRange): PageRangeChoice => r.mode === 'current'
    ? { mode: 'current', text: '', subset: 'all', reverse: false }
    : r.mode === 'odd' || r.mode === 'even'
      ? { mode: 'range', text: `1-${total}`, subset: r.mode, reverse: false }
      : r.mode === 'range'
        ? { mode: 'range', text: `${r.from}-${r.to}`, subset: 'all', reverse: false }
        : { mode: 'all', text: '', subset: 'all', reverse: false };
  const toRange = (v: PageRangeValue): HfRange => v.mode === 'current'
    ? { mode: 'current', from: 1, to: 1, reverse: false }
    : v.mode === 'range' && v.subset === 'odd' ? { mode: 'odd', from: 1, to: total, reverse: false }
      : v.mode === 'range' && v.subset === 'even' ? { mode: 'even', from: 1, to: total, reverse: false }
        : v.mode === 'range'
          ? { mode: 'range', from: v.pages[0] !== undefined ? v.pages[0] + 1 : 1, to: v.pages.length ? v.pages[v.pages.length - 1] + 1 : total, reverse: v.reverse }
          : { mode: 'all', from: 1, to: total, reverse: false };
  const range = pageRange({
    pageCount: total,
    current,
    value: toChoice(draft.range),
    onChange: () => {
      draft.range = toRange(range.value());
      redraw();
    },
  });

  // --- the preview --------------------------------------------------------

  const canvas = h('canvas', { class: 'hf-page' }) as HTMLCanvasElement;
  const overlay = h('div', { class: 'hf-overlay' });
  const guide = h('div', { class: 'hf-guide' });
  const sheet = h('div', { class: 'hf-sheet' }, canvas, overlay, guide);
  const stage = h('div', { class: 'hf-stage' }, sheet);
  const counter = h('span', { class: 'hf-counter' });
  const slider = h('input', { class: 'hf-slider', type: 'range', min: '1', max: String(Math.max(1, total)), value: String(Math.max(0, Math.min(total - 1, current)) + 1), 'aria-label': t('Page') }) as HTMLInputElement;
  const previous = h('button', { class: 'btn small hf-prev', type: 'button', 'aria-label': t('Previous page'), title: t('Previous page') }, icon('chevron-left'));
  const next = h('button', { class: 'btn small hf-next', type: 'button', 'aria-label': t('Next page'), title: t('Next page') }, icon('chevron-right'));
  const note = h('p', { class: 'field-hint hf-note' }, '');
  // fit the panel, or the page at a size its text can be read at
  const zoomSelect = h('select', { class: 'field-input hf-zoom', 'aria-label': t('Zoom') },
    new Option(t('Fit'), 'fit'),
    new Option(iso('100%'), '1'),
    new Option(iso('150%'), '1.5'),
    new Option(iso('200%'), '2')) as HTMLSelectElement;
  // 150% by default: at Fit a 9 pt slot line is 8 px on the screen, which
  // shows where it lands but not what it says
  zoomSelect.value = 'fit';
  let zoom: number | null = null;
  zoomSelect.addEventListener('change', () => {
    zoom = zoomSelect.value === 'fit' ? null : Number(zoomSelect.value);
    void drawPage();
  });
  const pager = h('div', { class: 'hf-pager' }, previous, slider, next, counter, zoomSelect);

  let shown = Math.max(0, Math.min(total - 1, current));
  const firstPage = doc.pages[Math.min(shown, Math.max(0, total - 1))];
  let pageSize = firstPage ? doc.displaySize(firstPage) : { width: 595.28, height: 841.89 };
  let drawing = 0;

  slider.addEventListener('input', () => {
    shown = Number(slider.value) - 1;
    void drawPage();
  });
  previous.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  function step(by: number) {
    shown = Math.max(0, Math.min(total - 1, shown + by));
    slider.value = String(shown + 1);
    void drawPage();
  }

  /**
   * Draws the page the way the document draws it: the page itself straight
   * from its own PDF, with the marks on it, then the six slots over the top.
   * Nothing here re-renders the document's text, so Arabic keeps its shaping
   * and its order.
   */
  async function drawPage() {
    const run = ++drawing;
    counter.textContent = t('Page {n} of {total}', { n: pageNum(shown + 1), total: pageNum(total) });
    const ref = doc.pages[shown];
    if (!ref) return;
    const source = doc.sources.get(ref.src);
    if (!source) {
      note.textContent = t('This page can’t be shown, but the header and footer will still be added.');
      return;
    }
    const page = await source.pdf.getPage(ref.index + 1);
    if (run !== drawing) return;
    const display = doc.displaySize(ref);
    pageSize = { width: display.width, height: display.height };
    // the stage's padding and, once the page is taller than the panel, its scrollbar
    const fit = Math.max(220, Math.round((stage.clientWidth || 380) - 26));
    const width = zoom === null ? fit : Math.round(display.width * zoom);
    // drawn at twice the size it is shown at: a page squeezed into the panel
    // loses the thin strokes Arabic is written with
    const ratio = Math.max(2, window.devicePixelRatio || 1);
    const viewport = pageViewport(page, (width / display.width) * ratio, doc.displayRotation(ref), ref.crop, ref.resize);
    // drawn off the page first and copied in, so nothing about how the canvas
    // is being shown can reach the drawing
    const picture = document.createElement('canvas');
    picture.width = Math.floor(viewport.width);
    picture.height = Math.floor(viewport.height);
    const paint = picture.getContext('2d', { alpha: false });
    if (!paint) return;
    paint.fillStyle = '#ffffff';
    paint.fillRect(0, 0, picture.width, picture.height);
    await page.render({ canvas: picture, canvasContext: paint, viewport }).promise;
    if (run !== drawing) return;
    // the marks already on the page, drawn by the same code the viewer uses;
    // the six slots are drawn over them below, from the settings being edited
    drawAnnots(paint, viewport.transform as Transform,
      [...decorMarks(doc, ref, { hf: false }).front, ...doc.annots(ref.id)], doc.images);
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.style.width = `${Math.round(picture.width / ratio)}px`;
    canvas.getContext('2d', { alpha: false })?.drawImage(picture, 0, 0);
    note.textContent = '';
    paintOverlay();
  }

  /** Draws the six slots over the page, at the size the page is shown. */
  function paintOverlay() {
    const width = canvas.getBoundingClientRect().width || stage.clientWidth || 360;
    const scale = width / pageSize.width;
    const shownOnPage = hfPlacements(draft, pageSize, shown, total, doc.name);
    overlay.replaceChildren(...shownOnPage.map((placement) => overlayLine(placement, scale)));
    overlay.hidden = !previewOn.checked;
    // the margins, so it's plain which line each slot sits on
    guide.hidden = !previewOn.checked;
    guide.style.inset = `${draft.margin.top * scale}px ${draft.margin.right * scale}px ${draft.margin.bottom * scale}px ${draft.margin.left * scale}px`;
  }

  function overlayLine(placement: HfPlacement, scale: number) {
    const px = placement.size * scale;
    const shiftX = placement.align === 'center' ? ' translateX(-50%)' : placement.align === 'right' ? ' translateX(-100%)' : '';
    const shiftY = placement.valign === 'bottom' ? ' translateY(-100%)' : '';
    const turn = placement.turn ? ` rotate(${-placement.turn}deg)` : '';
    const style = [
      `left:${placement.x * scale}px`,
      `top:${placement.y * scale}px`,
      `transform:${shiftX}${shiftY}${turn}`.replace('transform:', 'transform: '),
      `font-size:${px}px`,
      `font-family:${fontStack(placement)}`,
      `color:${placement.color}`,
      `font-weight:${placement.bold ? 700 : 400}`,
      `font-style:${placement.italic ? 'italic' : 'normal'}`,
    ].join(';');
    return h('div', { class: 'hf-line', style, dir: 'auto', 'data-slot': placement.slot }, placement.text);
  }

  /** The CSS font stack a placement is drawn in, matching the PDF's own fallback order. */
  function fontStack(placement: HfPlacement): string {
    const family = placement.family ? getFamily(placement.family) : undefined;
    return `${family ? `"${family.css}", ` : ''}${cssFamily(placement.font)}`;
  }

  function redraw() {
    paintOverlay();
    if (!previewOn.checked) return;
    // the counter and the pager stay right whatever else changed
    counter.textContent = t('Page {n} of {total}', { n: pageNum(shown + 1), total: pageNum(total) });
  }

  const previewOn = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  previewOn.addEventListener('change', () => {
    panel.hidden = !previewOn.checked;
    if (previewOn.checked) void drawPage();
  });

  const panel = h('div', { class: 'hf-preview' },
    h('div', { class: 'hf-preview-head' }, h('span', {}, t('Preview')), note),
    stage, pager);

  // --- templates -----------------------------------------------------------

  const templateSelect = h('select', { class: 'field-input hf-template', 'aria-label': t('Select template') }) as HTMLSelectElement;
  const refreshTemplates = () => {
    templateSelect.replaceChildren(
      new Option(t('No template'), ''),
      ...templates.map((item) => new Option(item.name, item.name)),
    );
    templateSelect.value = templateName;
  };
  refreshTemplates();
  templateSelect.addEventListener('change', () => {
    templateName = templateSelect.value;
    const found = templates.find((item) => item.name === templateName);
    if (!found) return;
    const next = structuredClone(found.hf);
    draft.header = next.header;
    draft.footer = next.footer;
    draft.font = next.font;
    draft.margin = next.margin;
    draft.numbers = next.numbers;
    draft.bates = next.bates;
    draft.date = next.date;
    draft.range = next.range;
    show();
  });

  const saveTemplate = h('button', { class: 'btn small hf-template-save', type: 'button' }, t('Save template…'));
  saveTemplate.addEventListener('click', () => void (async () => {
    const name = await askName(templateName);
    if (!name) return;
    templates = [...templates.filter((item) => item.name !== name), { name, hf: structuredClone(draft) }];
    templateName = name;
    writeTemplates(templates);
    refreshTemplates();
    toast(t('Saved the template “{name}”.', { name }), 'success');
  })());

  const deleteTemplate = h('button', { class: 'btn small hf-template-delete', type: 'button', title: t('Delete template'), 'aria-label': t('Delete template') }, icon('trash-2'));
  deleteTemplate.addEventListener('click', () => {
    if (!templateName) return;
    const name = templateName;
    templates = templates.filter((item) => item.name !== name);
    templateName = '';
    writeTemplates(templates);
    refreshTemplates();
    toast(t('Deleted the template “{name}”.', { name }), 'info');
  });

  const importButton = h('button', { class: 'btn small', type: 'button', title: t('Import templates'), 'aria-label': t('Import templates') }, icon('upload'));
  const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true }) as HTMLInputElement;
  importButton.addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => void (async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as HfTemplate[] | { templates?: HfTemplate[] };
      const list = Array.isArray(parsed) ? parsed : parsed.templates ?? [];
      const good = list.filter((item) => item && typeof item.name === 'string' && item.hf);
      if (!good.length) throw new Error('nothing to import');
      templates = [...templates.filter((item) => !good.some((g) => g.name === item.name)), ...good];
      writeTemplates(templates);
      refreshTemplates();
      toast(t('{count, plural, one {Imported # template.} other {Imported # templates.}}', { count: good.length }), 'success');
    } catch {
      toast(t('That file doesn’t hold any header and footer templates.'), 'error');
    } finally {
      importInput.value = '';
    }
  })());

  const exportButton = h('button', { class: 'btn small', type: 'button', title: t('Export templates'), 'aria-label': t('Export templates') }, icon('download'));
  exportButton.addEventListener('click', () => void (async () => {
    if (!templates.length) return toast(t('There are no templates to export yet.'), 'info');
    const json = JSON.stringify({ version: 1, templates }, null, 1);
    const path = await window.inkleaf.saveAs(new TextEncoder().encode(json), 'Header and footer templates.json');
    if (path) toast(t('Exported the templates.'), 'success');
  })());

  // --- the window ----------------------------------------------------------

  const show = () => {
    for (const [key, input] of Object.entries(slots)) {
      const [where, align] = key.split('-');
      input.value = draft[where as 'header' | 'footer'][align === 'left' ? 0 : align === 'center' ? 1 : 2];
    }
    fontSelect.value = draft.font.family ? `family:${draft.font.family}` : `font:${draft.font.font}`;
    sizeField.value = String(draft.font.size);
    colour.value = draft.font.color;
    for (const button of styleButtons) button.setAttribute('aria-pressed', String(draft.font[button.dataset.kind as 'bold' | 'italic']));
    for (const [which, input] of Object.entries(margins)) input.value = mm(draft.margin[which as 'top']);
    redraw();
  };
  const styleButtons = [styleButton(t('Bold'), 'bold'), styleButton(t('Italic'), 'italic')];
  styleButtons[0].dataset.kind = 'bold';
  styleButtons[1].dataset.kind = 'italic';
  const margins = {
    top: marginField('top', t('Top margin')),
    bottom: marginField('bottom', t('Bottom margin')),
    left: marginField('left', t('Left margin')),
    right: marginField('right', t('Right margin')),
  };

  const body = h('div', { class: 'hf-window' },
    h('div', { class: 'hf-toolbar' },
      h('label', { class: 'hf-toolbar-label' }, h('span', {}, t('Select template')), templateSelect),
      saveTemplate, deleteTemplate, importButton, exportButton, importInput),
    h('div', { class: 'hf-body' },
      h('div', { class: 'hf-controls' },
        h('fieldset', { class: 'hf-group' },
          h('legend', {}, t('Header')),
          slotRow('header')),
        h('fieldset', { class: 'hf-group' },
          h('legend', {}, t('Footer')),
          slotRow('footer')),
        h('div', { class: 'hf-row' },
          h('label', { class: 'hf-inline' }, h('span', {}, t('Macro')), macroMenu),
          insertButton),
        h('div', { class: 'hf-row hf-row-wrap' }, numberSettings, dateSettings, batesSettings),
        h('fieldset', { class: 'hf-group' },
          h('legend', {}, t('Type')),
          h('div', { class: 'hf-row' },
            fontSelect, sizeField,
            h('span', { class: 'hf-colour-wrap' }, colour),
            ...styleButtons)),
        h('fieldset', { class: 'hf-group' },
          h('legend', {}, t('Margin')),
          h('div', { class: 'hf-margins' },
            labelled(t('Top'), margins.top),
            labelled(t('Bottom'), margins.bottom),
            labelled(t('Left'), margins.left),
            labelled(t('Right'), margins.right),
            h('span', { class: 'hf-unit' }, t('mm')))),
        h('fieldset', { class: 'hf-group' },
          h('legend', {}, t('Page range')),
          range.el),
        h('label', { class: 'check' }, previewOn, ` ${t('Show preview')}`),
      ),
      panel),
    h('p', { class: 'field-hint hf-hint' },
      t('In a slot, {page}, {total}, {date}, {file} and {bates} are filled in for each page. Everything here is saved into the file.')),
  );

  // the preview is drawn once the window is on screen, so the page has a width
  const prepare = () => drawPage();

  const choice = await modal({
    title: t('Add Header and Footer'),
    body,
    size: 'xl',
    remember: 'header-footer',
    buttons: [
      { label: t('Remove'), value: 'remove', danger: true },
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Apply'), value: 'ok', primary: true },
    ],
    onOpen: () => {
      slots['header-left'].focus();
      void prepare();
    },
  });

  if (choice === 'remove') {
    doc.setDecor({ ...doc.decor, hf: null, header: null, footer: null });
    return;
  }
  if (choice !== 'ok') return;
  // "current page" is the page the preview was on: a range of one, so what is
  // stored says exactly which pages the header and footer goes on
  const picked = toRange(range.value());
  draft.range = picked.mode === 'current'
    ? { mode: 'range', from: shown + 1, to: shown + 1, reverse: false }
    : picked;
  doc.setDecor({ ...doc.decor, hf: draft, header: null, footer: null });
}

/** A field with its label above it. */
function labelled(label: string, input: HTMLElement) {
  return h('label', { class: 'hf-labelled' }, h('span', {}, label), input);
}

/** Millimetres with one decimal, for the margin fields. */
function mm(points: number): string {
  return String(Math.round(points * PT_TO_MM * 10) / 10);
}

function standardFontOptions(): HTMLOptionElement[] {
  return [
    new Option(t('Sans serif'), 'font:sans'),
    new Option(t('Serif'), 'font:serif'),
    new Option(t('Monospace'), 'font:mono'),
  ];
}

function familyOptions(): HTMLOptionElement[] {
  return allFamilies().map((family) => new Option(family.name, `family:${family.key}`));
}

/** Asks for a template name, and returns it, or '' if the window was closed. */
function askName(initial: string): Promise<string> {
  const input = h('input', { class: 'field-input', type: 'text', dir: 'auto', value: initial, placeholder: t('Template name') }) as HTMLInputElement;
  const error = h('p', { class: 'field-error' });
  return modal({
    title: t('Save template'),
    body: h('div', {}, h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Name')), input), error),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Save'), value: 'ok', primary: true }],
    validate: (value) => {
      if (value !== 'ok') return true;
      const name = input.value.trim();
      error.textContent = name ? '' : t('Give the template a name.');
      return !!name;
    },
  }).then((value) => (value === 'ok' ? input.value.trim() : ''));
}

/** The page-number macro's own settings: how the number is written, and where it starts. */
function numberFormatDialog(draft: HeaderFooter, total: number): Promise<HeaderFooter['numbers'] | null> {
  const format = h('select', { class: 'field-input', 'aria-label': t('Format') },
    // the sample digits stay a left-to-right run, or "1, 2, 3" reads "3, 2, 1" in Arabic
    ...FORMATS.map(([value, label]) => new Option(iso(label), value))) as HTMLSelectElement;
  format.value = draft.numbers.format;
  const start = h('input', { class: 'field-input', type: 'text', inputmode: 'numeric', dir: 'ltr', value: String(draft.numbers.start) }) as HTMLInputElement;
  const sample = h('p', { class: 'hf-sample' });
  const show = () => {
    const first = parseWhole(start.value, draft.numbers.start, 0, 999999);
    const last = first + Math.max(1, hfPages(draft.range, total).length) - 1;
    sample.textContent = t('First page: {first}. Last page: {last}.', {
      first: iso(formatNumber(first, format.value as NumberFormat)),
      last: iso(formatNumber(last, format.value as NumberFormat)),
    });
  };
  format.addEventListener('change', show);
  start.addEventListener('input', show);
  show();
  return modal({
    title: t('Page number format'),
    body: h('div', {},
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Format')), format),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Start at')), start),
      sample),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('OK'), value: 'ok', primary: true }],
  }).then((value) => (value === 'ok'
    ? { format: format.value as NumberFormat, start: parseWhole(start.value, draft.numbers.start, 0, 999999) }
    : null));
}

/** The Bates-number macro's own settings. */
function batesDialog(current: HfBates, total: number): Promise<HfBates | null> {
  const digits = h('input', { class: 'field-input', type: 'text', inputmode: 'numeric', dir: 'ltr', value: String(current.digits) }) as HTMLInputElement;
  const start = h('input', { class: 'field-input', type: 'text', inputmode: 'numeric', dir: 'ltr', value: String(current.start) }) as HTMLInputElement;
  const increment = h('input', { class: 'field-input', type: 'text', inputmode: 'numeric', dir: 'ltr', value: String(current.increment) }) as HTMLInputElement;
  const prefix = h('input', { class: 'field-input', type: 'text', dir: 'auto', value: current.prefix }) as HTMLInputElement;
  const suffix = h('input', { class: 'field-input', type: 'text', dir: 'auto', value: current.suffix }) as HTMLInputElement;
  const rotate = h('input', { class: 'field-input', type: 'text', inputmode: 'numeric', dir: 'ltr', value: String(current.rotate) }) as HTMLInputElement;
  const sample = h('p', { class: 'hf-sample' });
  const read = (): HfBates => ({
    digits: parseWhole(digits.value, current.digits, 1, 20),
    start: parseWhole(start.value, current.start, -999999, 999999),
    increment: parseWhole(increment.value, current.increment, -999, 999),
    prefix: prefix.value,
    suffix: suffix.value,
    rotate: parseWhole(rotate.value, current.rotate, -180, 180),
  });
  const show = () => {
    const bates = read();
    const first = batesNumber(bates, 0);
    const last = batesNumber(bates, Math.max(0, total - 1));
    sample.textContent = t('First page: {first}. Last page: {last}.', { first: iso(first), last: iso(last) });
  };
  for (const input of [digits, start, increment, prefix, suffix, rotate]) input.addEventListener('input', show);
  show();
  return modal({
    title: t('Bates number'),
    body: h('div', { class: 'grid-2' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Digits')), digits),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Start number')), start),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Increment')), increment),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Rotate (degrees)')), rotate),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Prefix')), prefix),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Suffix')), suffix),
      h('p', { class: 'hf-sample grid-2-wide' }, sample.textContent)),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('OK'), value: 'ok', primary: true }],
  }).then((value) => (value === 'ok' ? read() : null));
}

/** The date macro's own settings: how a {date} is written. */
function dateFormatDialog(draft: HeaderFooter): Promise<HeaderFooter['date'] | null> {
  const options: [HfDateFormat, string][] = [
    ['locale', t('As the app writes dates')],
    ['short', t('Numbers only (18/12/2026)')],
    ['long', t('Month in words (18 December 2026)')],
    ['iso', t('Year first (2026-12-18)')],
  ];
  let chosen: HfDateFormat = draft.date?.format ?? 'locale';
  const sample = h('p', { class: 'hf-sample' });
  const show = () => (sample.textContent = hfDate(new Date(), chosen));
  const list = h('div', { class: 'hf-choice-list' }, ...options.map(([value, label]) => {
    const input = h('input', { type: 'radio', name: 'hf-date-format', value, checked: value === chosen }) as HTMLInputElement;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      chosen = value;
      show();
    });
    return h('label', { class: 'hf-choice' }, input, h('span', {}, label));
  }));
  show();
  return modal({
    title: t('Date format'),
    body: h('div', {}, list, sample),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('OK'), value: 'ok', primary: true }],
  }).then((value) => (value === 'ok' ? { format: chosen } : null));
}
