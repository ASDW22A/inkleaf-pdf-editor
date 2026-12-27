// SPDX-License-Identifier: GPL-3.0-or-later
import { scriptsOf } from './xfa/scripting';
import { t } from '../shared/i18n';
import { annotBounds, downThePage, newId } from './geometry';
import { fileLinksIn, isLink, sameLink } from './link-targets';
import { loadPdf, PageInfo, PDFDocumentProxy, readPageInfo } from './pdf';
import { hideAnnotations, otherMarksIn } from './other-marks';
import { noteFromFile, readNoteOpacities, readOwnMarks } from './own-marks';
import { isFiniteBox } from './mark-box';
import { movedPicture } from './placement';
import type { Annot, Attachment, Box, Decor, DocInfo, FormValue, LinkAnnot, LinkTarget, NoteAnnot, OtherAnnot, OutlineItem, PageRef, Snapshot } from './types';
import { logCaught } from './debug-log';
import { measureText } from './fonts';

/**
 * The page boxes, crops and rotations for a source.
 *
 * From the core, which reads the page tree and keeps nothing: asking pdf.js for
 * them means asking it for every page, and pdf.js keeps every page it is asked
 * for, for the life of the document (megabytes each on a long file). pdf.js is
 * the fallback for a file the core will not open, because a document that opens
 * today must still open.
 */
async function geometryOf(bytes: Uint8Array, pdf: PDFDocumentProxy): Promise<PageInfo[]> {
  try {
    const fromCore = await (await import('./core')).core.pageGeometry(bytes);
    // only when the core saw every page the file has: a file it reads partly -
    // an encrypted one comes back with no pages at all, a damaged one with
    // fewer - would otherwise open with pages missing, which is worse than
    // opening slowly
    if (fromCore.length === pdf.numPages) return fromCore;
  } catch {
    // the core could not read the page tree: fall back below
  }
  return readPageInfo(pdf);
}

export interface Source {
  id: string;
  name: string;
  /** Unencrypted bytes. Everything we save is built from these. */
  bytes: Uint8Array;
  pdf: PDFDocumentProxy;
  pages: PageInfo[];
}

export interface Asset {
  id: string;
  dataUrl: string;
  image: HTMLImageElement;
  width: number;
  height: number;
}

export type ChangeKind = 'pages' | 'annots' | 'forms' | 'xfa' | 'xfa-restored' | 'decor' | 'outline' | 'attachments' | 'all';

export interface ChangeDetail {
  kind: ChangeKind;
  /** Pages whose annotations changed, when kind is 'annots'. */
  pageIds?: string[];
}

const MAX_HISTORY = 200;

/**
 * How a protected PDF was locked. The protection only ever lived in the
 * file's own bytes, and everything saved here is built afresh, so a save that
 * means to keep it has to put it back.
 */
export interface Protection {
  /** What the file needs to open: '' for one that carried only an owner password. */
  userPassword: string;
  allowPrint: boolean;
  allowCopy: boolean;
  allowEdit: boolean;
}

export const NO_DECOR: Decor = { watermark: null, background: null, numbers: null, header: null, footer: null };

/** A document that says nothing about itself in its information dictionary. */
export const NO_INFO: DocInfo = { title: null, author: null, subject: null, keywords: null };

/** How a page's marks move when the page is given a new size: the scale, and the shift that centres them. */
interface Fit {
  fit: number;
  dx: number;
  dy: number;
}

/** A box, moved and scaled into the page's new space. */
function movedBox<T extends Box>(box: T, m: Fit): T {
  return { ...box, x: box.x * m.fit + m.dx, y: box.y * m.fit + m.dy, w: box.w * m.fit, h: box.h * m.fit };
}

/**
 * A mark, moved into the space of the page it is on after that page was given
 * a new size. What the page shows is scaled and centred, so its marks are too,
 * which keeps them on the words and in the places they were put on.
 */
function movedMark(annot: Annot, m: Fit): Annot {
  const along = (value: number, axis: 'x' | 'y') => value * m.fit + (axis === 'x' ? m.dx : m.dy);
  const moved: Record<string, unknown> = { ...annot };
  for (const key of ['x', 'y', 'w', 'h', 'x1', 'y1', 'x2', 'y2'] as const) {
    const value = (annot as unknown as Record<string, number | undefined>)[key];
    if (typeof value !== 'number') continue;
    moved[key] = key === 'x' || key === 'x1' || key === 'x2' ? along(value, 'x')
      : key === 'y' || key === 'y1' || key === 'y2' ? along(value, 'y')
        : value * m.fit;
  }
  const poly = (annot as { points?: [number, number][] }).points;
  if (poly) moved.points = poly.map(([px, py]) => [along(px, 'x'), along(py, 'y')]);
  const lines = (annot as { lines?: Box[] }).lines;
  if (lines) moved.lines = lines.map((box) => movedBox(box, m));
  const cover = (annot as { cover?: Box }).cover;
  if (cover) moved.cover = movedBox(cover, m);
  const native = (annot as { native?: Box }).native;
  if (native) moved.native = movedBox(native, m);
  const tip = (annot as { tip?: [number, number] }).tip;
  if (tip) moved.tip = [along(tip[0], 'x'), along(tip[1], 'y')];
  return moved as unknown as Annot;
}

function shallowEqual(a: object, b: object): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

/**
 * One open document. The PDF files themselves never change while you edit;
 * everything you do is recorded here and only baked into a new PDF on save.
 */
export class EditorDoc extends EventTarget {
  readonly sources = new Map<string, Source>();
  readonly assets = new Map<string, Asset>();
  readonly images = new Map<string, CanvasImageSource>();

  name = 'Untitled.pdf';
  path: string | null = null;
  mainSource = '';
  /**
   * An XFA form laid out again for its scripts (rows added, parts shown) is
   * opened from a copy made for showing it; saving starts from the file as it
   * was, so the form's own template goes back unchanged (xfa.ts saveXfa).
   */
  xfaSaveBase: Uint8Array | null = null;
  /** Set when the original file was password-protected or locked. */
  wasProtected = false;
  /** How the original was locked, when the file itself was encrypted: what a copy keeps. */
  protection: Protection | null = null;

  private state: Snapshot = { pages: [], annots: {}, forms: {}, xfa: {}, decor: NO_DECOR, outline: null, lang: null, attachments: [], info: NO_INFO };
  /** How many times a source's own bytes have been swapped, for a save's generation. */
  private sourceEdits = 0;
  /**
   * The sources each undo step was taken with. A source's own bytes can change
   * without a page or a mark changing - OCR adds a text layer to it - so a step
   * has to remember the sources too: without them the one edit Ctrl+Z could not
   * take back would be the text a scan was read into, and the only way out of
   * it would be to close without saving.
   */
  private sourceSteps: Map<string, Source>[] = [];
  /** The sources the file came with, and the ones last written out. */
  private openedSources!: Map<string, Source>;
  private savedSources!: Map<string, Source>;
  /** Set when the document exists nowhere on disk yet: made here, or restored. */
  private unsaved = false;
  /** A burst of typing is being folded into one undo step (see commitTyping). */
  private typing = false;
  private history: Snapshot[] = [];
  private cursor = -1;
  /**
   * Pages whose original comments now live in the editor as notes. Only on
   * these may the exporter drop the file's own comments; anywhere else they
   * are the only copy and have to be left alone.
   */
  private adoptedNotes = new Set<string>();
  /** Pages whose InkLeaf marks were read back from the file (own-marks.ts): the exporter redraws them. */
  private adoptedMarks = new Set<string>();
  /** Other apps' marks as they were in the file, by page id (other-marks.ts). */
  private othersFound = new Map<string, OtherAnnot[]>();
  /**
   * The file's own text-mark annotations (own-marks.ts), which the reader must
   * not draw: the marks are drawn here instead, at the same strength.
   */
  private ownAnnotations = new Set<string>();
  /** Pages whose links were read back from the file (link-targets.ts): the exporter replaces them. */
  private adoptedLinks = new Set<string>();
  /** The file's own links as they were, by page id, so a deleted one can go on save. */
  private linksFound = new Map<string, LinkAnnot[]>();
  /**
   * Display-only copies of sources, with the pictures the marks moved drawn
   * where they were dropped (projections.ts). The file is never changed: the
   * save re-applies the same placements to the source's own bytes.
   */
  private projections = new Map<string, { key: string; pdf: PDFDocumentProxy }>();
  private savedAt!: Snapshot;
  private openedAt!: Snapshot;
  /** The properties the file came with, to tell a save what was changed here. */
  private openedInfo!: DocInfo;

  static async open(bytes: Uint8Array, name: string, path: string | null): Promise<EditorDoc> {
    const doc = new EditorDoc();
    doc.name = name;
    doc.path = path;
    const source = await doc.addSource(bytes, name);
    doc.mainSource = source.id;
    doc.state.pages = source.pages.map((_, index) => ({ id: newId('p'), src: source.id, index, rotation: 0 }));
    // the file's own language and its own properties, so the properties panel
    // shows what the file says rather than a guess, and saving it again keeps
    // both
    const properties = await propertiesOf(bytes);
    doc.state.lang = properties.lang;
    doc.state.info = properties.info;
    doc.openedInfo = properties.info;
    // the files the PDF already carries, read from the file itself: the
    // Attachments window lists what a reader would see, and a save writes them
    // back, so attaching one and saving again doesn't quietly drop the rest
    doc.state.attachments = await attachmentsIn(source.pdf);
    doc.resetHistory();
    return doc;
  }

  /**
   * Picks up the sticky notes already in the file, so they can be read,
   * edited and deleted like any made here. Called once after opening; it
   * isn't an edit, so it doesn't make the document unsaved or undoable.
   */
  async adoptExistingNotes() {
    const notes = await this.notesIn(this.mainSource);
    if (!notes.size || this.history.length !== 1) return;
    const annots = { ...this.state.annots };
    const adopted = new Set(this.adoptedNotes);
    for (const page of this.state.pages) {
      const found = page.src === this.mainSource ? notes.get(page.index) : undefined;
      if (!found?.length) continue;
      annots[page.id] = [...(annots[page.id] ?? []), ...found];
      adopted.add(page.id);
    }
    this.adoptedNotes = adopted;
    this.state = { ...this.state, annots };
    this.resetHistory();
    this.emit({ kind: 'annots', pageIds: this.state.pages.map((p) => p.id) });
  }

  /**
   * Picks up the marks already in the file: InkLeaf's own from an earlier
   * save, and other apps' drawings, shapes and stamps, so they can be
   * edited or deleted. Called once after opening, like adoptExistingNotes;
   * if anything's been edited by the time they're read, they're left as
   * they are in the file.
   */
  async adoptExistingMarks() {
    const source = this.sources.get(this.mainSource);
    if (!source) return;
    const meta = await source.pdf.getMetadata().catch(() => null);
    // pdf.js hands the Info's own keys over as a Map
    const custom = (meta?.info as { Custom?: Map<string, unknown> | Record<string, unknown> } | undefined)?.Custom;
    const flagged = !!(custom instanceof Map ? custom.get('InkLeafMarks') : custom?.InkLeafMarks);
    const [own, others] = await Promise.all([
      flagged ? readOwnMarks(source.bytes) : Promise.resolve(null),
      otherMarksIn(source.pdf),
    ]);
    if (this.history.length !== 1 || (!own && !others.size)) return;

    // pictures first: each becomes an asset of this document
    const assetFor = new Map<string, string>();
    for (const [old, url] of own?.pictures ?? []) {
      try {
        assetFor.set(old, (await this.addAsset(url)).id);
      } catch {
        return; // a picture that won't load: leave every mark as drawn
      }
    }
    if (this.history.length !== 1) return;

    const annots = { ...this.state.annots };
    // Ids already in play, so a mark read back from the file cannot take one.
    const taken = new Set<string>();
    for (const page of this.state.pages) for (const a of this.state.annots[page.id] ?? []) taken.add(a.id);
    // The id in the file is the mark's own, and keeping it is what makes a mark
    // the same mark after a save: the selection, the undo history and the
    // properties panel all refer to it by that id. Only a file that carries the
    // same id twice gets a fresh one.
    const keep = (a: Annot): string => {
      const id = a.id && !taken.has(a.id) ? a.id : newId(a.type === 'image' ? 'img' : 'mk');
      taken.add(id);
      return id;
    };
    for (const page of this.state.pages) {
      if (page.src !== this.mainSource) continue;
      const mine = (own?.pages.get(page.index) ?? []).map((a): Annot => (
        a.type === 'image' ? { ...a, id: keep(a), asset: assetFor.get(a.asset) ?? a.asset } : { ...a, id: keep(a) }
      ));
      // a text mark is saved as a real PDF annotation too (exporter.ts), so it
      // comes back as somebody's annotation as well; the description above
      // already has it, and picking it up twice would double every highlight
      const mineBoxes = (own?.pages.get(page.index) ?? []).filter((a) => a.type === 'markup').map(annotBounds);
      const theirs = (others.get(page.index) ?? []).filter((t) => !mineBoxes.some((b) => sameBox(b, t)));
      if (own) this.adoptedMarks.add(page.id);
      if (theirs.length) this.othersFound.set(page.id, theirs);
      if (!mine.length && !theirs.length) continue;
      // their marks sit under ours, as they do in the file
      annots[page.id] = [...theirs, ...mine, ...(annots[page.id] ?? [])];
    }
    for (const id of own?.annotations ?? []) this.ownAnnotations.add(id);
    this.state = { ...this.state, annots, ...(own?.decor ? { decor: own.decor } : {}) };
    if (others.size || this.ownAnnotations.size) hideAnnotations(source.pdf, () => this.hiddenAnnotations());
    this.resetHistory();
    this.emit({ kind: 'all' });
  }

  /**
   * Picks up the links already in the file, so they can be followed, edited
   * and deleted like any made here. Called once after opening, like
   * adoptExistingNotes: if anything's been edited by the time they're read,
   * they're left exactly as they are in the file.
   *
   * A link the app cannot follow (a JavaScript action, a file to open, a
   * destination that no longer resolves) is not picked up at all, and so is
   * never rewritten.
   */
  async adoptExistingLinks() {
    const source = this.sources.get(this.mainSource);
    if (!source || this.history.length !== 1) return;
    const found = await fileLinksIn(source.pdf, {
      srcId: this.mainSource,
      pages: this.state.pages,
      place: (index, left, top) => {
        const page = this.state.pages.find((p) => p.src === this.mainSource && p.index === index);
        if (!page) return null;
        const down = downThePage(this.viewBox(page), this.displayRotation(page), left, top);
        return down === undefined ? { pageId: page.id } : { pageId: page.id, down };
      },
    });
    if (this.history.length !== 1 || !found.size) return;

    const annots = { ...this.state.annots };
    const adopted = new Set(this.adoptedLinks);
    for (const page of this.state.pages) {
      const here = found.get(page.id);
      if (!here?.length) continue;
      const links = here.map((l): LinkAnnot => ({
        id: newId('link'), type: 'link', ...l.box, target: l.target, border: l.border, fileRef: l.fileRef,
      }));
      annots[page.id] = [...(annots[page.id] ?? []), ...links];
      this.linksFound.set(page.id, links);
      adopted.add(page.id);
    }
    this.adoptedLinks = adopted;
    this.state = { ...this.state, annots };
    this.resetHistory();
    this.emit({ kind: 'annots', pageIds: [...found.keys()] });
  }

  /**
   * Picks up what pages that have just come in from another file carry, the way
   * opening a file does: InkLeaf's own marks read back from the copy's own
   * description (text boxes, pictures, drawn highlights), the marks other apps
   * left on those pages, and their links. Without this a pasted page arrives as
   * a picture of itself, with nothing on it that can be clicked or moved.
   *
   * `pages` are the pages just inserted from `srcId`, each one still saying
   * which page of that file it came from. Comments are not here: insertPages
   * adopts those as it puts the pages in.
   */
  async adoptPasted(srcId: string, pages: readonly PageRef[], options: { links?: boolean } = {}): Promise<void> {
    const source = this.sources.get(srcId);
    if (!source || !pages.length) return;
    const meta = await source.pdf.getMetadata().catch(() => null);
    const custom = (meta?.info as { Custom?: Map<string, unknown> | Record<string, unknown> } | undefined)?.Custom;
    const flagged = !!(custom instanceof Map ? custom.get('InkLeafMarks') : custom?.InkLeafMarks);
    const [own, others] = await Promise.all([
      flagged ? readOwnMarks(source.bytes) : Promise.resolve(null),
      otherMarksIn(source.pdf),
    ]);
    // pictures first: each one becomes an asset of this document
    const assetFor = new Map<string, string>();
    for (const [old, url] of own?.pictures ?? []) {
      try {
        assetFor.set(old, (await this.addAsset(url)).id);
      } catch {
        return; // a picture that won't load: leave these pages as they came in
      }
    }

    const annots = { ...this.state.annots };
    // ids already in play, so a mark read back from the copy cannot take one:
    // pasting into the file the pages came from meets the very same ids again
    const taken = new Set<string>();
    for (const page of this.state.pages) for (const a of this.state.annots[page.id] ?? []) taken.add(a.id);
    const keep = (a: Annot): string => {
      const id = a.id && !taken.has(a.id) ? a.id : newId(a.type === 'image' ? 'img' : 'mk');
      taken.add(id);
      return id;
    };

    let found = false;
    for (const page of pages) {
      const mine = (own?.pages.get(page.index) ?? []).map((a): Annot => (
        a.type === 'image' ? { ...a, id: keep(a), asset: assetFor.get(a.asset) ?? a.asset } : { ...a, id: keep(a) }
      ));
      // a text mark is saved as a real PDF annotation too, so it comes back as
      // somebody's annotation as well; the description above already has it
      const mineBoxes = (own?.pages.get(page.index) ?? []).filter((a) => a.type === 'markup').map(annotBounds);
      const theirs = (others.get(page.index) ?? []).filter((t) => !mineBoxes.some((b) => sameBox(b, t)));
      if (!mine.length && !theirs.length) continue;
      annots[page.id] = [...theirs, ...mine, ...(annots[page.id] ?? [])];
      found = true;
    }

    // then the links, which point at pages of the file they came from. A paste
    // that knows where each page came from repoints them itself and says so.
    const byIndex = new Map(pages.map((p) => [p.index, p] as const));
    const links = options.links === false ? new Map<string, { box: Box; border: LinkAnnot['border']; target: LinkAnnot['target']; fileRef: string }[]>() : await fileLinksIn(source.pdf, {
      srcId,
      pages: this.state.pages,
      place: (index, left, top) => {
        const page = byIndex.get(index);
        if (!page) return null;
        const down = downThePage(this.viewBox(page), this.displayRotation(page), left, top);
        return down === undefined ? { pageId: page.id } : { pageId: page.id, down };
      },
    });
    for (const page of pages) {
      const here = links.get(page.id);
      if (!here?.length) continue;
      annots[page.id] = [...(annots[page.id] ?? []), ...here.map((l): LinkAnnot => ({
        id: newId('link'), type: 'link', ...l.box, target: l.target, border: l.border, fileRef: l.fileRef,
      }))];
      found = true;
    }

    if (!found) return;
    this.state = { ...this.state, annots };
    this.emit({ kind: 'all' });
  }

  /** True when this page's links were read back in, so the saved file may replace them. */
  hasAdoptedLinks(pageId: string): boolean {
    return this.adoptedLinks.has(pageId);
  }

  /**
   * Changes where a link goes. The link keeps its id, and if the file came
   * with a different destination its own annotation is replaced on save.
   */
  setLinkTarget(pageId: string, id: string, target: LinkTarget) {
    const link = this.annots(pageId).find((a) => a.id === id);
    if (!link || link.type !== 'link') return;
    this.updateAnnot(pageId, { ...link, target });
    this.commit();
  }

  /**
   * The file's own links on one page that are no longer there, or that have
   * been changed: deleted, or edited into a link of ours. They are taken out
   * of the page on save, and a changed one is written again in its place.
   */
  deletedLinksOn(pageId: string): LinkAnnot[] {
    const found = this.linksFound.get(pageId);
    if (!found?.length) return [];
    const present = new Map<string, LinkAnnot>();
    for (const a of this.annots(pageId)) {
      if (isLink(a) && a.fileRef) present.set(a.fileRef, a);
    }
    return found.filter((original) => {
      const now = original.fileRef ? present.get(original.fileRef) : undefined;
      return !now || !sameLink(now, original);
    });
  }

  /**
   * True when a link on the page is ours to write: made here, or changed from
   * the one the file came with. A link still exactly as the file had it is
   * left alone, so another app's annotation is never rewritten for nothing.
   */
  linkNeedsWriting(pageId: string, link: LinkAnnot): boolean {
    if (!link.fileRef) return true;
    const original = this.linksFound.get(pageId)?.find((a) => a.fileRef === link.fileRef);
    return !original || !sameLink(link, original);
  }

  /** True when this page's InkLeaf marks were read back in, so the saved file redraws them. */
  hasAdoptedMarks(pageId: string): boolean {
    return this.adoptedMarks.has(pageId);
  }

  /** Other apps' marks deleted from the main file, by their object there. */
  /** Everything pdf.js must leave out of its drawing of the page (other-marks.ts). */
  hiddenAnnotations(): Set<string> {
    const hidden = this.deletedOthers();
    for (const id of this.ownAnnotations) hidden.add(id);
    return hidden;
  }

  deletedOthers(): Set<string> {
    const present = new Set<string>();
    for (const list of Object.values(this.state.annots)) for (const a of list) if (a.type === 'other') present.add(a.fileRef);
    const gone = new Set<string>();
    for (const list of this.othersFound.values()) for (const a of list) if (!present.has(a.fileRef)) gone.add(a.fileRef);
    return gone;
  }

  /** Other apps' marks deleted from one page, to take out of it on save. */
  deletedOthersOn(pageId: string): OtherAnnot[] {
    const found = this.othersFound.get(pageId);
    if (!found) return [];
    const gone = this.deletedOthers();
    return found.filter((a) => gone.has(a.fileRef));
  }

  /** True when the editor holds this page's original comments, so the saved file may replace them. */
  hasAdoptedNotes(pageId: string): boolean {
    return this.adoptedNotes.has(pageId);
  }

  /** Sticky-note comments in one source file, by zero-based page index. */
  async notesIn(srcId: string): Promise<Map<number, NoteAnnot[]>> {
    const source = this.sources.get(srcId);
    const found = new Map<number, NoteAnnot[]>();
    if (!source) return found;
    await Promise.all(source.pages.map(async (_, index) => {
      try {
        const page = await source.pdf.getPage(index + 1);
        const annots = (await page.getAnnotations({ intent: 'display' })) as (Parameters<typeof noteFromFile>[0] & { subtype?: string })[];
        // a comment as the file has it: its words, its author, the comment it
        // replies to and the review state it carries (own-marks.ts)
        const notes = annots.filter((a) => a.subtype === 'Text' && a.rect).map((a) => noteFromFile(a));
        if (notes.length) found.set(index, notes);
      } catch {
        // a page whose annotations can't be read just has no notes for us
      }
    }));
    // A comment's icon is as solid as it was saved, and that is its own
    // constant opacity: pdf.js doesn't hand /CA over for a comment, so the
    // file is read for it (own-marks.ts)
    const all = [...found.values()].flat();
    if (all.length) {
      const solid = await readNoteOpacities(source.bytes);
      for (const n of all) {
        const ca = n.fileRef ? solid.get(n.fileRef) : undefined;
        if (ca !== undefined) n.opacity = ca;
      }
    }
    return found;
  }

  /**
   * Swaps in new bytes for a source (OCR adds an invisible text layer). Page
   * ids stay the same, so marks are untouched; the swap is an undo step of its
   * own, so one Ctrl+Z puts the bytes that were there before back. A run of
   * them (OCR over several files) passes step: false and records one step at
   * the end, so the whole run is one thing to undo.
   */
  async replaceSource(srcId: string, bytes: Uint8Array, { step = true }: { step?: boolean } = {}) {
    const old = this.sources.get(srcId);
    if (!old) return;
    const pdf = await loadPdf(bytes);
    const pages = await geometryOf(bytes, pdf);
    this.sources.set(srcId, { ...old, bytes, pdf, pages });
    // the reader the old bytes were read by is not destroyed here: an undo
    // comes back to those bytes, and it needs that reader to draw them again
    // (it goes when the last step holding it is gone: forgetSources, destroy)
    this.clearProjection(srcId);
    await this.repointPictures(srcId);
    this.sourceEdits++;
    this.emit({ kind: 'all', pageIds: this.state.pages.map((p) => p.id) });
    if (step) this.recordStep();
    else this.dispatchEvent(new CustomEvent('history'));
  }

  /** Records the sources as they stand now as an undo step (see replaceSource). */
  commitSourceEdit() {
    this.recordStep();
  }

  /**
   * A moved picture's mark points at the place its picture sits in the source.
   * New bytes can move that picture or take it away, and the save refuses the
   * whole file when a picture isn't where it was said to be, so a mark whose
   * picture has gone goes too, out of the document and out of every undo step.
   */
  private async repointPictures(srcId: string) {
    const source = this.sources.get(srcId);
    if (!source) return;
    const pages = this.state.pages.filter((p) => p.src === srcId && this.annots(p.id).some((a) => a.type === 'image' && a.native));
    if (!pages.length) return;
    const { scanPageObjects } = await import('./object-scan');
    const gone = new Map<string, string[]>();
    for (const page of pages) {
      const proxy = await source.pdf.getPage(page.index + 1);
      const pictures = (await scanPageObjects(proxy)).filter((o) => o.kind === 'image' && !o.unavailable);
      const lost: string[] = [];
      for (const a of this.annots(page.id)) {
        if (a.type !== 'image' || !a.native) continue;
        const at = a.native;
        if (!pictures.some((o) => samePlace(o.box, at))) lost.push(a.id);
      }
      if (lost.length) gone.set(page.id, lost);
    }
    if (!gone.size) return;
    const drop = new Set([...gone.values()].flat());
    // the same input array always gives back the same output array, so a page
    // nobody touched keeps sharing its marks with every snapshot
    const trimmed = new Map<readonly Annot[], Annot[]>();
    const keep = (list: readonly Annot[]): Annot[] => {
      let out = trimmed.get(list);
      if (!out) {
        out = list.filter((a) => !drop.has(a.id));
        trimmed.set(list, out);
      }
      return out;
    };
    const strip = (snapshot: Snapshot): Snapshot => ({
      ...snapshot,
      annots: Object.fromEntries(Object.entries(snapshot.annots).map(([pageId, list]) => [pageId, keep(list)])),
    });
    this.state = strip(this.state);
    this.history = this.history.map(strip);
    this.savedAt = strip(this.savedAt);
    this.openedAt = strip(this.openedAt);
    this.emit({ kind: 'annots', pageIds: [...gone.keys()] });
  }

  /**
   * The program that made the file, as the file itself says. Read once from
   * the main source and kept: the properties panel shows it as a document
   * fact, and a fact has to come from the file rather than from this app's
   * own idea of what it wrote.
   */
  private producerCache: string | null | undefined;
  async producerName(): Promise<string | null> {
    if (this.producerCache !== undefined) return this.producerCache;
    const source = this.sources.get(this.mainSource);
    const meta = await source?.pdf.getMetadata().catch(() => null);
    const info = meta?.info as { Producer?: string } | undefined;
    this.producerCache = info?.Producer?.trim() || null;
    return this.producerCache;
  }

  /**
   * The PDF version the file declares ("1.7", "2.0"), as the file itself says.
   * A 1.3 file and a 2.0 file behave differently, so it is worth knowing which
   * one is open before wondering why something will not work.
   */
  private versionCache: string | null | undefined;
  async pdfVersion(): Promise<string | null> {
    if (this.versionCache !== undefined) return this.versionCache;
    const source = this.sources.get(this.mainSource);
    const meta = await source?.pdf.getMetadata().catch(() => null);
    const info = meta?.info as { PDFFormatVersion?: string } | undefined;
    this.versionCache = info?.PDFFormatVersion?.trim() || null;
    return this.versionCache;
  }

  async addSource(bytes: Uint8Array, name: string): Promise<Source> {
    const pdf = await loadPdf(bytes);
    const source: Source = { id: newId('s'), name, bytes, pdf, pages: await geometryOf(bytes, pdf) };
    this.sources.set(source.id, source);
    return source;
  }

  destroy() {
    // the sources the undo history is holding are destroyed with the document
    // too: a swapped-out source (OCR) has a reader of its own
    const sources = new Set<Source>(this.sources.values());
    for (const map of this.sourceSteps) for (const source of map.values()) sources.add(source);
    for (const source of sources) {
      // an XFA form's scripts stop with it
      scriptsOf(source.pdf)?.destroy();
      void source.pdf.loadingTask.destroy();
    }
    this.sources.clear();
    this.sourceSteps = [];
    for (const p of this.projections.values()) void p.pdf.loadingTask.destroy();
    this.projections.clear();
  }

  // --- display copies -------------------------------------------------------

  /** What the display copy of a source was made for, or '' if there is none. */
  projectionKey(srcId: string): string {
    return this.projections.get(srcId)?.key ?? '';
  }

  /** The file with its moved pictures drawn where the marks put them, for showing only. */
  projectionFor(srcId: string): PDFDocumentProxy | null {
    return this.projections.get(srcId)?.pdf ?? null;
  }

  /** Installs a display copy; false when it is the one already showing. */
  setProjection(srcId: string, key: string, pdf: PDFDocumentProxy): boolean {
    const old = this.projections.get(srcId);
    if (old?.key === key) return false;
    void old?.pdf.loadingTask.destroy();
    this.projections.set(srcId, { key, pdf });
    return true;
  }

  /** Drops a display copy, so the page is drawn from the source again; false when there was none. */
  clearProjection(srcId: string): boolean {
    const old = this.projections.get(srcId);
    if (!old) return false;
    this.projections.delete(srcId);
    void old.pdf.loadingTask.destroy();
    return true;
  }

  // --- reading -------------------------------------------------------------

  get pages(): readonly PageRef[] {
    return this.state.pages;
  }

  get attachments(): readonly Attachment[] {
    return this.state.attachments;
  }

  get forms(): Readonly<Record<string, FormValue>> {
    return this.state.forms;
  }

  get decor(): Decor {
    return this.state.decor;
  }

  get outline(): readonly OutlineItem[] | null {
    return this.state.outline;
  }

  page(id: string): PageRef | undefined {
    return this.state.pages.find((p) => p.id === id);
  }

  pageIndex(id: string): number {
    return this.state.pages.findIndex((p) => p.id === id);
  }

  annots(pageId: string): readonly Annot[] {
    return this.state.annots[pageId] ?? [];
  }

  info(page: PageRef): PageInfo {
    return this.sources.get(page.src)!.pages[page.index];
  }

  /** Total clockwise rotation the page is displayed with. */
  displayRotation(page: PageRef): number {
    return (((this.info(page).rotate + page.rotation) % 360) + 360) % 360;
  }

  /** The visible part of the page in user space: its crop, its resize, or the whole page. */
  viewBox(page: PageRef): Box {
    if (page.resize) {
      // a resized page is the size it was given, in the page's own unrotated
      // space: a portrait A4 page turned on its side takes the landscape box
      const sideways = this.displayRotation(page) % 180 !== 0;
      return sideways ? { x: 0, y: 0, w: page.resize.h, h: page.resize.w } : { x: 0, y: 0, w: page.resize.w, h: page.resize.h };
    }
    if (page.crop) return page.crop;
    const [x0, y0, x1, y1] = this.info(page).view;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  /** Page size as displayed (after rotation and crop), in points. */
  displaySize(page: PageRef): { width: number; height: number } {
    const box = this.viewBox(page);
    const sideways = this.displayRotation(page) % 180 !== 0;
    return sideways ? { width: box.h, height: box.w } : { width: box.w, height: box.h };
  }

  findAnnot(id: string): { pageId: string; annot: Annot } | null {
    for (const [pageId, list] of Object.entries(this.state.annots)) {
      const annot = list.find((a) => a.id === id);
      if (annot) return { pageId, annot };
    }
    return null;
  }

  // --- annotation edits ------------------------------------------------------
  // These change the live state and redraw, but don't create an undo step on
  // their own. Call commit() when the gesture is finished.

  addAnnot(pageId: string, annot: Annot) {
    annot = withTextBox(annot);
    // a box that is not a box: a rotated or cropped page can hand back an edge
    // nobody expected, and a mark with NaN in its rect can land anywhere or
    // make a reader refuse the page. It is refused here, once, for every mark.
    if (!isFiniteBox(annot)) {
      console.warn('mark refused: its box is not a number', { pageId, type: annot.type, annot });
      return;
    }
    this.state.annots[pageId] = [...this.annots(pageId), annot];
    this.emit({ kind: 'annots', pageIds: [pageId] });
  }

  /** `quiet` skips the change event, for edits nothing on screen depends on. */
  updateAnnot(pageId: string, annot: Annot, options: { quiet?: boolean } = {}) {
    annot = withTextBox(annot);
    const list = this.annots(pageId);
    const current = list.find((a) => a.id === annot.id);
    // an update that changes nothing shouldn't count as an edit
    if (current && shallowEqual(current, annot)) return;
    this.state.annots[pageId] = list.map((a) => (a.id === annot.id ? annot : a));
    if (!options.quiet) this.emit({ kind: 'annots', pageIds: [pageId] });
  }

  removeAnnot(pageId: string, id: string) {
    this.state.annots[pageId] = this.annots(pageId).filter((a) => a.id !== id);
    this.emit({ kind: 'annots', pageIds: [pageId] });
  }

  /** Moves an annotation to the top of the stack on its page. */
  bringToFront(pageId: string, id: string) {
    const list = this.annots(pageId);
    const target = list.find((a) => a.id === id);
    if (!target) return;
    this.state.annots[pageId] = [...list.filter((a) => a.id !== id), target];
    this.emit({ kind: 'annots', pageIds: [pageId] });
  }

  /** Moves an annotation to the bottom of the stack on its page. */
  sendToBack(pageId: string, id: string) {
    const list = this.annots(pageId);
    const target = list.find((a) => a.id === id);
    if (!target) return;
    this.state.annots[pageId] = [target, ...list.filter((a) => a.id !== id)];
    this.emit({ kind: 'annots', pageIds: [pageId] });
  }

  setForm(name: string, value: FormValue) {
    this.state.forms = { ...this.state.forms, [name]: value };
    this.emit({ kind: 'forms' });
  }

  /** The answers an XFA form is holding, by field id. */
  get xfaAnswers(): Record<string, unknown> {
    return this.state.xfa;
  }

  /**
   * Takes an XFA form's answers from pdf.js's storage into the document, so
   * they are unsaved work it can undo and warn about, not something only the
   * field on screen knows. The caller commits.
   */
  setXfaAnswers(answers: Record<string, unknown>) {
    if (sameAnswers(this.state.xfa, answers)) return;
    this.state.xfa = answers;
    this.emit({ kind: 'xfa' });
  }

  /**
   * The answers the form arrived with, as its own data has them: the file's,
   * not work the person did, so the document starts from them rather than
   * from nothing. Only a document nothing has been done to yet takes them.
   */
  adoptXfaAnswers(answers: Record<string, unknown>) {
    if (!this.untouched || Object.keys(this.state.xfa).length) return;
    this.state = { ...this.state, xfa: answers };
    this.resetHistory();
    this.dispatchEvent(new CustomEvent('history'));
  }

  // --- whole-document settings (each is its own undo step) ----------------------

  setDecor(decor: Decor) {
    this.state.decor = decor;
    this.emit({ kind: 'decor' });
    this.commit();
  }

  setOutline(outline: OutlineItem[] | null) {
    this.state.outline = outline;
    this.emit({ kind: 'outline' });
    this.commit();
  }

  /** The document's language, ISO 639, or null for none of its own. */
  get lang(): string | null {
    return this.state.lang;
  }

  /**
   * Sets the document's language. It is a change like any other: it makes the
   * document unsaved, it is undone with the rest, and it reaches the file's
   * catalog when the file is saved.
   */
  setLang(code: string | null, commit = true) {
    if (this.state.lang === code) return;
    this.state.lang = code;
    if (commit) this.commit();
  }

  /** Title, author, subject and keywords, as the properties window shows them. */
  get documentInfo(): DocInfo {
    return this.state.info;
  }

  /**
   * True when the properties were changed here rather than read from the file.
   * Only a change is written: a save leaves the file's own information
   * dictionary and XMP packet exactly as they came, so a title stored in a way
   * this code reads with the wrong encoding is never written back as garbage.
   */
  get propertiesEdited(): boolean {
    return this.state.info !== this.openedInfo;
  }

  /**
   * Sets any of the document's own properties. A change like any other: it
   * makes the document unsaved, it is undone with the rest, and it reaches the
   * file's information dictionary when the file is saved. An empty value is
   * the field taken out of the file, not an empty line left in it.
   */
  setInfo(patch: Partial<DocInfo>, commit = true) {
    const next = { ...this.state.info };
    let changed = false;
    for (const key of ['title', 'author', 'subject', 'keywords'] as const) {
      if (!(key in patch)) continue;
      const value = clean(patch[key]);
      if (value === this.state.info[key]) continue;
      next[key] = value;
      changed = true;
    }
    if (!changed) return;
    this.state.info = next;
    if (commit) this.commit();
  }

  /** Crops pages to `box` (clipped to each page), or uncrops them with null. */
  setCrop(ids: string[], box: Box | null) {
    const targets = new Set(ids);
    const pages = this.state.pages.map((p) => {
      if (!targets.has(p.id)) return p;
      if (!box) {
        if (!p.crop) return p;
        const { crop: _, ...rest } = p;
        return rest;
      }
      const [x0, y0, x1, y1] = this.info(p).view;
      const cx0 = Math.max(x0, box.x), cy0 = Math.max(y0, box.y);
      const cx1 = Math.min(x1, box.x + box.w), cy1 = Math.min(y1, box.y + box.h);
      if (cx1 - cx0 < 10 || cy1 - cy0 < 10) return p; // the box misses this page
      return { ...p, crop: { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 } };
    });
    if (pages.every((p, i) => p === this.state.pages[i])) return; // nothing changed
    this.state.pages = pages;
    this.emit({ kind: 'pages' });
    this.commit();
  }

  /**
   * Crops pages each to its own box, in one undo step (the crop window). A
   * null box takes that page's crop away, showing the page as the file has it.
   * Boxes are the caller's: the crop window works them out from each page's
   * own edges and keeps them inside the page, and nothing here second-guesses
   * that. A box too thin to be a page is ignored rather than saved.
   */
  setCrops(entries: { pageId: string; box: Box | null }[]) {
    const wanted = new Map(entries.map((e) => [e.pageId, e.box]));
    const pages = this.state.pages.map((p) => {
      if (!wanted.has(p.id)) return p;
      const box = wanted.get(p.id) ?? null;
      if (!box) {
        if (!p.crop) return p;
        const { crop: _, ...rest } = p;
        return rest;
      }
      if (box.w < 10 || box.h < 10) return p;
      return { ...p, crop: { x: box.x, y: box.y, w: box.w, h: box.h } };
    });
    if (pages.every((p, i) => p === this.state.pages[i])) return; // nothing changed
    this.state.pages = pages;
    this.emit({ kind: 'pages' });
    this.commit();
  }

  // --- page edits (each is its own undo step) ---------------------------------

  /**
   * Adds pages; `notes` are comments already in those pages, by source index.
   * `commit: false` leaves the history to the caller, for pages that still have
   * something to pick up once they are in: one undo step then covers the pages
   * and what came with them, and redo brings both back.
   */
  insertPages(at: number, pages: Omit<PageRef, 'id'>[], notes?: Map<number, NoteAnnot[]>, options: { commit?: boolean } = {}): PageRef[] {
    const created = pages.map((p) => ({ ...p, id: newId('p') }));
    const list = [...this.state.pages];
    list.splice(at, 0, ...created);
    this.state.pages = list;
    this.adoptNotes(created, notes);
    this.emit({ kind: 'pages' });
    this.emit({ kind: 'annots', pageIds: created.map((p) => p.id) });
    if (options.commit !== false) this.commit();
    return created;
  }

  deletePages(ids: string[]) {
    const remove = new Set(ids);
    if (remove.size >= this.state.pages.length) throw new Error(t('A PDF needs at least one page.'));
    this.state.pages = this.state.pages.filter((p) => !remove.has(p.id));
    // the links on those pages go with them, and so does every link that
    // pointed at one: a link to a page that is gone has nowhere to go
    const annots: Record<string, Annot[]> = { ...this.state.annots };
    for (const id of remove) delete annots[id];
    for (const [pageId, list] of Object.entries(annots)) {
      const kept = list.filter((a) => !(isLink(a) && a.target.kind === 'page' && remove.has(a.target.pageId)));
      if (kept.length !== list.length) annots[pageId] = kept;
    }
    this.state.annots = annots;
    this.emit({ kind: 'pages' });
    this.commit();
  }

  /** Moves pages (keeping their relative order) so they start at `to`. */
  movePages(ids: string[], to: number) {
    const moving = new Set(ids);
    const picked = this.state.pages.filter((p) => moving.has(p.id));
    const rest = this.state.pages.filter((p) => !moving.has(p.id));
    // `to` is an index into the list *with* the pages still in it
    const before = this.state.pages.slice(0, to).filter((p) => !moving.has(p.id)).length;
    rest.splice(before, 0, ...picked);
    if (rest.every((p, i) => p.id === this.state.pages[i].id)) return;
    this.state.pages = rest;
    this.emit({ kind: 'pages' });
    this.commit();
  }

  /**
   * The comments a file already has, on pages that have just come in from it,
   * become notes this app can read, edit and delete like any other. They are
   * marked as adopted, which is what lets the exporter drop the file's own
   * copy of them instead of writing both.
   */
  private adoptNotes(created: readonly PageRef[], notes?: Map<number, NoteAnnot[]>) {
    if (!notes?.size) return;
    const annots = { ...this.state.annots };
    const adopted = new Set(this.adoptedNotes);
    for (const page of created) {
      const found = notes.get(page.index);
      if (!found?.length) continue;
      annots[page.id] = found.map((n) => ({ ...n, id: newId('note') }));
      adopted.add(page.id);
    }
    this.state.annots = annots;
    this.adoptedNotes = adopted;
  }

  /**
   * Puts the same pages in a new order, in one undo step (the Rearrange
   * window). An order that isn't the pages it has - one left out, one twice,
   * one this document never had - is refused rather than applied to part of
   * the document: half a rearrangement is worse than none.
   */
  reorderPages(order: readonly string[]): boolean {
    const byId = new Map(this.state.pages.map((p) => [p.id, p]));
    const pages: PageRef[] = [];
    for (const id of order) {
      const page = byId.get(id);
      if (!page) return false;
      pages.push(page);
    }
    if (pages.length !== this.state.pages.length) return false;
    if (pages.every((p, i) => p === this.state.pages[i])) return false;
    this.state.pages = pages;
    this.emit({ kind: 'pages' });
    this.commit();
    return true;
  }

  /**
   * Puts another file's page where one of this document's pages is: the same
   * place, and the same page id, so a link or a bookmark that points at it
   * still points at it. What was on the page belongs to the page that is
   * replaced, so it goes with it - the marks drawn on it, and the comments the
   * file had there; the comments of the page that comes in are adopted, the
   * way an inserted page's are.
   */
  replacePage(pageId: string, src: string, index: number, notes?: NoteAnnot[]): boolean {
    const at = this.pageIndex(pageId);
    if (at < 0) return false;
    const old = this.state.pages[at];
    if (old.src === src && old.index === index) return false;
    // the crop and the turn were this page's own, not the new one's
    const { crop: _crop, ...rest } = old;
    const pages = [...this.state.pages];
    pages[at] = { ...rest, src, index, rotation: 0 };
    this.state.pages = pages;
    const annots = { ...this.state.annots };
    if (notes?.length) {
      annots[pageId] = notes.map((n) => ({ ...n, id: newId('note') }));
      this.adoptedNotes.add(pageId);
    } else delete annots[pageId];
    this.state.annots = annots;
    this.emit({ kind: 'pages' });
    this.emit({ kind: 'annots', pageIds: [pageId] });
    this.commit();
    return true;
  }

  /**
   * Interleaves another file's pages among this document's, one for one: this
   * page, that page, this page, that page. Whichever document runs out first,
   * the rest of the longer one follows in its own order. One undo step.
   */
  interleavePages(src: string, count: number, otherFirst: boolean, notes?: Map<number, NoteAnnot[]>): PageRef[] {
    const theirs: PageRef[] = Array.from({ length: count }, (_, index) => ({ id: newId('p'), src, index, rotation: 0 }));
    const mine = this.state.pages;
    const list: PageRef[] = [];
    for (let i = 0; i < Math.max(mine.length, theirs.length); i++) {
      const pair = otherFirst ? [theirs[i], mine[i]] : [mine[i], theirs[i]];
      for (const page of pair) if (page) list.push(page);
    }
    this.state.pages = list;
    this.adoptNotes(theirs, notes);
    this.emit({ kind: 'pages' });
    this.emit({ kind: 'annots', pageIds: theirs.map((p) => p.id) });
    this.commit();
    return theirs;
  }

  /** The files attached to the document, as the Attachments window left them. */
  setAttachments(list: Attachment[]) {
    if (sameFiles(this.state.attachments, list)) return;
    this.state.attachments = list;
    this.emit({ kind: 'attachments' });
    this.commit();
  }

  /**
   * Forgets a file nothing points at any more: a page window that was
   * cancelled after it had read the PDF it was going to take a page from.
   */
  dropSource(id: string) {
    if (id === this.mainSource) return;
    if (this.state.pages.some((p) => p.src === id)) return;
    const source = this.sources.get(id);
    if (!source) return;
    scriptsOf(source.pdf)?.destroy();
    void source.pdf.loadingTask.destroy();
    this.sources.delete(id);
  }

  rotatePages(ids: string[], delta: number) {
    const targets = new Set(ids);
    const turn = (p: PageRef) => (((p.rotation + delta) % 360) + 360) % 360;
    const pages = this.state.pages.map((p) =>
      targets.has(p.id) && turn(p) !== p.rotation ? { ...p, rotation: turn(p) } : p,
    );
    if (pages.every((p, i) => p === this.state.pages[i])) return; // nothing changed
    this.state.pages = pages;
    this.emit({ kind: 'pages' });
    this.commit();
  }

  /**
   * Reverses the order of the pages given, leaving every other page where it
   * is: the first of them ends up last of them, in the same places.
   */
  reversePages(ids: string[]) {
    const chosen = new Set(ids);
    const at = this.state.pages.map((p, i) => (chosen.has(p.id) ? i : -1)).filter((i) => i >= 0);
    if (at.length < 2) return;
    const flipped = at.map((i) => this.state.pages[i]).reverse();
    const pages = [...this.state.pages];
    at.forEach((place, k) => (pages[place] = flipped[k]));
    if (pages.every((p, i) => p === this.state.pages[i])) return;
    this.state.pages = pages;
    this.emit({ kind: 'pages' });
    this.commit();
  }

  /** Puts two pages in each other's places. */
  swapPages(a: string, b: string) {
    const first = this.pageIndex(a), second = this.pageIndex(b);
    if (first < 0 || second < 0 || first === second) return;
    const pages = [...this.state.pages];
    [pages[first], pages[second]] = [pages[second], pages[first]];
    this.state.pages = pages;
    this.emit({ kind: 'pages' });
    this.commit();
  }

  /**
   * Gives pages the size they were asked for (in points, as shown). What is on
   * each page is scaled to fit and centred when the file is saved, so the
   * saved page really is that size; a page's crop makes way for it, since the
   * resize is the page's new box.
   */
  resizePages(entries: { pageId: string; width: number; height: number }[]) {
    const wanted = new Map(entries.map((e) => [e.pageId, e]));
    const resized = new Set<string>();
    const pages = this.state.pages.map((p) => {
      const entry = wanted.get(p.id);
      if (!entry || !(entry.width > 3) || !(entry.height > 3)) return p;
      if (p.resize && p.resize.w === entry.width && p.resize.h === entry.height && !p.crop) return p;
      const { crop: _, ...rest } = p;
      resized.add(p.id);
      return { ...rest, resize: { w: entry.width, h: entry.height } };
    });
    if (!resized.size) return;
    this.state.pages = pages;
    // the marks already on those pages move with what is on them: they are
    // kept in the page's own space, so the space itself is what changes
    const annots = { ...this.state.annots };
    for (const page of pages) {
      if (!resized.has(page.id)) continue;
      const list = annots[page.id] ?? [];
      const fit = this.resizeFit(page);
      if (fit && list.length) annots[page.id] = list.map((a) => movedMark(a, fit));
    }
    this.state.annots = annots;
    this.emit({ kind: 'pages' });
    this.emit({ kind: 'annots', pageIds: [...resized] });
    this.commit();
  }

  /** How a page's marks move when the page is given a new size. */
  private resizeFit(page: PageRef): Fit | null {
    const size = page.resize;
    if (!size) return null;
    const [x0, y0, x1, y1] = this.info(page).view;
    const w = x1 - x0, h = y1 - y0;
    if (!(w > 0) || !(h > 0)) return null;
    const sideways = this.displayRotation(page) % 180 !== 0;
    const box = sideways ? { w: size.h, h: size.w } : { w: size.w, h: size.h };
    const fit = Math.min(box.w / w, box.h / h);
    return { fit, dx: (box.w - w * fit) / 2 - x0 * fit, dy: (box.h - h * fit) / 2 - y0 * fit };
  }

  // --- assets -----------------------------------------------------------------

  async addAsset(dataUrl: string): Promise<Asset> {
    const existing = [...this.assets.values()].find((a) => a.dataUrl === dataUrl);
    if (existing) return existing;
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const asset: Asset = { id: newId('img'), dataUrl, image, width: image.naturalWidth, height: image.naturalHeight };
    this.assets.set(asset.id, asset);
    this.images.set(asset.id, image);
    return asset;
  }

  // --- history ------------------------------------------------------------------
  // Edits never change objects in place: every change makes a new page list,
  // a new annotation array for the page touched, a new form record. So a
  // snapshot only needs to remember *which* objects were current, and
  // unchanged pages share their data with every other snapshot. That keeps
  // undo instant and cheap however big the document gets.

  private snapshot(): Snapshot {
    return { ...this.state, annots: { ...this.state.annots }, xfa: { ...this.state.xfa } };
  }

  /** Two sets of sources holding the same bytes, in the same readers. */
  private static sameSources(a: Map<string, Source>, b: Map<string, Source>): boolean {
    if (a.size !== b.size) return false;
    for (const [id, source] of a) if (b.get(id) !== source) return false;
    return true;
  }

  private static same(a: Snapshot, b: Snapshot): boolean {
    if (a.pages !== b.pages || a.forms !== b.forms || a.decor !== b.decor || a.outline !== b.outline || a.lang !== b.lang || a.info !== b.info) return false;
    if (!sameFiles(a.attachments, b.attachments)) return false;
    if (!sameAnswers(a.xfa, b.xfa)) return false;
    const ka = Object.keys(a.annots), kb = Object.keys(b.annots);
    if (ka.length !== kb.length) return false;
    // A page's list is compared mark by mark, not list by list: a change that
    // is put back — a drag Escape cancelled, an edit undone the long way —
    // leaves a new list holding the very same marks, and the file has none of
    // that work. Only a mark that is a different object is a change.
    return ka.every((k) => {
      const was = fileMarks(a.annots[k]), now = fileMarks(b.annots[k]);
      if (was === now) return true;
      if (!was || !now || was.length !== now.length) return false;
      return was.every((mark, i) => mark === now[i]);
    });
  }

  private resetHistory() {
    const now = this.snapshot();
    this.history = [now];
    this.sourceSteps = [new Map(this.sources)];
    this.cursor = 0;
    this.savedAt = now;
    this.openedAt = now;
    this.openedSources = new Map(this.sources);
    this.savedSources = new Map(this.sources);
  }

  /**
   * Nothing has been changed since the file was opened, saved or not: its
   * bytes are still the file's own. A signed file has to be kept like that,
   * as rewriting it would break its signatures.
   *
   * The live state counts, not just the last undo step: an answer still being
   * typed into a form field is written out when the file is saved, so the
   * bytes are no longer the file's own.
   */
  get untouched(): boolean {
    return !this.unsaved && EditorDoc.same(this.state, this.openedAt) && EditorDoc.sameSources(this.sources, this.openedSources);
  }

  /** Records the current state as an undo step if anything changed. */
  commit(): boolean {
    if (EditorDoc.same(this.state, this.history[this.cursor])) return false;
    this.recordStep();
    return true;
  }

  /**
   * Records the state and the sources as one undo step. The two go together:
   * the step an undo comes back to has to say which bytes the pages were drawn
   * from, or a source swapped in between would survive the undo.
   */
  private recordStep() {
    this.history = this.history.slice(0, this.cursor + 1);
    this.sourceSteps = this.sourceSteps.slice(0, this.cursor + 1);
    this.history.push(this.snapshot());
    this.sourceSteps.push(new Map(this.sources));
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
      this.forgetSources(this.sourceSteps.shift()!);
    }
    this.cursor = this.history.length - 1;
    this.dispatchEvent(new CustomEvent('history'));
  }

  /**
   * A step no undo can reach any more: a source only that step held can go, and
   * with it the reader kept for its bytes.
   */
  private forgetSources(step: Map<string, Source>) {
    const still = new Set<Source>();
    for (const map of this.sourceSteps) for (const source of map.values()) still.add(source);
    for (const source of step.values()) {
      if (still.has(source)) continue;
      scriptsOf(source.pdf)?.destroy();
      void source.pdf.loadingTask.destroy();
    }
  }

  /**
   * Records the state as an undo step, and folds the rest of a burst of
   * typing into that same step. An answer typed into a form field is one step
   * to undo, but the document knows it is unsaved from the first keystroke,
   * not only once the typing stops.
   */
  commitTyping(): boolean {
    if (!this.typing) {
      this.typing = true;
      return this.commit();
    }
    // an undo or redo in the middle of the burst: this change starts a step of its own
    if (this.cursor !== this.history.length - 1) return this.commit();
    if (EditorDoc.same(this.state, this.history[this.cursor])) return false;
    this.history[this.cursor] = this.snapshot();
    this.sourceSteps[this.cursor] = new Map(this.sources);
    this.dispatchEvent(new CustomEvent('history'));
    return true;
  }

  /** The typing has stopped: the next change is an undo step of its own. */
  stopTyping() {
    this.typing = false;
  }

  /** Throws away uncommitted changes (e.g. a cancelled drag). */
  revert() {
    this.restore(this.history[this.cursor], this.sourceSteps[this.cursor]);
  }

  get canUndo() {
    return this.cursor > 0;
  }

  get canRedo() {
    return this.cursor < this.history.length - 1;
  }

  undo() {
    // an answer still being typed is a step of its own, so one undo takes the
    // whole answer back rather than stepping behind it
    this.commit();
    if (!this.canUndo) return;
    this.cursor--;
    this.restore(this.history[this.cursor], this.sourceSteps[this.cursor]);
  }

  redo() {
    if (!this.canRedo) return;
    this.cursor++;
    this.restore(this.history[this.cursor], this.sourceSteps[this.cursor]);
  }

  private restore(snap: Snapshot, sources: Map<string, Source>) {
    const before = this.state;
    const swapped = this.restoreSources(sources);
    this.state = { ...snap, annots: { ...snap.annots } };
    if (swapped || before.pages !== this.state.pages) {
      this.emit({ kind: 'all', pageIds: this.state.pages.map((p) => p.id) });
    } else {
      // only repaint the pages whose marks actually differ
      const pageIds = this.state.pages.map((p) => p.id).filter((id) => before.annots[id] !== this.state.annots[id]);
      if (pageIds.length) this.emit({ kind: 'annots', pageIds });
    }
    if (before.forms !== this.state.forms) this.emit({ kind: 'forms' });
    if (!sameAnswers(before.xfa, this.state.xfa)) this.emit({ kind: 'xfa-restored' });
    if (before.decor !== this.state.decor) this.emit({ kind: 'decor' });
    if (before.outline !== this.state.outline) this.emit({ kind: 'outline' });
    this.dispatchEvent(new CustomEvent('history'));
  }

  /**
   * Puts the sources a step was taken with back: one swapped in after it (an
   * OCR text layer) is swapped out again for the one the step held. A source
   * the step doesn't have is left alone - pages that came from it may still be
   * in the document.
   */
  private restoreSources(sources: Map<string, Source>): boolean {
    let swapped = false;
    for (const [id, was] of sources) {
      if (this.sources.get(id) === was) continue;
      this.sources.set(id, was);
      this.clearProjection(id);
      swapped = true;
    }
    return swapped;
  }

  /**
   * Whether there is work the file doesn't have. The live state counts, not
   * just the last undo step: a value typed into a form field reaches the
   * document on the first keystroke, and the window must not say "Saved"
   * while that answer is only here.
   */
  get dirty(): boolean {
    return this.unsaved || !EditorDoc.same(this.state, this.savedAt) || !EditorDoc.sameSources(this.sources, this.savedSources);
  }

  /** A document made in Inkleaf (converted, say) that exists nowhere on disk yet. */
  markUnsaved() {
    this.unsaved = true;
    this.dispatchEvent(new CustomEvent('history'));
  }

  /**
   * Identifies the state a save is being made from. Saving takes a moment,
   * and edits made meanwhile mustn't be marked as saved.
   */
  version(): { snapshot: Snapshot; sourceEdits: number; sources: Map<string, Source> } {
    // an answer still being typed is part of what a save writes, so it becomes
    // a step before the save reads the state
    this.commit();
    return { snapshot: this.history[this.cursor], sourceEdits: this.sourceEdits, sources: new Map(this.sources) };
  }

  markSaved(name: string, path: string | null, at = this.version()) {
    this.name = name;
    this.path = path;
    this.savedAt = at.snapshot;
    this.savedSources = at.sources;
    this.unsaved = false;
    this.dispatchEvent(new CustomEvent('history'));
  }

  private emit(detail: ChangeDetail) {
    this.dispatchEvent(new CustomEvent<ChangeDetail>('change', { detail }));
  }
}

/**
 * The marks that count as work: everything the file doesn't have yet, and
 * nothing else. A picture the page itself drew, picked up with Select and not
 * moved, is still the page's own picture — clicking it is not an edit, so it
 * is not a step to undo, not work the file is missing, and not the reason the
 * next Ctrl+Z steps over a lift that did nothing.
 */
function fileMarks(marks: readonly Annot[] | undefined): readonly Annot[] | undefined {
  return marks?.filter((m) => !(m.type === 'image' && m.native && !movedPicture(m)));
}

/** Two sets of XFA answers holding the same values. */
function sameAnswers(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => k in b && JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** "D:20240131120000+05'30'" → milliseconds, or null. */
/** Two boxes in the same place, to a fraction of a point. */
function sameBox(a: Box, b: Box): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;
}

/** Where a scan has to find a picture for a moved-picture mark to still mean anything. */
function samePlace(box: Box, at: { x: number; y: number; w: number; h: number }): boolean {
  const slack = 2;
  return Math.abs(box.x - at.x) <= slack && Math.abs(box.y - at.y) <= slack && Math.abs(box.w - at.w) <= slack && Math.abs(box.h - at.h) <= slack;
}

/** The same list of attached files, file by file: what a save would write. */
function sameFiles(a: readonly Attachment[], b: readonly Attachment[]): boolean {
  return a.length === b.length && a.every((f, i) => f === b[i]
    || (f.name === b[i].name && f.data === b[i].data && f.description === b[i].description));
}

/**
 * The files a PDF carries in its own name tree (/Names /EmbeddedFiles), read
 * with the same reader that draws the pages. The bytes are read here, once,
 * because a save writes the document again from what this app holds: a file
 * attached to the PDF that this app only knew the name of would be a file the
 * next save drops.
 */
async function attachmentsIn(pdf: PDFDocumentProxy): Promise<Attachment[]> {
  const list: Attachment[] = [];
  try {
    const found = await pdf.getAttachments();
    if (!found?.size) return list;
    for (const [key, meta] of found) {
      // pdf.js hands the bytes over with the list when it already had them
      const data = meta.content ?? (await pdf.getAttachmentContent(key));
      list.push({
        name: meta.filename || key,
        data: data instanceof Uint8Array ? data : new Uint8Array(0),
        description: meta.description || undefined,
      });
    }
  } catch (err) {
    // a file whose attachments can't be read opens without them, rather than not opening
    logCaught('document.ts attachmentsIn', err);
  }
  return list;
}

/** A property as the file should hold it: trimmed, and null when there is nothing there. */
function clean(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/**
 * What a file says about itself: the language in its catalog, and the title,
 * author, subject and keywords in its information dictionary. Read from the
 * file's own bytes, once, when it is opened.
 */
async function propertiesOf(bytes: Uint8Array): Promise<{ lang: string | null; info: DocInfo }> {
  try {
    const { PDFDocument, PDFName, PDFString } = await import('pdf-lib');
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    const stated = pdf.catalog.get(PDFName.of('Lang'));
    return {
      lang: stated instanceof PDFString ? clean(stated.decodeText()) : null,
      info: {
        title: clean(pdf.getTitle()),
        author: clean(pdf.getAuthor()),
        subject: clean(pdf.getSubject()),
        keywords: clean(pdf.getKeywords()),
      },
    };
  } catch (err) {
    logCaught('document.ts propertiesOf', err);
    return { lang: null, info: NO_INFO };
  }
}

/**
 * A text box carries its own size. It is measured from its words here, once,
 * every time the box changes: everything downstream - the formatting bar's
 * place above the box, the check that a save puts the words on the page - reads
 * this box instead of measuring the text its own way. A box saved before this
 * had a size falls back to the same measurement when it is read.
 */
function withTextBox(a: Annot): Annot {
  if (a.type !== 'text') return a;
  const { width, height } = measureText(a);
  if (a.w === width && a.h === height) return a;
  return { ...a, w: width, h: height };
}
