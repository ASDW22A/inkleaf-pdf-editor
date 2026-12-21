// SPDX-License-Identifier: GPL-3.0-or-later
// XFA forms: the kind many government, tax and immigration forms still use.
//
// An XFA form isn't drawn like an ordinary PDF. Its pages, fields and layout
// are described in XML inside the file, and the PDF pages themselves only
// hold a "Please wait…" message for readers that can't do XFA. pdf.js can
// lay the XML out as HTML (with enableXfa, see pdf.ts), and that's what's
// shown here, over each page, with real fields to type into, tick and pick.
//
// What's typed goes into pdf.js's annotation storage. Saving hands that back
// to pdf.js, which writes it into the form's data inside the file, so it
// stays a proper XFA form that the office it's for can still read
// (exporter.ts). "Save as a regular PDF" instead prints the filled pages to an
// ordinary PDF, which every InkLeaf tool can then work on.
//
// The form's own scripts (sums that fill themselves in, fields that show and
// hide, its Validate button) run in a sandbox: xfa/scripting.ts.

import { XfaLayer, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import { t } from '../shared/i18n';
import type { EditorDoc } from './document';
import { h, icon } from './ui';
import type { PageView } from './viewer';
import { FormScripts, scriptsOf, type FormPackets } from './xfa/scripting';
import { showablePictures } from './xfa/tiff';
import { logCaught } from './debug-log';

/** The document's XFA form, or null if it's an ordinary PDF. */
export function xfaOf(doc: EditorDoc | null | undefined): PDFDocumentProxy | null {
  const pdf = doc?.sources.get(doc.mainSource)?.pdf;
  return pdf?.isPureXfa ? pdf : null;
}

/** Links in a form open in the browser, never inside InkLeaf. */
const linkService = {
  addLinkAttributes(link: HTMLAnchorElement, url: string) {
    link.href = url;
    link.rel = 'noopener noreferrer nofollow';
    link.target = '_blank';
  },
};

/** The parts of pdf.js's annotation storage that hold a form's answers. */
interface AnnotationStore {
  getRawValue?(key: string): unknown;
  setValue?(key: string, value: unknown): void;
  remove?(key: string): void;
  /** What a save serializes: `map` is field id → answer, and null when nothing is typed. */
  serializable?: { map?: Map<string, unknown> | null } | null;
}

/** An answer as a value of its own, so a snapshot of it can't change with the next keystroke. */
function copyAnswer(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

const xfaOfPage = new WeakMap<PDFPageProxy, Promise<unknown>>();
function pageXfa(page: PDFPageProxy) {
  let found = xfaOfPage.get(page);
  if (!found) {
    // TIFF pictures (a logo, often) made showable first
    found = page.getXfa().then((html) => showablePictures(html));
    xfaOfPage.set(page, found);
  }
  return found;
}

/**
 * Many forms carry a red "JavaScript has been disabled, please enable it"
 * line that their own scripts hide in Acrobat. InkLeaf doesn't run form
 * scripts, and there's nothing for anyone to turn on, so the line is hidden
 * here too. The note bar (XfaBar) says what does and doesn't work instead.
 */
function hideScriptWarnings(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLElement>('.xfaDraw')) {
    const text = el.textContent ?? '';
    if (text.length > 400 || !/javascript/i.test(text) || !/disabl|enabl|activ/i.test(text)) continue;
    if (el.querySelector('input, select, textarea, button')) continue;
    el.style.visibility = 'hidden';
    el.dataset.inkleafHidden = '';
  }
}

/** Lays each page's XFA form over the page, and keeps it in step with the zoom. */
export class XfaPages {
  private built = new WeakMap<PageView, { div: HTMLDivElement; page: PDFPageProxy }>();
  /** The pages laid out now, so answers put back by undo can be shown again. */
  private shown: PageView[] = [];
  /** Typing rests this long before the next answer starts an undo step of its own. */
  private settleTimer = 0;
  /** The read of pdf.js's store that follows a keystroke. */
  private readTimer = 0;
  /** Documents whose form's own answers have been taken as their starting point. */
  private started = new WeakSet<EditorDoc>();

  constructor(
    private getDoc: () => EditorDoc | null,
    private onEdit: (doc: EditorDoc) => void,
    /** The form's scripts added or took away rows: it needs writing and laying out again. */
    private onStructure: (doc: EditorDoc) => void = () => undefined,
    /** A signature field of the form, drawn empty by pdf.js: its box goes in `el`. */
    private onSignatureField: (doc: EditorDoc, el: HTMLElement, field: string) => void = () => undefined,
    /** A button of the form asked to send it. */
    private onSubmit: (doc: EditorDoc, submit: { target: string; format: string }) => void = () => undefined,
  ) {}

  /** The form's scripts, started the first time one of its pages is shown. */
  scripts(doc: EditorDoc, pdf: PDFDocumentProxy): FormScripts {
    const running = scriptsOf(pdf);
    if (running) return running;
    const source = doc.sources.get(doc.mainSource);
    return new FormScripts(pdf, formPackets(source?.bytes ?? new Uint8Array()), {
      onEdit: () => this.onEdit(doc),
      onStructure: () => this.onStructure(doc),
      signatureField: (el, field) => this.onSignatureField(doc, el, field),
      onSubmit: (submit) => this.onSubmit(doc, submit),
    });
  }

  async layout(view: PageView): Promise<void> {
    const doc = this.getDoc();
    const pdf = xfaOf(doc);
    if (!doc || !pdf || !view.pdfPage || !view.viewport || view.ref.src !== doc.mainSource) return;
    const page = view.pdfPage;
    // Anything typed, ticked or picked is unsaved work. Heard on the page's
    // form container, in the capture phase, because the layer inside it is
    // built and replaced on every relayout: the container is the part that
    // stays. pdf.js writes the answer into its own store from a handler on
    // the field itself, so the read waits a moment (see record).
    if (!view.forms.dataset.xfaListening) {
      view.forms.dataset.xfaListening = '1';
      const changed = (e: Event) => this.record(e.type === 'change');
      view.forms.addEventListener('input', changed, true);
      view.forms.addEventListener('change', changed, true);
    }
    const viewport = view.viewport.clone({ dontFlip: true });
    const known = this.built.get(view);
    if (known && known.page === page && known.div.isConnected) {
      XfaLayer.update({ viewport, div: known.div } as never);
      return;
    }
    const xfaHtml = await pageXfa(page);
    if (!xfaHtml || view.pdfPage !== page) return;
    const div = document.createElement('div');
    view.forms.replaceChildren(div);
    XfaLayer.render({ viewport, div, xfaHtml: xfaHtml as never, annotationStorage: pdf.annotationStorage, linkService: linkService as never, intent: 'display' });
    // pdf.js sets the layer's own classes on the div it's given, replacing
    // anything we put there, so ours goes on after it has drawn.
    div.classList.add('page-xfa');
    hideScriptWarnings(div);
    this.scripts(doc, pdf).attach(div);
    this.start(doc, pdf);
    this.built.set(view, { div, page });
    if (!this.shown.includes(view)) this.shown.push(view);
  }

  /**
   * The form's own answers, once its scripts have read them, become where the
   * document starts: a form that arrived filled in has answers that are the
   * file's, not the person's, and an undo goes back to them.
   */
  private start(doc: EditorDoc, pdf: PDFDocumentProxy) {
    if (this.started.has(doc)) return;
    this.started.add(doc);
    const scripts = scriptsOf(pdf);
    if (!scripts) return;
    void scripts.ready.then(() => {
      if (!scripts.failed && doc.untouched) doc.adoptXfaAnswers(scripts.answers());
    });
  }

  /** The answers pdf.js is holding for this form, by field id. */
  private answersOf(pdf: PDFDocumentProxy): Record<string, unknown> {
    const answers: Record<string, unknown> = {};
    for (const [id, value] of XfaPages.held(pdf)) answers[id] = value;
    return answers;
  }

  /**
   * Every answer pdf.js holds, by field id. Its store keeps them in a private
   * Map: `serializable` is the only public way to see them all (this pdf.js
   * has no getAll), and there it is `{ map, hash, transfer }`, with map null
   * until something is typed. Values are copied, because pdf.js changes the
   * stored object in place as more is typed: a snapshot holding the object
   * itself would change along with it and never look different.
   */
  private static held(pdf: PDFDocumentProxy): [string, unknown][] {
    const store = XfaPages.store(pdf);
    const held = store?.serializable?.map;
    if (!(held instanceof Map)) return [];
    const answers: [string, unknown][] = [];
    for (const id of held.keys()) answers.push([id, copyAnswer(store?.getRawValue?.(id) ?? held.get(id))]);
    return answers;
  }

  /** pdf.js's own store of the answers: the one it saves and prints from. */
  private static store(pdf: PDFDocumentProxy): AnnotationStore | null {
    return (pdf.annotationStorage as unknown as AnnotationStore | undefined) ?? null;
  }

  /** Writes one answer into pdf.js's own store, or takes it out. */
  private static hold(pdf: PDFDocumentProxy, id: string, value: unknown, remove: boolean) {
    const store = XfaPages.store(pdf);
    if (!store) return;
    if (remove) store.remove?.(id);
    else store.setValue?.(id, value);
  }

  /**
   * Takes what was typed into the document as it happens, so the indicator,
   * the tab's dot, undo and the close prompt all know the answer is here.
   *
   * Read a moment after the event, not in it: pdf.js writes the answer into
   * its store from its own handler on the field, which runs after a capture
   * listener here, so reading there caught the keystroke before this one.
   */
  private record(now: boolean) {
    clearTimeout(this.readTimer);
    clearTimeout(this.settleTimer);
    this.readTimer = window.setTimeout(() => this.take(now), 0);
  }

  /** What pdf.js is holding now, into the document, as unsaved work. */
  private take(done: boolean) {
    const doc = this.getDoc();
    const pdf = xfaOf(doc);
    if (!doc || !pdf) return;
    doc.setXfaAnswers(this.answersOf(pdf));
    // a burst of typing is one undo step, but the document knows it is
    // unsaved from the first keystroke; a pick or a tick is a step of its own
    if (done) {
      doc.commit();
      doc.stopTyping();
      return;
    }
    doc.commitTyping();
    clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => this.getDoc()?.stopTyping(), 400);
  }

  /** Puts the document's answers back into pdf.js's storage (undo, redo) and shows them. */
  apply(doc: EditorDoc) {
    const pdf = xfaOf(doc);
    if (!pdf) return;
    const answers = doc.xfaAnswers;
    // the fields the document has something to say about: what pdf.js holds
    // now, and what the document's answers name. A form that arrived filled
    // in keeps its own data in the file, and an undo must not empty it.
    const held = XfaPages.held(pdf).map(([id]) => id);
    for (const id of held) if (!(id in answers)) XfaPages.hold(pdf, id, undefined, true);
    for (const [id, value] of Object.entries(answers)) XfaPages.hold(pdf, id, value, false);
    const touched = new Set([...held, ...Object.keys(answers)]);
    const scripts = this.scripts(doc, pdf);
    if (!scripts.failed) {
      // the form's scripts keep their own copy of every answer, and a save
      // writes theirs: they hear the change too, and put it back on the
      // fields. Undo must not only reach the field on screen, or the next
      // save would put the answer back.
      void scripts.applyAnswers(answers, touched);
      return;
    }
    // no scripts to show it: lay the pages out again, and pdf.js reads its
    // store as it draws each field
    this.shown = this.shown.filter((view) => this.built.get(view)?.div.isConnected);
    for (const view of this.shown) {
      this.built.delete(view);
      void this.layout(view);
    }
  }
}

/**
 * What's been done to an XFA form that an XFA form can't hold: comments,
 * drawings, stamps, headers and footers, page changes. Those need a regular
 * PDF copy (Save as a Regular PDF). Null if there's nothing.
 */
export function xfaUnsaveable(doc: EditorDoc): string | null {
  const source = doc.sources.get(doc.mainSource);
  if (!source) return null;
  const pages = doc.pages;
  const pagesChanged = pages.length !== source.pages.length
    || pages.some((p, i) => p.src !== doc.mainSource || p.index !== i || p.rotation);
  const marked = pages.some((p) => doc.annots(p.id).length);
  const decor = doc.decor;
  const decorated = !!(decor.watermark || decor.numbers || decor.header || decor.footer);
  return pagesChanged || marked || decorated || doc.outline ? 'changed' : null;
}

/**
 * A small copy of one page of the form, for the page thumbnails: laid out as
 * printed, with the answers so far, and nothing in it can be clicked.
 */
export async function xfaThumbnail(pdf: PDFDocumentProxy, page: PDFPageProxy, scale: number): Promise<HTMLElement> {
  const wrap = document.createElement('div');
  wrap.className = 'thumb-xfa';
  wrap.setAttribute('aria-hidden', 'true');
  const div = document.createElement('div');
  wrap.append(div);
  const viewport = page.getViewport({ scale }).clone({ dontFlip: true });
  XfaLayer.render({ viewport, div, xfaHtml: (await pageXfa(page)) as never, annotationStorage: pdf.annotationStorage, linkService: linkService as never, intent: 'print' });
  hideScriptWarnings(div);
  for (const el of div.querySelectorAll<HTMLElement>('input, select, textarea, button, a')) el.tabIndex = -1;
  void scriptsOf(pdf)?.paintBarcodes(div);
  return wrap;
}

/** The parts of the form its scripts need, read from the file. */
async function formPackets(bytes: Uint8Array): Promise<FormPackets> {
  const { readPackets } = await import('./xfa-data');
  const packets = await readPackets(bytes);
  const template = packets.get('template');
  if (!template) throw new Error('The form has no template');
  return { template, datasets: packets.get('datasets') ?? '', config: packets.get('config') };
}

/**
 * The filled form as a PDF that's still an XFA form, the answers written into
 * it. With nothing typed since it was opened (just after its data was
 * imported, say), the file as it is already has every answer, and pdf.js
 * can't save a form nobody has touched, so it's returned unchanged.
 */
export async function saveXfa(pdf: PDFDocumentProxy, original: Uint8Array, beforeWrite?: () => void): Promise<Uint8Array> {
  // with its scripts running, the engine has every answer, and whatever the
  // scripts keep in the data too: that's what goes in
  const scripts = scriptsOf(pdf);
  if (scripts && !scripts.failed) {
    // The form's own checks run here: on the field being typed in, then its
    // preSave. A form that refuses the change says so, and then nothing is
    // written: the save ends with what the form said, rather than waiting on a
    // box the person may never see, with the spinner behind it.
    const stopped = await scripts.saving(async () => {
      await scripts.flush();
      await scripts.before('preSave');
    });
    if (stopped) throw new Error(t('The form stopped the save. {message}', { message: stopped }));
    // the form has finished its checks and is about to be written: this is the
    // last moment the document's state and the bytes are the same thing
    beforeWrite?.();
    const datasets = await scripts.datasets();
    if (datasets) {
      const { core } = await import('./core');
      return core.xfaSetData(original, datasets);
    }
  }
  beforeWrite?.();
  if (!pdf.annotationStorage.size) return original.slice();
  return pdf.saveDocument();
}

/**
 * The form's own fonts, as CSS, so a printed copy looks like the form and
 * not like the system's stand-ins. pdf.js keeps their data because InkLeaf
 * opens files with fontExtraProperties (pdf.ts).
 */
function fontRules(pdf: PDFDocumentProxy): string {
  const objects = (pdf as unknown as { _transport?: { commonObjs?: Iterable<[string, unknown]> } })._transport?.commonObjs;
  const rules: string[] = [];
  if (!objects) return '';
  try {
    for (const [, font] of objects) {
      const rule = (font as { createFontFaceRule?: () => string | null })?.createFontFaceRule?.();
      if (rule) rules.push(rule);
    }
  } catch (err) {
    logCaught('xfa.ts fontRules', err);
    // a pdf.js that keeps these differently: the system's fonts stand in
  }
  return rules.join('\n');
}

/** A blob: picture as a data: one, so it survives being printed elsewhere. */
async function inline(url: string): Promise<string> {
  const blob = await (await fetch(url)).blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => resolve(url);
    reader.readAsDataURL(blob);
  });
}

/** Writes what's been typed, ticked and picked into the HTML itself, so it prints. */
function freezeValues(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLInputElement>('input')) {
    if (el.type === 'checkbox' || el.type === 'radio') {
      if (el.checked) el.setAttribute('checked', '');
      else el.removeAttribute('checked');
    } else {
      el.setAttribute('value', el.value);
    }
  }
  for (const el of root.querySelectorAll('textarea')) el.textContent = el.value;
  for (const el of root.querySelectorAll('select')) {
    for (const option of el.options) {
      if (option.selected) option.setAttribute('selected', '');
      else option.removeAttribute('selected');
    }
  }
}

/** Points to CSS pixels: what the HTML is laid out in, at true size. */
const PX = 96 / 72;

/**
 * The filled form as an ordinary PDF: each page laid out as it shows on
 * screen, with the form's fonts, then printed to a page of exactly its size.
 * Text stays text, so it can be searched, copied and edited afterwards.
 */
export async function xfaToRegularPdf(pdf: PDFDocumentProxy, htmlToPdf: (html: string) => Promise<Uint8Array>): Promise<Uint8Array> {
  const css = await (await fetch('./vendor/pdfjs/xfa.css')).text();
  const pages: string[] = [];
  const sizes: string[] = [];
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden';
  document.body.append(holder);
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: PX }).clone({ dontFlip: true });
      const xfaHtml = await showablePictures(await page.getXfa());
      const div = document.createElement('div');
      holder.replaceChildren(div);
      XfaLayer.render({ viewport, div, xfaHtml: xfaHtml as never, annotationStorage: pdf.annotationStorage, linkService: linkService as never, intent: 'print' });
      hideScriptWarnings(div);
      freezeValues(div);
      await scriptsOf(pdf)?.paintBarcodes(div);
      // this copy is for paper: what's only for paper shows, what's only for the screen doesn't
      for (const el of div.querySelectorAll('.xfaPrintOnly')) el.classList.remove('xfaPrintOnly');
      await scriptsOf(pdf)?.markPrintParts(div);
      for (const img of div.querySelectorAll('img')) {
        if (img.src.startsWith('blob:')) img.setAttribute('src', await inline(img.src));
      }
      const w = viewport.width / PX, h = viewport.height / PX;
      sizes.push(`@page p${n} { size: ${w}pt ${h}pt; margin: 0; }`);
      pages.push(`<section class="sheet" style="page: p${n}; width: ${viewport.width}px; height: ${viewport.height}px">${div.outerHTML}</section>`);
    }
  } finally {
    holder.remove();
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
${fontRules(pdf)}
${css}
${sizes.join('\n')}
html, body { margin: 0; padding: 0; background: #fff; }
.sheet { position: relative; overflow: hidden; break-after: page; }
.sheet:last-child { break-after: auto; }
.xfaLayer { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
/* parts of the form only for the screen keep their place, but aren't printed */
[data-xfa-print="never"], [data-xfa-print="never"] * { visibility: hidden !important; }
/* on paper, fields look like the form: no blue fill, no red "required" box */
.xfaLayer *:required { outline: none; }
.xfaTextfield, .xfaSelect { background-image: none; }
</style></head><body>${pages.join('')}</body></html>`;
  return htmlToPdf(html);
}

// --- Find -------------------------------------------------------------------------------------
// An XFA page has no text positions for the usual search (text-finder.ts),
// so Find looks through the form's own words: the same HTML laid out off
// screen to count the hits on every page, and the HTML on screen to mark
// them. Both come from the same layout, so the nth hit is the same place.

/** The visible bits of text in a laid-out XFA page, in reading order. */
function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest('[data-inkleaf-hidden], select, style, script')
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  });
  const found: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n as Text).data.trim()) found.push(n as Text);
  }
  return found;
}

function hitsIn(text: string, needle: string, matchCase: boolean): number[] {
  const hay = matchCase ? text : text.toLowerCase();
  const at: number[] = [];
  for (let i = hay.indexOf(needle); i !== -1 && needle; i = hay.indexOf(needle, i + needle.length)) at.push(i);
  return at;
}

/** How many times the words turn up on one page of the form. `needle` is lower case unless matchCase. */
export async function xfaCount(pdf: PDFDocumentProxy, index: number, needle: string, matchCase: boolean): Promise<number> {
  const page = await pdf.getPage(index + 1);
  const div = document.createElement('div');
  const viewport = page.getViewport({ scale: 1 }).clone({ dontFlip: true });
  XfaLayer.render({ viewport, div, xfaHtml: (await pageXfa(page)) as never, annotationStorage: pdf.annotationStorage, linkService: linkService as never, intent: 'display' });
  hideScriptWarnings(div);
  let count = 0;
  for (const node of textNodes(div)) count += hitsIn(node.data, needle, matchCase).length;
  return count;
}

/** Where each hit is on a page shown on screen, as boxes on the screen. */
export function xfaHitBoxes(root: HTMLElement, needle: string, matchCase: boolean): DOMRect[][] {
  const boxes: DOMRect[][] = [];
  for (const node of textNodes(root)) {
    for (const at of hitsIn(node.data, needle, matchCase)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      boxes.push([...range.getClientRects()]);
    }
  }
  return boxes;
}

// --- Note bar ---------------------------------------------------------------------------------

/**
 * A small note over the pages while an XFA form is open: that it's an XFA
 * form, what works, and one click to a regular copy for everything else.
 */
export class XfaBar {
  private el: HTMLElement;
  private dismissed = new WeakSet<EditorDoc>();
  private doc: EditorDoc | null = null;

  constructor(host: HTMLElement, onRegular: () => void) {
    const regular = h('button', { class: 'xfa-bar-btn' }, t('Save as a Regular PDF…'));
    const close = h('button', { class: 'xfa-bar-close', title: t('Hide'), 'aria-label': t('Hide') }, icon('x'));
    this.el = h('div', { class: 'xfa-bar', role: 'note', hidden: true },
      icon('file-text'),
      h('span', { class: 'xfa-bar-text' },
        t('XFA form: type your answers and save as usual. Its own buttons, sums and checks work too.')),
      regular, close);
    regular.addEventListener('click', onRegular);
    close.addEventListener('click', () => {
      if (this.doc) this.dismissed.add(this.doc);
      this.el.hidden = true;
    });
    host.append(this.el);
  }

  update(doc: EditorDoc | null) {
    this.doc = doc;
    this.el.hidden = !doc || !xfaOf(doc) || this.dismissed.has(doc);
  }
}
