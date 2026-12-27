// SPDX-License-Identifier: GPL-3.0-or-later
// Printing. The document is saved to memory first (so every mark, form
// value, crop and watermark is exactly as it will be in the file), each page
// is drawn as a sharp picture, and Inkleaf shows those pictures as a preview,
// with a choice of which pages to print and how: the scale, pages per sheet,
// booklets, margins, paper and orientation (print-layout.ts), and saving
// toner. The preview follows every change. Then the system print dialog takes
// it from there (on Windows that dialog has no preview of its own).

import { currentLocale, isRtl, t } from '../shared/i18n';
import { countText, parseNumber, parseWhole } from '../shared/digits';
import type { EditorDoc } from './document';
import { pageRange } from './page-range';
import { loadPdf, type PDFDocumentProxy } from './pdf';
import {
  DEFAULT_SETTINGS, PAPER_MM, drawSheet, isPlain, localPaper, planSheets, rememberSettings, rememberedSettings,
  clampGrid, rememberPrinter, rememberZoom, rememberedPrinter, rememberedZoom, scaleFor as pageScale,
  scaledPages, usesInches, type PagePicture, type PrintSettings, type SheetPlan,
} from './print-layout';
import { logCaught } from './debug-log';
import { rememberedToner, rememberToner, tonerPicture, type TonerMode } from './toner';
import { printerStates, type PrinterState } from '../shared/printer-state';
import { choiceList, h, icon, modal, type ModalHandle } from './ui';
import { flipPicture, setFlipPictureMode } from './print-flip-art';

/** How a page number is written in this window: one place, so the counter,
 * the progress line and the page field never disagree, and so changing the
 * digits for counters later is one line here. */
const pageText = (n: number) => countText(n, currentLocale());

/** A number as this window writes numbers: ١ where an English window shows 1. */
const shownNumber = (n: number) => countText(n, currentLocale());

/** The number a field holds, typed in the window's own digits or in Western ones. */
const numberIn = (el: HTMLInputElement, fallback: number) => parseNumber(el.value) ?? fallback;

/**
 * A failure as the window can say it. A message that came back through the
 * bridge carries the bridge's own wrapper around the cause, and the wrapper is
 * not what went wrong.
 */
const causeOf = (message: string) => message.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '');

/**
 * The arrows on a number field step it the way a number box did: one step up or
 * down, never below its floor or above its ceiling, and written in the window's
 * own digits. A text box has no spinner of its own, and a print window that
 * loses its step keys is worse than one that draws the wrong numerals.
 */
function stepOnArrows(el: HTMLInputElement, opts: { min: number; max?: number; step: number; fallback: number }) {
  el.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    const now = numberIn(el, opts.fallback);
    const by = ev.key === 'ArrowUp' ? opts.step : -opts.step;
    const ceil = opts.max ?? Number.POSITIVE_INFINITY;
    const next = Math.max(opts.min, Math.min(ceil, Math.round((now + by) * 100) / 100));
    el.value = shownNumber(next);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Print resolution. 200 dpi is crisp on paper without huge memory use. */
const DPI = 200;
const MAX_SIDE = 4200;
/**
 * How long a form gets before a print is given up on. Both are generous on
 * purpose: a form that is merely slow must make the print wait, and only a form
 * that says something (or answers nothing at all for two minutes) loses it.
 */
const PRINT_START_WAIT = 60_000;
const PRINT_CHECK_WAIT = 120_000;

/** The preview's sheets: enough to read, quick to draw again. */
const PREVIEW_DPI = 48;

/**
 * The four ways a sheet can come out, drawn before the words are read: the
 * printer's own choice, one side, and both sides turning the sheet over its
 * long or its short edge. Markup of ours, never anything a file supplied.
 */
const DUPLEX_GLYPH: Record<PrintSettings['duplex'], string> = {
  auto: '<svg width="18" height="20" viewBox="0 0 18 20" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="1.5" width="15" height="6" rx="1"/><rect x="4.5" y="9" width="9" height="8.5" rx="1"/><circle cx="13.6" cy="4.6" r=".9" fill="currentColor" stroke="none"/></svg>',
  simplex: '<svg width="18" height="20" viewBox="0 0 18 20" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3.5" y="1.5" width="11" height="17" rx="1"/></svg>',
  long: '<svg width="18" height="20" viewBox="0 0 18 20" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="3.5" width="9" height="13" rx="1"/><rect x="7.5" y="6.5" width="9" height="13" rx="1"/><path d="M14 2.2v3.6M12.6 4.4 14 5.8l1.4-1.4"/></svg>',
  short: '<svg width="18" height="20" viewBox="0 0 18 20" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="3.5" width="9" height="13" rx="1"/><rect x="7.5" y="6.5" width="9" height="13" rx="1"/><path d="M2.2 6h3.6M4 4.6 5.4 6 4 7.4"/></svg>',
};

/**
 * Prints `doc`. `current` is the page on screen (zero-based), offered as
 * "Current page" in the preview; `selected` are the pages picked in the
 * thumbnails, offered as "Selected pages" and chosen for you when there are
 * more than one, the way Foxit prints the pages you picked.
 */
export async function printDocument(doc: EditorDoc, progress: (done: number, total: number) => void, current = 0, selected: number[] = [], beforePreview?: () => void): Promise<void> {
  // A print is not a save: nothing may reach a printer or a print dialog that
  // the file itself refuses. The file's permissions come first, because they
  // are the file's own answer and they do not depend on anything running; the
  // form's own check follows. Both end the print before the window is built,
  // so a refused print never shows pages that cannot be printed.
  if (doc.protection && !doc.protection.allowPrint) {
    await modal({
      title: t('This PDF doesn’t allow printing'),
      body: t('Its permissions don’t allow printing, so nothing was sent to the printer. Only the person who set them can change that.'),
      buttons: [{ label: t('Close'), value: 'close', primary: true }],
    });
    return;
  }
  // an XFA form's own scripts get to run before and after it's printed (a
  // last check, a warning that it isn't finished yet)
  const { xfaOf } = await import('./xfa');
  const { scriptsOf } = await import('./xfa/scripting');
  const scripts = scriptsOf(xfaOf(doc));
  if (scripts && !scripts.failed) {
    // The form's own check runs here, and it must end in one stated result
    // rather than waiting behind a box the person may never see. A print is not
    // a save: nothing may reach a printer or the print dialog the form refused,
    // so a form that says anything stops the print before the preview is built,
    // and a form that never answers ends the same way instead of hanging.
    let stopped: string | null = null;
    try {
      // the flush is inside the hold as well: the form's own check can speak
      // while its queued work runs, not only inside before('prePrint')
      stopped = await scripts.saving(
        async () => {
          await scripts.flush();
          // the check itself gets a long bound: a form that is merely slow
          // should make the print wait, not lose it
          const late = new Promise<void>((resolve) => { window.setTimeout(resolve, PRINT_CHECK_WAIT); });
          await Promise.race([scripts.before('prePrint'), late]);
        },
        PRINT_START_WAIT,
        t('The form’s check did not respond.'),
      );
    } catch (err) {
      stopped = err instanceof Error ? err.message : String(err);
    }
    if (stopped !== null) {
      await modal({
        title: t('The form stopped the print'),
        body: t('The form’s own check stopped the print, so nothing was sent to the printer. {message}', { message: stopped || t('The form’s check did not respond.') }),
        buttons: [{ label: t('Close'), value: 'close', primary: true }],
      });
      return;
    }
  }
  try {
    await printPages(doc, progress, current, selected, beforePreview);
  } finally {
    if (scripts && !scripts.failed) await scripts.before('postPrint');
  }
}

/**
 * The pages of the copy being printed, drawn once each and kept as pictures.
 * A page is drawn when something asks for it - the window's preview asks for
 * the page it shows, and printing asks for the pages chosen to print - and
 * no others: opening the window, or printing one page of five hundred, must
 * not draw the whole document behind the person's back.
 */
class PagePictures {
  pdf: PDFDocumentProxy | null = null;
  /** The copy's fingerprint, for the settings remembered per document. */
  fingerprint: string | null = null;
  /** Why a page could not be made, when one could not. */
  error: string | null = null;
  /** Set when the window is closed: the pages after it are not wanted. */
  stopped = false;
  /** Called after each page is made, and when the copy is loaded. */
  changed: () => void = () => {};
  /** Print as grayscale: every page is drawn in grey, all of its tones kept. */
  grey = false;
  private readonly urls: (string | null)[] = [];
  private readonly sizes: ({ w: number; h: number } | null)[] = [];
  private readonly jobs = new Map<number, Promise<void>>();
  private drawn = 0;
  /** Bumped when the pages are thrown away, so a page drawn for the old
   * choice is not kept as if it were the new one. */
  private generation = 0;

  get total() { return this.sizes.length; }
  get done() { return this.drawn; }
  get finished() { return this.total > 0 && this.drawn === this.total; }

  size(i: number) { return this.sizes[i] ?? null; }
  url(i: number) { return this.urls[i] ?? null; }

  /** Loads the copy and reads every page's size, without drawing any of them. */
  async load(bytes: Uint8Array): Promise<void> {
    const pdf = await loadPdf(bytes);
    this.pdf = pdf;
    this.fingerprint = pdf.fingerprints?.[0] ?? null;
    const sizes = await Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => {
      const page = await pdf.getPage(i + 1);
      const viewport = page.getViewport({ scale: 1 });
      return { w: viewport.width, h: viewport.height };
    }));
    sizes.forEach((size, i) => { this.sizes[i] = size; });
    this.changed();
  }

  /** The picture of page `i` (zero-based), drawn now when it is not made yet. */
  picture(i: number): Promise<void> {
    if (this.urls[i] || !this.pdf || i < 0 || i >= this.total) return Promise.resolve();
    let job = this.jobs.get(i);
    if (!job) {
      job = this.draw(i)
        .catch((err) => {
          this.error = err instanceof Error ? err.message : String(err);
          throw err;
        })
        .finally(() => this.jobs.delete(i));
      this.jobs.set(i, job);
    }
    return job;
  }

  /** Whether every one of these pages has its picture. */
  ready(list: number[]): boolean {
    return list.every((i) => !!this.urls[i]);
  }

  /** How many of these pages have their picture. */
  made(list: number[]): number {
    return list.filter((i) => !!this.urls[i]).length;
  }

  /** True while the person waiting has called the preparation off. */
  private aborted = false;

  /** Called off from the window: the run stops, the copy is not torn down. */
  cancel(): void { this.aborted = true; }

  /** The chosen pages in order, which is what printing needs - and only those. */
  async all(list: number[], progress?: (done: number, total: number) => void): Promise<void> {
    this.aborted = false;
    let done = 0;
    for (const i of list) {
      if (this.stopped || this.aborted) return;
      progress?.(done, list.length);
      await this.picture(i).catch(() => undefined);
      if (this.stopped || this.aborted) return;
      done++;
      // between pages, let the window paint and answer the pointer
      await new Promise<void>((resolve) => { window.requestAnimationFrame(() => resolve()); });
    }
    progress?.(done, list.length);
  }

  /** Draws the pages again, in grey or in colour, when that choice changes. */
  setGrey(on: boolean): void {
    if (this.grey === on) return;
    this.grey = on;
    this.generation++;
    for (const url of this.urls) if (url) URL.revokeObjectURL(url);
    this.urls.length = 0;
    this.jobs.clear();
    this.drawn = 0;
    this.changed();
  }

  private async draw(i: number): Promise<void> {
    const pdf = this.pdf;
    if (!pdf) return;
    const gen = this.generation;
    const page = await pdf.getPage(i + 1);
    const base = page.getViewport({ scale: 1 });
    this.sizes[i] = { w: base.width, h: base.height };
    const scale = Math.min(DPI / 72, MAX_SIDE / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport, intent: 'print' }).promise;
    // grey is put into the page itself, before it is printed, so the sheets,
    // the preview and the printed page are the same picture
    if (this.grey) greyInPlace(ctx, canvas.width, canvas.height);
    if (gen !== this.generation) {
      canvas.width = canvas.height = 0;
      return;
    }
    this.urls[i] = URL.createObjectURL(await jpeg(canvas));
    canvas.width = canvas.height = 0;
    this.drawn++;
    this.changed();
  }

  /** Frees every picture, and the copy they were drawn from. */
  release(): void {
    this.stopped = true;
    for (const url of this.urls) if (url) URL.revokeObjectURL(url);
    this.urls.length = 0;
    void this.pdf?.loadingTask.destroy();
    this.pdf = null;
  }
}

async function printPages(doc: EditorDoc, progress: (done: number, total: number) => void, current: number, selected: number[], beforePreview?: () => void): Promise<void> {
  const { exportPdf } = await import('./exporter');
  // an XFA form is printed from a regular PDF copy, as its pages are HTML (xfa.ts)
  const { xfaOf, xfaToRegularPdf } = await import('./xfa');
  const form = xfaOf(doc);
  const copy = async () => (form
    ? await xfaToRegularPdf(form, (html) => window.inkleaf.htmlToPdf(html, { margin: 0 }))
    : (await exportPdf(doc, undefined, { allowUnsearchableText: true })).bytes);
  // phones print the PDF itself, which is sharper and lighter than pictures of the pages
  if (window.inkleaf.printPdf) {
    progress(1, 1);
    return window.inkleaf.printPdf(doc.name, await copy());
  }

  // The window is opened on the document's own page count, and the copy is made
  // behind it: nothing about the document is drawn before the person can see
  // the window and read how far the work has got.
  const pages = new PagePictures();
  const shapes = doc.pages.map((p) => {
    const info = doc.info(p);
    return doc.displayRotation(p) % 180 !== 0 ? { w: info.height, h: info.width } : { w: info.width, h: info.height };
  });
  const root = document.createElement('div');
  root.id = 'print-root';
  const sizeRule = document.createElement('style');
  // The job is sent from here, while the window is still open. A print that
  // fails then says so in the window that asked for it, with the printer's own
  // reason, instead of closing and leaving an error box behind it - which is
  // what happened before: the window closed, the error appeared somewhere else,
  // and every setting the person had chosen had to be made again.
  const send = async (picked: Picked) => {
    try {
      const sizes = Array.from({ length: pages.total }, (_, i) => pages.size(i) ?? { w: 595, h: 842 });
      const urls = Array.from({ length: pages.total }, (_, i) => picked.urls?.[i] ?? pages.url(i) ?? '');
      const printing = picked.pages;
      let paper: { w: number; h: number } | undefined;
      // A file keeps every copy the window asked for. printToPDF has no copies of
      // its own, so the pages go in as many times as the job asks; a printer is
      // told the count and does the repeating itself.
      const rounds = picked.toFile ? Math.max(1, picked.copies) : 1;
      if (isPlain(picked.settings)) {
        // each page on its own sheet, fitted to the paper
        for (let round = 0; round < rounds; round++) {
          for (const i of printing) root.append(h('img', { src: urls[i], alt: '', 'data-pages': String(i + 1) }));
        }
      } else {
        // the pages laid out on sheets of the chosen paper, at print resolution
        const plan = planSheets(printing, picked.settings, sizes);
        const only = scaledPages(picked.settings, urls.length);
        const pictures = await loadPictures(urls, sizes, printing, (n, total) => progress(n, total));
        const canvas = document.createElement('canvas');
        for (let round = 0; round < rounds; round++) {
          for (const sheet of plan.sheets) {
            drawSheet(canvas, plan, sheet, picked.settings, only, DPI, (p) => pictures[p]);
            const url = URL.createObjectURL(await jpeg(canvas));
            spare.push(url);
            root.append(h('img', { src: url, alt: '', 'data-pages': sheet.filter((p) => p !== null).map((p) => p + 1).join(',') }));
          }
        }
        canvas.width = canvas.height = 0;
        paper = plan.paper;
        // the paper size goes to the print dialog, so it starts on the right paper
        sizeRule.textContent = `@media print { @page { size: ${paper.w}mm ${paper.h}mm; margin: 0; } }`;
        document.head.append(sizeRule);
      }
      document.body.append(root);
      await Promise.all([...root.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
      document.documentElement.classList.add('printing');
      const duplexMode = bookletDuplex(picked.settings);
      const job = {
        ...(paper ? { widthMm: paper.w, heightMm: paper.h } : {}),
        copies: picked.copies,
        // how the sheet meets the printer's unprintable edges, and which way a
        // both-sided job turns the sheet; both are the printer's own business
        // unless the window was told otherwise
        ...(picked.settings.pageScaling !== 'none' ? { marginType: picked.settings.pageScaling } : {}),
        ...(duplexMode !== 'auto' ? { duplexMode } : {}),
      };
      const result = picked.toFile
        ? await window.inkleaf.printToFile!({ ...job, name: doc.name })
        : await window.inkleaf.print({
          ...job,
          ...(picked.deviceName ? { deviceName: picked.deviceName } : {}),
          // one copy has nothing to collate; more than one does
          ...(picked.copies > 1 ? { collate: picked.collate } : {}),
        });
      if (!result.ok && !/cancel/i.test(result.reason ?? '')) {
        // a job that failed without a word is worse than a failed job: it is said
        // here, with the printer's name, rather than the window closing as if the
        // pages had gone to paper
        throw new Error(result.reason
          ? t('Printing didn’t work: {reason}', { reason: causeOf(result.reason) })
          : t('{name} did not take the job and gave no reason. It may be offline, out of paper or busy, and the job is in its queue. You can also print to a file.', { name: picked.deviceName || t('The printer') }));
      }
    } finally {
      // the window comes back whether the job went through or not
      document.documentElement.classList.remove('printing');
      root.replaceChildren();
      sizeRule.remove();
      spare.forEach((u) => URL.revokeObjectURL(u));
      spare.length = 0;
    }
  };
  try {
    beforePreview?.();
    await choosePages(doc, pages, shapes, async () => pages.load(await copy()), current, selected, send);
  } finally {
    document.documentElement.classList.remove('printing');
    root.remove();
    sizeRule.remove();
    spare.forEach((u) => URL.revokeObjectURL(u));
    spare.length = 0;
    pages.release();
  }
}
export function bookletDuplex(s: PrintSettings): PrintSettings['duplex'] {
  return s.booklet ? 'short' : s.duplex;
}

/** A picture made from one of the page pictures, at the size it was drawn. */
async function pictureOf(url: string, pt: { w: number; h: number }): Promise<PagePicture> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return { image, px: { w: image.naturalWidth, h: image.naturalHeight }, pt };
}

function jpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(t('Couldn’t prepare a page for printing')))), 'image/jpeg', 0.92));
}

/**
 * Turns a page's pixels grey, keeping every tone it had: the light and dark of
 * it are the same, only the colour is gone. Unlike saving toner, nothing is
 * whitened out and nothing is darkened - this is what "Print as grayscale"
 * means, and it is done to the page picture itself, never to the file.
 */
function greyInPlace(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const image = ctx.getImageData(0, 0, w, h);
  const px = image.data;
  for (let i = 0; i < px.length; i += 4) {
    const grey = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
    px[i] = grey;
    px[i + 1] = grey;
    px[i + 2] = grey;
  }
  ctx.putImageData(image, 0, 0);
}

/** The page pictures, decoded, to draw onto sheets. */
async function loadPictures(urls: string[], sizes: { w: number; h: number }[], list: number[], progress?: (n: number, total: number) => void): Promise<PagePicture[]> {
  const out: PagePicture[] = [];
  let done = 0;
  for (const i of list) {
    progress?.(done, list.length);
    const img = new Image();
    img.src = urls[i];
    await img.decode();
    out[i] = { image: img, px: { w: img.naturalWidth, h: img.naturalHeight }, pt: sizes[i] };
    done++;
  }
  progress?.(done, list.length);
  return out;
}

/** Pictures made for the window (toner versions, laid-out sheets), freed with the print. */
const spare: string[] = [];

/** What the window came to: the pages to print, and how to lay them out. */
interface Picked {
  pages: number[];
  settings: PrintSettings;
  /** The printer chosen in the window, empty when the system has none to list. */
  deviceName: string;
  copies: number;
  /** All the copies of one page together, or a whole copy after another. */
  collate: boolean;
  /** Write the job to a PDF file instead of sending it to a printer. */
  toFile: boolean;
  /** The pages as the toner choice leaves them, when one was chosen. */
  urls?: string[];
}

/**
 * The window: one page at a time in the preview, the settings beside it. It is
 * opened before the copy is made, and the pages are made while it is open -
 * the page it shows first, the rest behind it - so the person is looking at a
 * window with a counter and a progress line from the first moment, never at a
 * cover that may or may not have registered the click.
 */
async function choosePages(
  doc: EditorDoc,
  pages: PagePictures,
  shapes: { w: number; h: number }[],
  prepare: () => Promise<void>,
  current: number,
  selected: number[] = [],
  /** Sends the job. It runs while this window is open, so a failure can be said
   * here, in the window that asked for it, and the person's settings stay. */
  send?: (picked: Picked) => Promise<void>,
): Promise<Picked | null> {
  // how many pages there are: the document's own count until the copy says otherwise
  const total = () => pages.total || doc.pages.length;
  const settings: PrintSettings = rememberedSettings(doc.path, null);
  let touched = false;
  const picked = selected.filter((i) => i >= 0 && i < total()).sort((a, b) => a - b);
  const hasPicked = picked.length > 1;
  let chosen = hasPicked ? [...picked] : Array.from({ length: total() }, (_, i) => i);
  // the page the preview is showing, and the pages the choice means
  // a page's picture in a way of saving toner, made when it is first asked for
  const tonerJobs = new Map<string, Promise<string>>();
  const tonerUrl = (mode: TonerMode, i: number): Promise<string> => {
    const url = pages.url(i);
    if (mode === 'off' || !url) return Promise.resolve(url ?? '');
    const key = `${mode}:${i}`;
    let job = tonerJobs.get(key);
    if (!job) {
      job = (async () => {
        const lighter = URL.createObjectURL(await tonerPicture(url, mode));
        spare.push(lighter);
        return lighter;
      })();
      tonerJobs.set(key, job);
    }
    return job;
  };
  let shown = Math.max(0, Math.min(total() - 1, current));
  /** The job this window sent, when it sent one itself. */
  let pickedOut: Picked | null = null;
  // A laid-out job is previewed a sheet at a time, not a page at a time: the
  // picture on screen is a sheet, so the counter, the arrows and the slider
  // count sheets. `shown` stays the page drawn, and is the first page of the
  // sheet on show.
  let sheetAt = 0;
  let sheetTotal = 0;
  const showsSheets = () => !isPlain(settings);
  let drawing = 0;
  /** The key of what is on the canvas: what the window compares the state with
   * to know whether a draw is worth doing. */
  let painted = '';
  let waitingToPrint = false;
  let handle: ModalHandle | null = null;

  // --- the preview: one page, at a size its text can be read at ---------------
  const sheet = h('canvas', { class: 'print-page' }) as HTMLCanvasElement;
  const waitNote = h('p', { class: 'print-wait', hidden: true });
  const stage = h('div', { class: 'print-stage' }, sheet, waitNote);
  const facts = h('p', { class: 'print-facts' });
  // The window says what it is doing, how far it has got, and offers a way out
  // of it. A bar with no words and no way to stop it was the thing he reported.
  const progressLine = h('p', { class: 'print-prep-text', role: 'status' });
  const meterBar = h('span');
  const meter = h('span', { class: 'meter', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, meterBar);
  const prepCancel = h('button', {
    class: 'btn small print-prep-cancel',
    type: 'button',
    title: t('Stop preparing the pages'),
    'aria-label': t('Stop preparing the pages'),
  }, t('Cancel'));
  const prepPanel = h('div', { class: 'print-prep', hidden: true },
    h('span', { class: 'print-prep-line' }, progressLine, meter), prepCancel);
  const currentText = h('b', { class: 'print-current' });
  const totalText = h('b', { class: 'print-total' });
  const pageField = h('input', { class: 'field-input print-page-number', type: 'text', inputmode: 'numeric', dir: 'ltr', 'aria-label': t('Page') }) as HTMLInputElement;
  const previous = h('button', { class: 'btn small print-prev', type: 'button', 'aria-label': t('Previous page'), title: t('Previous page') }, icon('chevron-left'));
  const next = h('button', { class: 'btn small print-next', type: 'button', 'aria-label': t('Next page'), title: t('Next page') }, icon('chevron-right'));
  const slider = h('input', { class: 'print-slider', type: 'range', min: '1', max: String(Math.max(1, total())), value: String(shown + 1), 'aria-label': t('Page') }) as HTMLInputElement;
  const counter = h('div', { class: 'print-counter' }, pageField, h('span', { class: 'print-of' }, '/', totalText));
  const pager = h('div', { class: 'print-pager' }, previous, counter, next);
  // How much of the pane the page fills. 100% is the page fitted to the pane,
  // as it has always been drawn; the rest zoom around that.
  let zoom = rememberedZoom();
  // Two percents live in this window and they are not the same thing: this one
  // only makes the preview bigger, and the Scale in the settings column is what
  // the page is printed at. They were both called Zoom.
  const zoomPick = h('select', { class: 'field-input print-zoom', 'aria-label': t('Preview zoom') },
    ...[50, 75, 100, 125, 150, 200].map((z) => new Option(`${shownNumber(z)}٪`, String(z)))) as HTMLSelectElement;
  zoomPick.value = String(zoom);
  zoomPick.addEventListener('change', () => {
    zoom = Math.max(50, Math.min(200, Number(zoomPick.value) || 100));
    // the preview is opened at the size it was last left at, as the window is
    rememberZoom(zoom);
    void drawPage();
  });
  const zoomRow = h('label', { class: 'print-row print-zoom-row' }, h('span', { class: 'print-row-label' }, t('Preview zoom')), h('span', { class: 'print-row-controls' }, zoomPick));
  const pane = h('div', { class: 'print-pane' }, h('h3', { class: 'print-heading' }, t('Preview')), stage, prepPanel, pager, slider, zoomRow, facts);

  /** The size the preview draws at: the page fitted to the pane, at twice the pixels. */
  const fitTo = (size: { w: number; h: number }) => {
    const box = stage.getBoundingClientRect();
    const maxW = Math.max(120, (box.width || 420) - 20);
    const maxH = Math.max(120, (box.height || 480) - 20);
    const scale = Math.min(maxW / size.w, maxH / size.h);
    const byZoom = (zoom / 100);
    return { w: Math.max(60, Math.floor(size.w * scale * byZoom)), h: Math.max(60, Math.floor(size.h * scale * byZoom)) };
  };

  const showProgress = () => {
    // the pages chosen to print are the work there is; the rest of the
    // document is not being prepared and must not be counted as if it were
    const all = chosen.length;
    const made = pages.made(chosen);
    const percent = all ? Math.round((made / all) * 100) : 0;
    meter.setAttribute('aria-valuenow', String(percent));
    meterBar.style.width = `${percent}%`;
    if (pages.error) {
      progressLine.textContent = t('The pages couldn’t be prepared: {message}', { message: pages.error });
      prepPanel.hidden = false;
      prepCancel.hidden = true;
      return;
    }
    if (all && made === all) {
      progressLine.textContent = t('{count, plural, one {# page is ready to print.} other {# pages are ready to print.}}', { count: all });
      prepPanel.hidden = false;
      prepCancel.hidden = true;
      return;
    }
    // the state is only worth its space while there is work in flight
    prepPanel.hidden = !waitingToPrint;
    prepCancel.hidden = false;
    progressLine.textContent = waitingToPrint
      ? t('Preparing: page {page} of {total}', { page: pageText(Math.min(made + 1, all)), total: pageText(all) })
      : '';
  };
  prepCancel.addEventListener('click', () => {
    // stop where it is: the window stays open, the job is not sent, and the
    // pages already made are kept so pressing Print again has less to do
    waitingToPrint = false;
    pages.cancel();
    showProgress();
  });

  /** What the preview is showing, counted the way it is shown: the sheet for a
   * laid-out job, the page for a plain one. Zero-based. */
  const here = () => (showsSheets() ? sheetAt : shown);
  /** How many of those there are. */
  const hereTotal = () => (showsSheets() ? Math.max(1, sheetTotal) : total());

  /** The counter under the picture: the sheet it shows (or the page, when a
   * page is what it shows), and how many there are. */
  const showCounter = () => {
    // a number being typed is left alone: the pages being made must not overwrite it
    if (document.activeElement !== pageField) pageField.value = pageText(here() + 1);
    totalText.textContent = pageText(hereTotal());
    currentText.textContent = pageText(here() + 1);
    slider.max = String(Math.max(1, hereTotal()));
    slider.value = String(here() + 1);
    previous.disabled = here() <= 0;
    next.disabled = here() >= hereTotal() - 1;
  };

  /** The plan the preview is on: the sheet the page on show lands on, and where
   * that sheet sits in the job. Null when there is no sheet to show. */
  const planOnShow = () => {
    const sizes = Array.from({ length: total() }, (_, i) => pages.size(i) ?? shapes[i] ?? { w: 595, h: 842 });
    const plan = planSheets(chosen, settings, sizes);
    const at = Math.max(0, plan.sheets.findIndex((one) => one.includes(shown)));
    const onSheet = plan.sheets[at] ?? plan.sheets[0];
    return onSheet ? { plan, at, onSheet, sizes } : null;
  };

  /**
   * The sentence under the picture: which sheet is on show, the pages on it, and
   * the paper once. It is made from the plan and the settings and needs no
   * picture at all, which is why it can be written the moment the counter moves.
   * The count of sheets used to be appended after this as well, so a booklet
   * read "Side 1 of 4 · pages 1 · 4 sheets of Letter": two counts of the same
   * job, one of them calling a side a sheet. A place with no page on it is a
   * blank half of the sheet, and it is named where it falls.
   */
  const captionFor = (on: { plan: SheetPlan; at: number; onSheet: (number | null)[] }): string => {
    const onIt = on.onSheet.map((p) => (p === null ? t('blank') : pageText(p + 1))).join(isRtl() ? '، ' : ', ');
    const paperName = t('{paper}, {orientation}', {
      paper: on.plan.paper.name, orientation: on.plan.paper.landscape ? t('landscape') : t('portrait'),
    });
    // A booklet prints sides: two of them are the two faces of one sheet of
    // paper, so the caption says which sheet and which face, not just a number
    const sheetNo = settings.booklet ? Math.floor(on.at / 2) + 1 : on.at + 1;
    const side = settings.booklet ? (on.at % 2 === 0 ? t('front') : t('back')) : '';
    return settings.booklet
      ? t('Side {n} of {total} · sheet {sheet}, {side} · pages {pages} · {paper}', { n: pageText(on.at + 1), total: pageText(on.plan.sheets.length), sheet: pageText(sheetNo), side, pages: onIt, paper: paperName })
      : t('Sheet {n} of {total} · pages {pages} · {paper}', { n: pageText(on.at + 1), total: pageText(on.plan.sheets.length), pages: onIt, paper: paperName });
  };

  /**
   * The counter, the caption and the facts for the state as it is now, and the
   * only place any of them is written. They are made from the same plan in the
   * same call, so a step through a job cannot move the counter while the words
   * under it still describe the side before. That was the bug: the counter was
   * written at the top of the draw and the caption at the end, after waiting for
   * a page, and every path that returned early in between left them apart.
   */
  const say = () => {
    shown = Math.max(0, Math.min(shown, total() - 1));
    if (showsSheets()) {
      const on = planOnShow();
      if (on) {
        sheetAt = on.at;
        sheetTotal = on.plan.sheets.length;
        previewSize.textContent = captionFor(on);
      }
    } else {
      previewSize.textContent = '';
    }
    showCounter();
    showFacts();
  };

  /** What is on show, and which of its pictures are ready: two states with the
   * same key look the same on screen, so a draw is only worth doing when the key
   * has moved. It is what tells the window that the page it was waiting for has
   * landed, or that the sheet on show is not the one drawn.
   *
   * The key has to name everything the picture is made of, or it says "already
   * drawn" while the canvas holds the picture of another setting. Grey and the
   * toner go into the pages themselves and the rest of the settings into the
   * sheet, so all of them are in here: ticking Print as grayscale keeps the same
   * sheet, and with the settings left out of the key the grey pages landed and
   * nothing was drawn. */
  const showKey = (): string => {
    const look = `${pages.grey ? 'grey' : 'colour'}:${toner}:${JSON.stringify(settings)}`;
    if (!showsSheets()) return `${shown}:${pages.url(shown) ? 'y' : 'n'}:${look}`;
    const on = planOnShow();
    if (!on) return '';
    return `${on.at}:${on.onSheet.map((p) => (p === null ? '-' : pages.url(p) ? 'y' : 'n')).join('')}:${look}`;
  };

  /** The pages the thing on show has no picture for yet: the page itself, or
   * every page of the sheet. The draw says so in the window rather than passing
   * a blank place off as an empty side of the sheet. */
  const missingOnShow = (): number[] => {
    if (!showsSheets()) return pages.url(shown) ? [] : [shown];
    const on = planOnShow();
    if (!on) return [];
    return on.onSheet.filter((p): p is number => p !== null && !pages.url(p));
  };

  /** The picture itself, and nothing else: the words were written by say(). A
   * draw that was superseded while it waited for a page writes nothing at all,
   * so the screen never shows a side the caption is not naming. */
  const paint = async (run: number) => {
    const key = showKey();
    const plain = isPlain(settings);
    const size = pages.size(shown) ?? shapes[shown] ?? { w: 595, h: 842 };
    const fitted = fitTo(size);
    // the page it shows is drawn on demand, and never waited for here: a page
    // that is not ready yet is named in the window and drawn when it lands, so
    // a slow page cannot hold the caption and the picture on the side before
    if (plain) {
      void pages.picture(shown).catch(() => undefined);
      const url = toner === 'off' ? pages.url(shown) : await tonerUrl(toner, shown).catch(() => null);
      if (run !== drawing) return;
      if (!url) {
        waitNote.hidden = false;
        waitNote.textContent = pages.error ?? t('Preparing page {page} of {total}…', { page: pageText(shown + 1), total: pageText(total()) });
        return;
      }
      const image = await pictureOf(url, size);
      if (run !== drawing) return;
      sheet.width = fitted.w * 2;
      sheet.height = fitted.h * 2;
      sheet.style.width = `${fitted.w}px`;
      sheet.style.height = `${fitted.h}px`;
      const ctx = sheet.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image.image, 0, 0, sheet.width, sheet.height);
      sheet.hidden = false;
      waitNote.hidden = true;
      sheet.dataset.page = String(shown);
      sheet.dataset.toner = toner;
      // the picture the page was drawn from, for anyone checking what it shows
      sheet.dataset.src = url;
      painted = key;
      return;
    }
    // laid out on paper: the sheet this page lands on, as it will print
    const on = planOnShow();
    if (!on) return;
    const { plan, onSheet, sizes } = on;
    const pictures = new Map<number, PagePicture>();
    for (const page of onSheet) {
      if (page === null) continue;
      // asked for, not waited for: the sheet is drawn with the pages that are
      // ready, and drawn again when one of the others lands
      void pages.picture(page).catch(() => undefined);
      const url = pages.url(page);
      if (!url) continue;
      pictures.set(page, await pictureOf(url, sizes[page]));
      if (run !== drawing) return;
    }
    if (run !== drawing) return;
    const only = scaledPages(settings, total());
    drawSheet(sheet, plan, onSheet, settings, only, PREVIEW_DPI * 2, (page) => pictures.get(page) ?? null);
    const paperFit = fitTo({ w: plan.paper.w, h: plan.paper.h });
    sheet.style.width = `${paperFit.w}px`;
    sheet.style.height = `${paperFit.h}px`;
    sheet.hidden = false;
    // a page still being made is said here, and the sheet is drawn again with
    // it: the place it belongs in is empty for a moment, never passed off as a
    // side with nothing on it
    const missing = missingOnShow();
    waitNote.hidden = missing.length === 0;
    if (missing.length) {
      waitNote.textContent = pages.error ?? t('Preparing page {page} of {total}…', { page: pageText(missing[0] + 1), total: pageText(total()) });
    }
    sheet.dataset.page = String(shown);
    sheet.dataset.toner = toner;
    painted = key;
  };

  /**
   * The draw: the words first and always, then the picture for the state that
   * was asked for last. The counter, the caption and the picture are therefore
   * never a step apart, whatever the pages are doing. A draw that a newer one
   * supersedes leaves the painting to it - the newer one runs on its own and
   * always paints - and a picture that fails says why in the window instead of
   * leaving the last side on screen under a moved counter.
   */
  const drawPage = async () => {
    const run = ++drawing;
    say();
    try {
      await paint(run);
    } catch (err) {
      if (run !== drawing) return;
      waitNote.hidden = false;
      waitNote.textContent = t('The preview couldn’t be drawn: {message}', { message: err instanceof Error ? err.message : String(err) });
    }
  };

  /** What the page on paper is, and the paper it is going on. */
  /** The sheet the job will print on, in points, when the paper is a known size. */
  const paperMm = () => {
    const name = settings.paper === 'auto' ? localPaper() : settings.paper;
    const mm = PAPER_MM[name as Exclude<PrintSettings['paper'], 'auto'>];
    if (!mm) return null;
    const turned = settings.orientation === 'landscape' || (settings.orientation === 'auto' && pages.size(shown) && pages.size(shown)!.w > pages.size(shown)!.h);
    return turned ? { w: mm[1] * 72 / 25.4, h: mm[0] * 72 / 25.4 } : { w: mm[0] * 72 / 25.4, h: mm[1] * 72 / 25.4 };
  };

  /** How much of the page on show the paper will cut off, in points: the page
   * is drawn into its place on the sheet and everything past that place is
   * clipped, so a page bigger than the sheet loses its edges without a word
   * unless the window says so. Null when nothing is cut. */
  const cutOff = (): { w: number; h: number } | null => {
    if (isPlain(settings)) return null;
    const size = pages.size(shown) ?? shapes[shown];
    if (!size) return null;
    const sizes = Array.from({ length: total() }, (_, i) => pages.size(i) ?? shapes[i] ?? { w: 595, h: 842 });
    const plan = planSheets(chosen, settings, sizes);
    const cellW = ((plan.paper.w - plan.margin.left - plan.margin.right - plan.gap * (plan.cols - 1)) / plan.cols) * 72 / 25.4;
    const cellH = ((plan.paper.h - plan.margin.top - plan.margin.bottom - plan.gap * (plan.rows - 1)) / plan.rows) * 72 / 25.4;
    // the same two decisions drawSheet makes: a page lying the other way is
    // turned, and the scale is the one the settings chose for this page
    const turned = settings.autoRotate && (size.w > size.h) !== (cellW > cellH);
    const boxW = turned ? size.h : size.w, boxH = turned ? size.w : size.h;
    const k = pageScale(settings, shown, scaledPages(settings, total()), boxW, boxH, cellW, cellH);
    const overW = Math.max(0, boxW * k - cellW), overH = Math.max(0, boxH * k - cellH);
    // under a millimetre is nothing anyone sees on paper
    if (overW * 25.4 / 72 < 1 && overH * 25.4 / 72 < 1) return null;
    return { w: overW, h: overH };
  };
  const showFacts = () => {
    const size = pages.size(shown) ?? shapes[shown] ?? { w: 595, h: 842 };
    const inches = usesInches(settings.paper === 'auto' ? localPaper() : settings.paper);
    const one = (pt: number) => (inches ? (Math.round((pt / 72) * 100) / 100).toString() : (Math.round((pt / 72) * 25.4 * 10) / 10).toString());
    const unit = inches ? t('inch') : t('mm');
    const sheetSize = paperMm();
    const base = sheetSize
      ? t('Document: {w} × {h} {unit} · Paper: {pw} × {ph} {unit}', { w: one(size.w), h: one(size.h), pw: one(sheetSize.w), ph: one(sheetSize.h), unit })
      : t('Document: {w} × {h} {unit}', { w: one(size.w), h: one(size.h), unit });
    // a page bigger than the paper keeps its edges on screen only: what the
    // printer would lose is said here, before it is lost
    const cut = cutOff();
    const amount = (pt: number) => (inches
      ? String(Math.max(1, Math.round((pt / 72) * 10) / 10))
      : String(Math.max(1, Math.round((pt / 72) * 25.4))));
    facts.textContent = !cut ? base
      : cut.w > 0 && cut.h > 0 ? `${base} · ${t('Larger than the paper: {w} × {h} {unit} of this page will be cut off.', { w: amount(cut.w), h: amount(cut.h), unit })}`
        : cut.w > 0 ? `${base} · ${t('Larger than the paper: {w} {unit} will be cut off the side of this page.', { w: amount(cut.w), unit })}`
          : `${base} · ${t('Larger than the paper: {h} {unit} will be cut off the top and bottom of this page.', { h: amount(cut.h), unit })}`;
  };

  const goTo = (index: number) => {
    if (showsSheets()) {
      // a sheet, not a page: the page drawn is the sheet's first one
      const sizes = Array.from({ length: total() }, (_, i) => pages.size(i) ?? shapes[i] ?? { w: 595, h: 842 });
      const plan = planSheets(chosen, settings, sizes);
      const at = Math.max(0, Math.min(plan.sheets.length - 1, index));
      const first = (plan.sheets[at] ?? []).find((p): p is number => p !== null);
      if (first !== undefined) shown = first;
      sheetAt = at;
      void drawPage();
      showFacts();
      return;
    }
    shown = Math.max(0, Math.min(total() - 1, index));
    void drawPage();
    showFacts();
  };

  previous.addEventListener('click', () => goTo(here() - 1));
  next.addEventListener('click', () => goTo(here() + 1));
  slider.addEventListener('input', () => goTo(Number(slider.value) - 1));
  // a page typed in Arabic-Indic digits is read in the app's own digits
  const commitPage = () => {
    const typed = parseWhole(pageField.value, here() + 1, 1, hereTotal());
    pageField.value = pageText(typed);
    goTo(typed - 1);
  };
  pageField.addEventListener('change', commitPage);
  // Enter belongs to the window's own button, so a page typed here is taken
  // when the typing stops, without waiting for the field to lose focus
  let typing = 0;
  pageField.addEventListener('input', () => {
    window.clearTimeout(typing);
    typing = window.setTimeout(commitPage, 400);
  });
  pageField.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    commitPage();
  });

  // --- the printer, which is where Foxit's window starts ----------------------
  const printerSelect = h('select', { class: 'field-input print-printer', 'aria-label': t('Printer') }) as HTMLSelectElement;
  // The driver has two windows and they are not the same window. The printing
  // preferences are what a job is printed with - paper, both sides, quality;
  // the properties are what the printer is - ports, sharing, the driver. The
  // button that opens the first used to open the second, which is the sheet
  // with General, Sharing, Ports and Colour Management in it: the paper size
  // was not in there, and the Preferences button inside it was two clicks
  // further on. Each sheet has its own button now.
  const preferences = h('button', { class: 'btn small print-preferences', type: 'button' }, t('Preferences'));
  const properties = h('button', { class: 'btn small print-properties', type: 'button' }, t('Properties'));
  // a number box draws its own Western digits and cannot be told otherwise, so
  // every number field in this window is a text box that writes the window's
  // own numerals and reads them back through digits.ts
  const copies = h('input', { class: 'field-input print-copies', type: 'text', inputmode: 'numeric', value: shownNumber(1), 'aria-label': t('Copies') }) as HTMLInputElement;
  stepOnArrows(copies, { min: 1, max: 999, step: 1, fallback: 1 });
  const printerNote = h('p', { class: 'field-hint print-printer-note', hidden: true });
  // What the chosen printer says about itself: offline, out of paper, paused,
  // jammed, no toner. A printer that is working says nothing at all - a line
  // that is always there is a line nobody reads.
  const printerState = h('p', { class: 'field-hint print-printer-state', hidden: true, role: 'status' });
  const STATE_WORDS: Record<PrinterState, () => string> = {
    offline: () => t('Offline: the job waits in the queue until it is back.'),
    unavailable: () => t('Not available to this computer.'),
    paused: () => t('Paused.'),
    'paper-out': () => t('Out of paper.'),
    jam: () => t('Paper jam.'),
    'paper-problem': () => t('It reports a problem with the paper.'),
    'door-open': () => t('Its door is open.'),
    'no-toner': () => t('No toner.'),
    'out-of-memory': () => t('Out of memory.'),
    'tray-full': () => t('The output tray is full.'),
    'needs-someone': () => t('Someone has to look at it.'),
    'server-unknown': () => t('Its print server can’t be reached.'),
    error: () => t('It reports an error.'),
    removing: () => t('It is being removed from this computer.'),
    'toner-low': () => t('Toner is low.'),
    'manual-feed': () => t('It is set to feed paper by hand.'),
  };
  let deviceName = '';
  /** The printers as the system last answered: the name to show and the state it is in. */
  const known = new Map<string, { name: string; status: number }>();
  const showPrinterState = (status: number) => {
    const states = printerStates(status);
    printerState.textContent = states.map((one) => STATE_WORDS[one]()).join(' ');
    printerState.hidden = states.length === 0;
    printerState.dataset.state = states.join(' ');
  };
  /** The chosen printer's whole name, on hover and for a screen reader. */
  const showPrinterName = () => {
    const shown = known.get(printerSelect.value);
    printerSelect.title = shown?.name ?? '';
  };
  const loadPrinters = async () => {
    // the answer says whether the list is empty because there is no printer or
    // because the question could not be asked, and the window says which
    const answer = await window.inkleaf.printers?.().catch((err) => {
      logCaught('print.ts printers', err);
      return { printers: [], error: err instanceof Error ? err.message : String(err) };
    });
    const list = answer?.printers ?? [];
    printerSelect.replaceChildren();
    if (!list.length) {
      // nothing to choose: the system's own dialog is what asks for one
      printerSelect.append(new Option(answer?.error ? t('Printer list unavailable') : t('No printer found on this system'), ''));
      printerSelect.disabled = true;
      preferences.disabled = true;
      properties.disabled = true;
      printerNote.hidden = false;
      printerNote.textContent = answer?.error
        ? t('The printer list could not be read: {reason}. Nothing is wrong with the document; try again, or print to a file.', { reason: causeOf(answer.error) })
        : t('No printer is installed, so the system’s own dialog asks for one.');
      return;
    }
    for (const one of list) {
      const shown = one.displayName || one.name;
      known.set(one.name, { name: shown, status: one.status });
      // which one the system prints to by default, said in the list rather than
      // only used to pick the opening selection. A mark in front rather than a
      // word after: the column is 198px, and " (default)" pushed the name out
      // of it, so the printer was drawn as "Inkleaf Fake Printer (defau".
      printerSelect.append(new Option(one.isDefault ? `✓ ${shown}` : shown, one.name));
    }
    // the printer the last job went to, if this machine still has it; else the
    // system's default, else the first one it lists
    const last = rememberedPrinter();
    const usual = list.find((one) => one.name === last) ?? list.find((one) => one.isDefault) ?? list[0];
    printerSelect.value = usual.name;
    deviceName = usual.name;
    rememberPrinter(deviceName);
    showPrinterName();
    showPrinterState(usual.status);
    void readPrinterSettings(deviceName);
  };
  // The settings a printer was last used with belong to that printer, not to
  // the document: choosing the printer again brings them back, so copies and
  // the duplex edge are not chosen from scratch for every job.
  let printerHasOwn = false;
  const cleanSaved = (saved: Record<string, unknown>) => {
    const clean: Record<string, unknown> = {};
    const defaults = DEFAULT_SETTINGS as unknown as Record<string, unknown>;
    for (const [key, was] of Object.entries(defaults)) {
      const now = saved[key];
      if (key === 'custom') {
        if (now && typeof now === 'object') {
          const sides = now as Record<string, unknown>;
          const side = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 200 ? v : fallback);
          clean.custom = {
            top: side(sides.top, DEFAULT_SETTINGS.custom.top), right: side(sides.right, DEFAULT_SETTINGS.custom.right),
            bottom: side(sides.bottom, DEFAULT_SETTINGS.custom.bottom), left: side(sides.left, DEFAULT_SETTINGS.custom.left),
          };
        }
        continue;
      }
      if (typeof now === typeof was && (typeof now !== 'string' || now.length <= 40)) clean[key] = now;
    }
    return clean as Partial<PrintSettings>;
  };
  const readPrinterSettings = async (name: string, freshStart = false) => {
    if (!name || !window.inkleaf.printerSettings) return;
    const saved = await window.inkleaf.printerSettings(name).catch((err) => {
      logCaught('print.ts printerSettings', err);
      return null;
    });
    if (!saved || typeof saved !== 'object') {
      printerHasOwn = false;
      // a printer that has never been used here starts on the window's own
      // defaults, not on the last printer's values
      if (freshStart) {
        Object.assign(settings, { ...DEFAULT_SETTINGS, custom: { ...DEFAULT_SETTINGS.custom } });
        copies.value = shownNumber(1);
        showSettings();
      }
      return;
    }
    Object.assign(settings, cleanSaved(saved));
    const savedCopies = Number((saved as Record<string, unknown>).copies);
    if (Number.isFinite(savedCopies) && savedCopies >= 1 && savedCopies <= 999) copies.value = shownNumber(Math.round(savedCopies));
    printerHasOwn = true;
    showSettings();
  };
  const writePrinterSettings = () => {
    if (!deviceName || !window.inkleaf.savePrinterSettings) return;
    const copyCount = Math.max(1, Math.min(999, Math.round(numberIn(copies, 1))));
    void window.inkleaf.savePrinterSettings(deviceName, { ...settings, copies: copyCount }).catch((err) => logCaught('print.ts savePrinterSettings', err));
  };
  printerSelect.addEventListener('change', () => {
    deviceName = printerSelect.value;
    rememberPrinter(deviceName);
    showPrinterName();
    showPrinterState(known.get(deviceName)?.status ?? 0);
    void readPrinterSettings(deviceName, true);
  });
  /** Asks the system again about the chosen printer, and nothing else: the list
   * is not rebuilt, so a printer that comes back or goes away never moves the
   * choice the person has already made. */
  let stateTimer = 0;
  const rereadPrinterState = async () => {
    if (!window.inkleaf.printers) return;
    const answer = await window.inkleaf.printers().catch(() => null);
    const one = answer?.printers.find((p) => p.name === deviceName);
    if (!one) return;
    known.set(one.name, { name: one.displayName || one.name, status: one.status });
    showPrinterState(one.status);
  };
  copies.addEventListener('change', () => { writePrinterSettings(); showFlags(); });
  // the count as it is being typed, not only when the typing stops: the
  // Collate flag follows the number, not the blur
  copies.addEventListener('input', () => showFlags());
  const stepCopies = (by: number) => {
    const now = Math.max(1, Math.min(999, Math.round(numberIn(copies, 1))));
    copies.value = shownNumber(Math.max(1, Math.min(999, now + by)));
    writePrinterSettings();
    showFlags();
  };
  const openSheet = async (open?: (name: string) => Promise<{ ok: boolean; reason?: string }>) => {
    const result = await open?.(printerSelect.value);
    if (result && !result.ok) {
      printerNote.hidden = false;
      printerNote.textContent = result.reason === 'not-windows'
        ? t('The printer’s settings open on Windows.')
        : t('This printer’s settings could not be opened.');
    }
  };
  preferences.addEventListener('click', () => void openSheet(window.inkleaf.printerPreferences));
  properties.addEventListener('click', () => void openSheet(window.inkleaf.printerProperties));

  // --- the print flags under the printer --------------------------------------
  // Foxit keeps four flags there: Collate, Print as image, Bleed Marks and
  // Print to file. Two of them have an answer here - the copies can be
  // collated, and the job can be written to a PDF instead of printed - and two
  // have not: every page InkLeaf prints is already a picture of the page, and
  // there is no bleed area to put marks in. A flag that cannot do anything is
  // not drawn, rather than drawn dead: the row of greyed-out buttons was the
  // thing he reported.
  let collate = true;
  let toFile = false;
  // How many copies and in what order are one question, so they are answered on
  // one line and the order is two words on screen rather than a button whose
  // state you have to remember. The words stay put at one copy, marked as not in
  // play: a control that vanishes and takes the row with it is one he has to go
  // looking for every time the count changes.
  const collateButton = h('button', {
    class: 'btn small print-toggle print-collate',
    type: 'button',
    title: t('Print all the copies of one page before the next page.'),
  }, t('Collated'));
  const groupedButton = h('button', {
    class: 'btn small print-toggle print-collate-grouped',
    type: 'button',
    title: t('Print all the copies of a page together, then move to the next page.'),
  }, t('Grouped'));
  const collateChoice = h('span', { class: 'print-collate-choice', role: 'group', 'aria-label': t('Collate') }, collateButton, groupedButton);
  const toFileButton = h('button', {
    class: 'btn small print-toggle print-to-file',
    type: 'button',
    title: t('Save the pages as a PDF file instead of sending them to a printer.'),
  }, t('Print to file'));
  const toFileNote = h('p', { class: 'field-hint print-to-file-note', hidden: true }, t('The pages are saved as a PDF file instead of being printed.'));
  const copiesNow = () => Math.max(1, Math.min(999, Math.round(numberIn(copies, 1))));
  const showFlags = () => {
    // one copy is nothing to collate: the choice stays where it is and says so,
    // instead of disappearing from the row
    collateChoice.dataset.idle = String(copiesNow() <= 1);
    collateButton.setAttribute('aria-pressed', String(collate));
    groupedButton.setAttribute('aria-pressed', String(!collate));
    toFileButton.setAttribute('aria-pressed', String(toFile));
    toFileNote.hidden = !toFile;
  };
  collateButton.addEventListener('click', () => { collate = true; showFlags(); });
  groupedButton.addEventListener('click', () => { collate = false; showFlags(); });
  toFileButton.addEventListener('click', () => { toFile = !toFile; showFlags(); });

  // --- the settings, in Foxit's groups and Foxit's order ----------------------
  const select = (cls: string, label: string, options: [string, string][]) =>
    h('select', { class: `field-input ${cls}`, 'aria-label': label }, ...options.map(([v, l]) => new Option(l, v))) as HTMLSelectElement;
  const row = (label: string, ...controls: (Node | string)[]) =>
    h('label', { class: 'print-row' }, h('span', { class: 'print-row-label' }, label), h('span', { class: 'print-row-controls' }, ...controls));
  // a row whose control needs the whole column: the label sits above it, so a
  // chosen value is never cut to "Usual (Le" in a column this narrow
  const wideRow = (label: string, ...controls: (Node | string)[]) =>
    h('div', { class: 'print-row print-wide-row' }, h('span', { class: 'print-row-label' }, label), h('span', { class: 'print-row-controls' }, ...controls));
  const local = localPaper();
  const paper = select('print-paper', t('Paper'), [
    ['auto', t('Usual ({paper})', { paper: local })],
    ...(['A4', 'Letter', 'Legal', 'A3', 'A5', 'Tabloid'] as const).map((p): [string, string] => [p, p]),
  ]);
  const orientation = select('print-orientation', t('Orientation'), [['auto', t('Automatic')], ['portrait', t('Portrait')], ['landscape', t('Landscape')]]);
  // pages per sheet is a grid you can see: so many across, so many down, and
  // the product is what lands on the paper - which is how 2 across x 1 down
  // can be told apart from 1 across x 2 down
  const across = h('input', { class: 'field-input print-across', type: 'text', inputmode: 'numeric', 'aria-label': t('Pages across') }) as HTMLInputElement;
  const down = h('input', { class: 'field-input print-down', type: 'text', inputmode: 'numeric', 'aria-label': t('Pages down') }) as HTMLInputElement;
  stepOnArrows(across, { min: 1, max: 4, step: 1, fallback: 1 });
  stepOnArrows(down, { min: 1, max: 4, step: 1, fallback: 1 });
  const sheetCount = h('span', { class: 'print-per-sheet-count' });
  const order = select('print-order', t('Page order'), [['rows', t('Across, then down')], ['columns', t('Down, then across')]]);
  const border = h('input', { type: 'checkbox', class: 'print-border' }) as HTMLInputElement;
  const booklet = h('input', { type: 'checkbox', class: 'print-booklet' }) as HTMLInputElement;
  // Foxit's two page-setting flags, on when the window opens, as they are there
  const autoRotate = h('input', { type: 'checkbox', class: 'print-auto-rotate' }) as HTMLInputElement;
  const autoCenter = h('input', { type: 'checkbox', class: 'print-auto-center' }) as HTMLInputElement;
  const bookletHint = h('p', { class: 'field-hint print-booklet-hint', hidden: true }, t('Print on both sides, flipping on the short edge, then fold the stack in half.'));
  const scale = select('print-scale', t('Scale'), [['fit', t('Fit to page')], ['shrink', t('Shrink oversized pages')], ['actual', t('Actual size')], ['custom', t('Custom')]]);
  const percent = h('input', { class: 'field-input print-percent', type: 'text', inputmode: 'numeric', 'aria-label': t('Scale, in percent') }) as HTMLInputElement;
  stepOnArrows(percent, { min: 10, max: 400, step: 5, fallback: 100 });
  const scaleFor = select('print-scale-for', t('Scale applies to'), [['all', t('All pages')], ['some', t('Only pages:')]]);
  const scaleRange = h('input', { class: 'field-input print-scale-range', type: 'text', placeholder: t('e.g. 1-3, 5'), spellcheck: 'false', 'aria-label': t('Pages the scale applies to') }) as HTMLInputElement;
  const margins = select('print-margins', t('Margins'), [['default', t('Default')], ['none', t('None')], ['minimum', t('Minimum')], ['custom', t('Custom')]]);
  const pageScaling = select('print-page-scaling', t('Page scaling'), [['default', t('Default')], ['fit', t('Fit to printer margins')], ['none', t('None')]]);
  // The kind of print, shown rather than hidden: four rows on screen, each one
  // press away, because a combo box in a 90px column showed the arrow and cut
  // the chosen value to "The prin…". The glyphs say which way the sheet turns
  // before the words are read.
  const duplex = choiceList<PrintSettings['duplex']>({
    label: t('Duplex mode'),
    name: 'print-duplex',
    value: 'auto',
    choices: [
      { value: 'auto', label: t('Same as the printer'), glyph: DUPLEX_GLYPH.auto },
      { value: 'simplex', label: t('One side'), glyph: DUPLEX_GLYPH.simplex },
      { value: 'long', label: t('Both sides, flip long edge'), glyph: DUPLEX_GLYPH.long },
      { value: 'short', label: t('Both sides, flip short edge'), glyph: DUPLEX_GLYPH.short },
    ],
    // the picture follows the choice the moment it is made, not only when the
    // rest of the window is filled in again
    onChange: () => { readSettings(); setFlipPictureMode(flipArt, settings.duplex); writePrinterSettings(); void drawPage(); },
  });
  duplex.el.classList.add('print-duplex');
  // the picture that explains the flip sits beside the flip choice, and the panel
  // that is not the current choice is dimmed rather than taken away
  const flipArt = flipPicture({ fold: t('Fold'), head: t('Edge folded'), long: t('Long edge'), short: t('Short edge') }, duplex.value());
  const side = (cls: string, label: string) => h('input', { class: `field-input print-margin ${cls}`, type: 'text', inputmode: 'decimal', 'aria-label': label }) as HTMLInputElement;
  const mTop = side('print-margin-top', t('Top margin'));
  const mBottom = side('print-margin-bottom', t('Bottom margin'));
  const mLeft = side('print-margin-left', t('Left margin'));
  const mRight = side('print-margin-right', t('Right margin'));
  for (const field of [mTop, mBottom, mLeft, mRight]) stepOnArrows(field, { min: 0, step: 0.5, fallback: 0 });
  const unit = h('span', { class: 'print-unit' });
  const customMargins = h('div', { class: 'print-margins-custom', hidden: true },
    h('label', {}, h('span', {}, t('Top')), mTop), h('label', {}, h('span', {}, t('Bottom')), mBottom),
    h('label', {}, h('span', {}, t('Left')), mLeft), h('label', {}, h('span', {}, t('Right')), mRight), unit);
  const reset = h('button', { class: 'btn small print-reset', type: 'button' }, t('Reset'));
  const previewSize = h('p', { class: 'field-hint print-paper-note' });
  // the window's own line for a job that did not go through: its own class, so
  // it is not mistaken for the page range's error beside it
  const error = h('p', { class: 'field-error print-error' });

  const inches = () => usesInches(settings.paper === 'auto' ? local : settings.paper);
  const toShown = (mm: number) => (inches() ? Math.round((mm / 25.4) * 100) / 100 : Math.round(mm * 10) / 10);
  const fromShown = (v: number) => (inches() ? v * 25.4 : v);

  /** "4 on the sheet", said the same way the window says everything else. */
  const showSheetCount = () => {
    const n = settings.across * settings.down;
    sheetCount.textContent = t('{count, plural, one {# on the sheet} other {# on the sheet}}', { count: n });
    sheetCount.title = t('{across} across × {down} down', { across: pageText(settings.across), down: pageText(settings.down) });
  };
  const showSettings = () => {
    paper.value = settings.paper;
    orientation.value = settings.orientation;
    across.value = shownNumber(settings.across);
    down.value = shownNumber(settings.down);
    showSheetCount();
    order.value = settings.order;
    border.checked = settings.border;
    booklet.checked = settings.booklet;
    scale.value = settings.scale;
    percent.value = shownNumber(settings.percent);
    scaleFor.value = settings.scaleOnly ? 'some' : 'all';
    scaleRange.value = settings.scaleOnly;
    margins.value = settings.margins;
    pageScaling.value = settings.pageScaling;
    duplex.set(settings.duplex);
    setFlipPictureMode(flipArt, settings.duplex);
    autoRotate.checked = settings.autoRotate;
    autoCenter.checked = settings.autoCenter;
    grayscaleBox.checked = settings.grayscale;

    mTop.value = shownNumber(toShown(settings.custom.top));
    mBottom.value = shownNumber(toShown(settings.custom.bottom));
    mLeft.value = shownNumber(toShown(settings.custom.left));
    mRight.value = shownNumber(toShown(settings.custom.right));
    unit.textContent = inches() ? t('inches') : t('mm');
    enable();
    showFlags();
    // a grey print remembered for this document or this printer opens grey
    if (pages.grey !== settings.grayscale) pages.setGrey(settings.grayscale);
  };
  const enable = () => {
    percent.disabled = settings.scale !== 'custom';
    scaleRange.hidden = scaleFor.value !== 'some';
    across.disabled = down.disabled = order.disabled = settings.booklet;
    // a booklet is folded out of both sides, so the flip is not a choice there:
    // the rows stay readable but stop taking presses, showing the edge it has to
    // be printed on. The printer's own flip is kept, and shown again when the
    // booklet is unticked.
    const shownFlip = settings.booklet ? 'short' : settings.duplex;
    duplex.set(shownFlip);
    setFlipPictureMode(flipArt, shownFlip);
    for (const input of duplex.el.querySelectorAll('input')) input.disabled = settings.booklet;
    duplex.el.classList.toggle('print-duplex-locked', settings.booklet);
    order.disabled ||= settings.across * settings.down === 1;
    customMargins.hidden = settings.margins !== 'custom';
    bookletHint.hidden = !settings.booklet;
    reset.hidden = isPlain(settings) && !settings.grayscale;
  };
  const readSettings = () => {
    // the flip the rows were showing before this read: while a booklet is on
    // they show its short edge, which is not the person's own flip to read
    const flipWasBooklet = settings.booklet;
    settings.paper = paper.value as PrintSettings['paper'];
    settings.orientation = orientation.value as PrintSettings['orientation'];
    const grid = clampGrid(numberIn(across, 1), numberIn(down, 1));
    settings.across = grid.across;
    settings.down = grid.down;
    // a stepper never leaves a number the sheet cannot hold: it is put back
    if (numberIn(across, 0) !== grid.across) across.value = shownNumber(grid.across);
    if (numberIn(down, 0) !== grid.down) down.value = shownNumber(grid.down);
    showSheetCount();
    settings.order = order.value as PrintSettings['order'];
    settings.border = border.checked;
    settings.booklet = booklet.checked;
    settings.scale = scale.value as PrintSettings['scale'];
    const pct = parseNumber(percent.value);
    if (pct !== null && pct >= 10 && pct <= 400) settings.percent = pct;
    settings.scaleOnly = scaleFor.value === 'some' ? scaleRange.value.trim() : '';
    settings.margins = margins.value as PrintSettings['margins'];
    settings.pageScaling = pageScaling.value as PrintSettings['pageScaling'];
    // while a booklet is on, the rows show its short edge rather than the
    // printer's own flip, so there is nothing of the person's to read there:
    // their flip stays as it was, and the job asks for the short edge itself
    if (!flipWasBooklet) settings.duplex = duplex.value();
    settings.autoRotate = autoRotate.checked;
    settings.autoCenter = autoCenter.checked;
    settings.grayscale = grayscaleBox.checked;

    const read = (input: HTMLInputElement, was: number) => {
      const v = parseNumber(input.value);
      return v !== null && v >= 0 && v < 200 ? fromShown(v) : was;
    };
    settings.custom = { top: read(mTop, settings.custom.top), right: read(mRight, settings.custom.right), bottom: read(mBottom, settings.custom.bottom), left: read(mLeft, settings.custom.left) };
    enable();
  };

  // --- saving toner ----------------------------------------------------------
  const tonerChoice = h('select', { class: 'field-input print-toner', 'aria-label': t('Save toner') },
    new Option(t('Off'), 'off'),
    new Option(t('Lighter colours'), 'light'),
    new Option(t('Text and lines only'), 'text')) as HTMLSelectElement;
  const tonerHint = h('p', { class: 'field-hint' });
  const tonerHints: Record<TonerMode, string> = {
    off: t('Prints the pages as they are.'),
    light: t('Coloured areas print much lighter; text and lines stay dark.'),
    text: t('Prints in black and white, leaving out coloured areas and shading.'),
  };
  let toner: TonerMode = 'off';
  const tonerHintText = () => { tonerHint.textContent = tonerHints[toner]; };
  tonerChoice.addEventListener('change', () => {
    toner = tonerChoice.value as TonerMode;
    rememberToner(toner);
    tonerHintText();
    void drawPage();
  });
  // --- the window ------------------------------------------------------------
  const range = pageRange({
    pageCount: total(),
    current,
    selected: picked,
    value: { mode: hasPicked ? 'selected' : 'all' },
    inputClass: 'print-range',
    summary: (value) => t('{count, plural, one {# page will print.} other {# pages will print.}}', { count: value.count }),
    onChange: () => update(),
  });
  // The cursor starts in the pages field, not in Copies: the first typing box in
  // the window used to be the copy count, so a typed page range landed there and
  // Enter sent the job with three copies of everything.
  (range.el.querySelector('.page-range-field') as HTMLElement | null)?.setAttribute('data-autofocus', '');
  const update = () => {
    error.textContent = '';
    chosen = range.value().pages;
    showProgress();
    void drawPage();
  };

  // Foxit's window puts the driver's own buttons and a row of print flags in
  // the printer block. What this window can do there it does; a command it
  // cannot do is not drawn at all, because a button that is always greyed out
  // reads as a broken window rather than as an honest "not yet".
  const printerGroup = h('section', { class: 'print-group' },
    h('h3', { class: 'print-heading' }, t('Printer')),
    // The printer's name on a line of its own. Beside two buttons in a 198px
    // column the select was left 22px wide, and a 22px select draws its arrow
    // and nothing else - which is how the printer it would print to came to be
    // nowhere on screen.
    h('div', { class: 'print-printer-row' }, printerSelect),
    printerState,
    h('div', { class: 'print-printer-actions' }, preferences, properties),
    // copies and the order of the copies, on one line, both readable at once
    h('div', { class: 'print-row print-wide-row print-copies-row' },
      h('span', { class: 'print-row-label' }, t('Copies')),
      h('span', { class: 'print-row-controls print-copies-controls' },
        h('span', { class: 'print-copies-step' },
          copies,
          h('span', { class: 'print-step-buttons' },
            h('button', { class: 'btn small print-copies-up', type: 'button', 'aria-label': t('More copies'), title: t('More copies') }, '▲'),
            h('button', { class: 'btn small print-copies-down', type: 'button', 'aria-label': t('Fewer copies'), title: t('Fewer copies') }, '▼'))),
        collateChoice)),
    h('div', { class: 'print-row print-wide-row print-duplex-row' }, h('span', { class: 'print-row-label' }, t('Duplex mode')), duplex.el),
    // the picture that explains the flip, under the choice it explains
    h('div', { class: 'print-flip-row' }, flipArt),
    h('p', { class: 'field-hint print-duplex-note' }, t('If the printer can’t print on both sides, it prints one side.')),
    h('div', { class: 'print-flags' }, toFileButton),
    toFileNote,
    printerNote);
  (printerGroup.querySelector('.print-copies-up') as HTMLElement).addEventListener('click', () => stepCopies(1));
  (printerGroup.querySelector('.print-copies-down') as HTMLElement).addEventListener('click', () => stepCopies(-1));
  const rangeGroup = h('section', { class: 'print-group' },
    h('h3', { class: 'print-heading' }, t('Print Range')),
    range.el);
  const pageGroup = h('section', { class: 'print-group' },
    h('h3', { class: 'print-heading' }, t('Page Setting')),
    wideRow(t('Paper'), paper),
    wideRow(t('Orientation'), orientation),
    row(t('Margins'), margins),
    customMargins,
    row(t('Page scaling'), pageScaling),
    h('label', { class: 'print-check print-check-auto-rotate' }, autoRotate, h('span', {}, t('Auto-Rotate'))),
    h('label', { class: 'print-check print-check-auto-center' }, autoCenter, h('span', {}, t('Auto-Center'))),
    h('p', { class: 'field-hint print-auto-note' }, t('A page lying the other way to the paper is turned to fit it, and a page smaller than the paper sits in the middle of it.')),
    previewSize);
  const handlingGroup = h('section', { class: 'print-group' },
    h('h3', { class: 'print-heading' }, t('Print Handling')),
    // the scale row takes the column's whole width: beside a 104px label the
    // select was left 22px wide and showed an arrow where "Fit to page" was
    h('div', { class: 'print-row print-scale-row' },
      h('span', { class: 'print-row-label' }, t('Scale')),
      h('span', { class: 'print-row-controls' }, scale, percent, h('span', { class: 'print-unit' }, '%'))),
    wideRow(t('Scale applies to'), scaleFor),
    scaleRange,
    h('div', { class: 'print-row print-wide-row print-grid-row' },
      h('span', { class: 'print-row-label' }, t('Pages per sheet')),
      h('span', { class: 'print-row-controls print-grid-controls' },
        // one compound control: the two fields touch, so it reads as "2 × 1"
        // rather than as two settings that happen to be near each other
        h('span', { class: 'print-grid-unit' },
          h('label', { class: 'print-grid-cell' },
            h('span', { class: 'print-grid-label' }, t('Across')), across),
          h('span', { class: 'print-grid-times' }, '×'),
          h('label', { class: 'print-grid-cell' },
            h('span', { class: 'print-grid-label' }, t('Down')), down)),
        sheetCount)),
    h('div', { class: 'print-row print-wide-row' },
      h('span', { class: 'print-row-label' }, t('Page order')),
      h('span', { class: 'print-row-controls' }, order)),
    h('label', { class: 'print-check' }, border, h('span', {}, t('Border around each page'))),
    h('label', { class: 'print-check' }, booklet, h('span', {}, t('Print as a booklet'))),
    bookletHint,
    reset);
  // Print as grayscale, and Print as image as what it is: the page is always
  // printed as a picture of itself, so that flag is shown on and not as a switch.
  const grayscaleBox = h('input', { type: 'checkbox', class: 'print-grayscale' }) as HTMLInputElement;
  const asImageBox = h('input', { type: 'checkbox', class: 'print-as-image' }) as HTMLInputElement;
  asImageBox.checked = true;
  asImageBox.disabled = true;
  const outputGroup = h('section', { class: 'print-group' },
    h('h3', { class: 'print-heading' }, t('Output')),
    row(t('Save toner'), tonerChoice),
    tonerHint,
    h('label', { class: 'print-check print-check-grayscale' }, grayscaleBox, h('span', {}, t('Print as grayscale'))),
    h('p', { class: 'field-hint print-grayscale-note' }, t('Every colour is turned to grey before printing, keeping its light and dark. The PDF itself isn’t changed.')),
    // Print as image is what this window has always done, so it is shown as it
    // is - on, and not a switch that could turn the truth off
    h('label', { class: 'print-check print-check-as-image' }, asImageBox, h('span', {}, t('Print as image'))),
    h('p', { class: 'field-hint print-as-image-note' }, t('Always on: every page InkLeaf prints is already a picture of the page, drawn at 200 dpi.')),
    error);
  // two columns of settings, as Foxit's window has: the first reads down the
  // printer, the pages and the paper; the second the handling and the output
  // Foxit's window is two halves: the printer, the range and the handling on
  // the left, and the page's own settings beside the preview on the right,
  // where Foxit keeps its orientation block.
  // The columns have to be balanced, because the settings column may not
  // scroll: the printer and the range on one side, the handling, the output and
  // the page's own settings on the other. Putting four blocks down one side was
  // 81px too tall at 1440x960 and 274px too tall at 1280x720.
  // Foxit's window is three columns of settings with the page beside them: the
  // printer and the range, then the handling and the output, then the page's own
  // settings, and the preview on the right.
  const options = h('div', { class: 'print-options' },
    // the printer column now carries the flip picture, so the print range moves
    // to the third column and the three columns stay inside the window
    h('div', { class: 'print-col' }, printerGroup),
    h('div', { class: 'print-col' }, handlingGroup, outputGroup),
    h('div', { class: 'print-col' }, pageGroup, rangeGroup));

  options.addEventListener('input', (e) => {
    touched = true;
    if (e.target === scaleRange || e.target === across || e.target === down || (e.target as HTMLElement).classList.contains('print-margin') || e.target === percent) {
      readSettings();
      void drawPage();
    }
  });
  options.addEventListener('change', () => {
    touched = true;
    const paperBefore = inches();
    readSettings();
    if (inches() !== paperBefore) showSettings();
    // grey is put into the pages themselves, so they are drawn again when
    // that choice changes rather than only laid out again
    if (pages.grey !== settings.grayscale) pages.setGrey(settings.grayscale);
    writePrinterSettings();
    void drawPage();
  });
  reset.addEventListener('click', () => {
    // what the person chose here is not overwritten by what was remembered
    touched = true;
    Object.assign(settings, { ...DEFAULT_SETTINGS, custom: { ...DEFAULT_SETTINGS.custom } });
    showSettings();
    void drawPage();
  });

  showSettings();
  tonerChoice.value = rememberedToner();
  toner = tonerChoice.value as TonerMode;
  tonerHintText();
  showCounter();
  showProgress();
  showFacts();

  // the copy is made while the window is open; the window says how far it has got
  pages.changed = () => {
    showProgress();
    showCounter();
    if (pages.fingerprint && !touched && !printerHasOwn) {
      // the settings remembered for this document, now that the copy names it,
      // unless this printer already said what it wants
      Object.assign(settings, rememberedSettings(doc.path, pages.fingerprint));
      showSettings();
    }
    // the page the window was waiting for has landed, or the sheet on show is not
    // the one on the canvas: draw it. This used to ask only whether the page on
    // show had a picture and the canvas was of another page, so a sheet waiting
    // for its second page was never drawn again and stayed on the side before
    if (showKey() !== painted) void drawPage();
  };

  const answer = await modal({
    // The window says which document it will print: with three PDFs open it was
    // the one thing it did not say.
    title: t('Print — {name}', { name: doc.name }),
    size: 'xl',
    remember: 'print',
    body: h('div', { class: 'print-dialog' }, options, pane),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Print…'), value: 'print', primary: true }],
    validate: async (value) => {
      if (value !== 'print') return true;
      readSettings();
      range.commit();
      update();
      if (settings.scaleOnly && !scaledPages(settings, total())) {
        error.textContent = t('Check the pages the scale applies to.');
        scaleRange.focus();
        return false;
      }
      if (!chosen.length) {
        range.focus();
        return false;
      }
      // nothing is printed before every chosen page is made - and only the
      // chosen ones are made: the window stays open, says which page it is
      // on, and finishes the job by itself
      if (!pages.ready(chosen)) {
        if (!waitingToPrint) {
          waitingToPrint = true;
          showProgress();
          void pages.all(chosen).then(() => {
            if (waitingToPrint) {
              waitingToPrint = false;
              handle?.close('print');
            }
          });
        }
        return false;
      }
      // Everything is chosen and every page is made: this is the job. It goes
      // out from here, while the window is still on screen, so a printer that
      // refuses it says so in the window that asked - with the person's paper,
      // their copies and their printer still in front of them.
      const pickedJob: Picked = {
        pages: chosen,
        settings: { ...settings },
        deviceName,
        copies: Math.max(1, Math.min(999, Math.round(numberIn(copies, 1)))),
        collate,
        toFile,
        urls: toner === 'off' ? undefined : await Promise.all(Array.from({ length: total() }, (_, i) => (chosen.includes(i) ? tonerUrl(toner, i).catch(() => '') : Promise.resolve('')))),
      };
      if (send) {
        error.textContent = '';
        try {
          await send(pickedJob);
        } catch (err) {
          // the window stays open, and says what the printer said
          error.textContent = err instanceof Error ? err.message : String(err);
          error.scrollIntoView({ block: 'nearest' });
          waitingToPrint = false;
          showProgress();
          return false;
        }
        rememberSettings(doc.path, pages.fingerprint, pickedJob.settings);
      }
      pickedOut = pickedJob;
      return true;
    },
    onOpen: (_close, own) => {
      handle = own;
      // the page on show first, then the rest: the copy is made from here, so
      // the window is already on screen when any of it starts
      void loadPrinters();
      // a printer that goes offline, runs out of paper or is paused while the
      // window is open says so here, without closing it to find out
      stateTimer = window.setInterval(() => {
        if (!waitingToPrint) void rereadPrinterState();
      }, 6000);
      void drawPage();
      void prepare()
        .then(() => drawPage())
        .catch((err) => {
          pages.error = err instanceof Error ? err.message : String(err);
          showProgress();
        });
    },
  });
  window.clearInterval(stateTimer);
  pages.stopped = true;
  waitingToPrint = false;
  drawing++;
  // a job that was already sent is not sent again; a window that closed without
  // one (the phone path, or a caller that sends for itself) still answers with it
  if (answer !== 'print') return null;
  if (pickedOut) return pickedOut;
  return {
    pages: chosen,
    settings: { ...settings },
    deviceName,
    copies: Math.max(1, Math.min(999, Math.round(numberIn(copies, 1)))),
    collate,
    toFile,
    urls: toner === 'off' ? undefined : await Promise.all(Array.from({ length: total() }, (_, i) => (chosen.includes(i) ? tonerUrl(toner, i).catch(() => '') : Promise.resolve('')))),
  };
}

/** For tests and the curious: the paper sizes InkLeaf knows, in millimetres. */
export const PAPERS = PAPER_MM;
