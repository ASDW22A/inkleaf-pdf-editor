// SPDX-License-Identifier: GPL-3.0-or-later
import { t } from '../shared/i18n';
import type { EditorDoc } from './document';
import { decorMarks } from './decor';
import { AnnotationMode, pageViewport } from './pdf';
import { coverFillFrom, drawAnnots, Transform } from './render';
import { h, icon, toast } from './ui';
import type { Viewer } from './viewer';
import { xfaOf, xfaThumbnail } from './xfa';

const THUMB_WIDTH = 132;
// The band at the top and bottom of the strip that scrolls it while a page is
// dragged, in CSS pixels, and how far one frame of it moves: a wide band, so
// the drag can be parked at the edge without hunting for the last few pixels.
const EDGE_BAND = 56;
const EDGE_SPEED = 18;

interface Thumb {
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  label: HTMLElement;
  /** What the canvas currently shows: page rotation and the marks array. */
  rotation: number;
  annots: readonly unknown[] | null;
  decor: unknown;
  /** The PDF page alone, cached so a new mark doesn't re-render the page. */
  page: HTMLCanvasElement | null;
  /** An XFA form's page, laid out small over the (blank) picture of it. */
  xfa?: HTMLElement | null;
  /** Rotation, crop and source the cached page was drawn for. */
  pageKey: string;
  rendering: boolean;
}

/**
 * The page strip on the left. Click to jump, Ctrl/Cmd or Shift-click to pick
 * several, drag to reorder.
 *
 * Picking pages works the way File Explorer and Foxit's Pages panel do: a plain
 * click picks one page and forgets the rest, Ctrl/Cmd-click adds a page to the
 * selection or takes it out again, and Shift-click picks every page from the
 * one clicked last to this one. The page clicked last is the anchor; it stays
 * put while Shift-clicking, so the range grows and shrinks from it.
 */
export class Thumbnails extends EventTarget {
  readonly selected = new Set<string>();
  /** The page Shift-clicking counts from. */
  private anchor: string | null = null;
  /**
   * Where that page sat, kept in case it's deleted: the next Shift-click then
   * counts from the page that took its place instead of starting over.
   */
  private anchorIndex: number | null = null;
  private thumbs = new Map<string, Thumb>();
  private observer: IntersectionObserver;
  private visible = new Set<string>();
  private dragging: string[] = [];
  /** Where the pointer is during a page drag, from the last dragover it sent. */
  private dragPointer: { x: number; y: number } | null = null;
  /** Whether the drag that is ending was cancelled with Escape. */
  private dragCancelled = false;
  /** Whether the drag that is ending was delivered as a drop. */
  private dropped = false;
  private dragFrame = 0;
  private indicator = h('div', { class: 'thumb-drop-indicator' });
  private dropIndex = -1;
  private timer = 0;

  constructor(private list: HTMLElement, private viewer: Viewer, private getDoc: () => EditorDoc | null) {
    super();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.pageId!;
        if (e.isIntersecting) this.visible.add(id);
        else this.visible.delete(id);
      }
      this.schedule();
    }, { root: list.parentElement, rootMargin: '400px 0px' });

    list.addEventListener('dragover', (e) => this.onDragOver(e));
    list.addEventListener('dragleave', (e) => {
      if (!list.contains(e.relatedTarget as Node)) this.hideIndicator();
    });
    list.addEventListener('drop', (e) => this.onDrop(e));
    // A drag the strip scrolls under a still pointer sends no dragover at all,
    // so the scroll is what moves the indicator, not the pointer.
    list.parentElement?.addEventListener('scroll', () => {
      if (this.dragging.length) this.followPointer();
    }, { passive: true });
    viewer.addEventListener('pagechange', () => this.markCurrent());
  }

  private get doc() {
    return this.getDoc();
  }

  /** Rebuilds the strip to match the document's page list. */
  sync() {
    const doc = this.doc;
    if (!doc) {
      for (const t of this.thumbs.values()) this.observer.unobserve(t.el);
      this.thumbs.clear();
      this.list.replaceChildren();
      this.selected.clear();
      this.anchor = null;
      this.anchorIndex = null;
      return;
    }
    const ids = new Set(doc.pages.map((p) => p.id));
    for (const [id, t] of this.thumbs) {
      if (!ids.has(id)) {
        this.observer.unobserve(t.el);
        t.el.remove();
        this.thumbs.delete(id);
        this.selected.delete(id);
        // the anchor itself may be gone: Shift still counts from where it was
        if (this.anchor === id) this.anchor = null;
      }
    }
    // pages moved or inserted under the anchor: follow it
    if (this.anchor) {
      const at = doc.pageIndex(this.anchor);
      if (at >= 0) this.anchorIndex = at;
    }
    if (this.anchorIndex !== null) this.anchorIndex = Math.min(this.anchorIndex, doc.pages.length - 1);
    doc.pages.forEach((ref, i) => {
      let t = this.thumbs.get(ref.id);
      if (!t) {
        t = this.create(ref.id);
        this.thumbs.set(ref.id, t);
        this.observer.observe(t.el);
      }
      t.label.textContent = String(i + 1);
      const { width, height } = doc.displaySize(ref);
      t.canvas.style.aspectRatio = `${width} / ${height}`;
      if (this.list.children[i] !== t.el) this.list.insertBefore(t.el, this.list.children[i] ?? null);
    });
    this.markSelection();
    this.markCurrent();
    this.schedule();
  }

  private create(id: string): Thumb {
    const canvas = h('canvas', { class: 'thumb-canvas' });
    const label = h('span', { class: 'thumb-label' });
    const action = (name: string, title: string, fn: () => void) => {
      const b = h('button', { class: 'thumb-action', title, 'aria-label': title }, icon(name));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      return b;
    };
    const actions = h('div', { class: 'thumb-actions' },
      // the arrows on a thumbnail are about that page: what's picked elsewhere
      // in the strip doesn't come with them, as in Foxit
      action('rotate-ccw', t('Rotate left'), () => this.doc?.rotatePages([id], -90)),
      action('rotate-cw', t('Rotate right'), () => this.doc?.rotatePages([id], 90)),
      action('trash-2', t('Delete page'), () => this.dispatchEvent(new CustomEvent('delete', { detail: this.targets(id) }))),
    );
    const el = h('div', { class: 'thumb', draggable: 'true', 'data-page-id': id, tabindex: '0', role: 'option', 'aria-selected': 'false' },
      h('div', { class: 'thumb-frame' }, canvas, actions),
      label,
    );

    el.addEventListener('click', (e) => this.onClick(id, e));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        this.dispatchEvent(new CustomEvent('delete', { detail: this.targets(id) }));
        return;
      }
      // Copy and paste mean a page here, because the strip has the focus and
      // the pages are what it holds. Everywhere else the same keys mean the
      // selected text or object, which is why this is caught on the thumbnail
      // and not for the whole window.
      const command = e.ctrlKey || e.metaKey;
      if (command && !e.altKey && !e.shiftKey && (e.key === 'c' || e.key === 'C' || e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        e.stopPropagation();
        this.dispatchEvent(new CustomEvent(e.key.toLowerCase() === 'c' ? 'copy-pages' : 'paste-pages', { detail: this.targets(id) }));
        return;
      }
      this.onKey(id, e);
    });
    el.addEventListener('dragstart', (e) => {
      this.dragging = this.targets(id);
      this.dragPointer = { x: e.clientX, y: e.clientY };
      this.dragCancelled = false;
      this.dropped = false;
      e.dataTransfer!.effectAllowed = 'move';
      e.dataTransfer!.setData('application/x-inkleaf-pages', this.dragging.join(','));
      el.classList.add('dragging');
      this.startEdgeScroll();
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      this.hideIndicator();
      this.stopEdgeScroll();
      const moved = this.dragging;
      const index = this.dropIndex;
      // Chromium sends no dragover while it scrolls the strip by itself, and a
      // drag released where it sent none is refused as a drop. So a drag that
      // ends over the strip moves the pages to where the indicator is, whether
      // or not the browser delivered a drop for it.
      // released over the strip? dragleave arrives with no relatedTarget, so
      // where the pointer last was is what says so, not the events that came before
      const box = this.list.parentElement?.getBoundingClientRect();
      const at = this.dragPointer;
      const overStrip = !!at && !!box && at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom;
      const landing = !this.dropped && !this.dragCancelled && overStrip && moved.length && index >= 0;
      this.dragging = [];
      this.dragPointer = null;
      this.dropIndex = -1;
      if (landing) this.dispatchEvent(new CustomEvent('move', { detail: { ids: moved, index } }));
    });
    return { el, canvas, label, rotation: -1, annots: null, decor: null, page: null, pageKey: '', rendering: false };
  }

  /** The pages an action on `id` applies to: the selection if `id` is in it. */
  private targets(id: string): string[] {
    const doc = this.doc!;
    if (this.selected.has(id) && this.selected.size > 1) {
      return doc.pages.filter((p) => this.selected.has(p.id)).map((p) => p.id);
    }
    return [id];
  }

  private onClick(id: string, e: MouseEvent) {
    this.pick(id, e.shiftKey, e.metaKey || e.ctrlKey);
  }

  /**
   * Arrow keys walk the strip, as they do in Foxit: on their own they pick the
   * page they move to, with Shift they grow the range from the anchor, and with
   * Ctrl/Cmd they move without changing what's picked.
   */
  private onKey(id: string, e: KeyboardEvent) {
    const doc = this.doc;
    if (!doc) return;
    const at = doc.pageIndex(id);
    if (at < 0) return;
    let to = -1;
    if (e.key === 'ArrowDown') to = Math.min(at + 1, doc.pages.length - 1);
    else if (e.key === 'ArrowUp') to = Math.max(at - 1, 0);
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = doc.pages.length - 1;
    else if (e.key === 'PageDown') to = Math.min(at + 10, doc.pages.length - 1);
    else if (e.key === 'PageUp') to = Math.max(at - 10, 0);
    if (to < 0 || to === at) return;
    e.preventDefault();
    const next = doc.pages[to].id;
    this.thumbs.get(next)?.el.focus();
    if (e.shiftKey) this.pick(next, true, false);
    else if (e.metaKey || e.ctrlKey) this.viewer.scrollToPage(next);
    else this.pick(next, false, false);
  }

  /**
   * One click's worth of selection: plain, Ctrl/Cmd (this page in or out), or
   * Shift (everything from the anchor to this page). Shift with nothing picked
   * yet has no anchor to count from, so it picks just this page, the way File
   * Explorer and Foxit do.
   */
  private pick(id: string, extend: boolean, toggle: boolean) {
    const doc = this.doc;
    if (!doc) return;
    const at = doc.pageIndex(id);
    if (at < 0) return;
    const from = extend ? this.anchorAt() : null;
    if (from !== null) {
      const [first, last] = from <= at ? [from, at] : [at, from];
      // Shift replaces the last range; with Ctrl held it adds this one to it
      if (!toggle) this.selected.clear();
      for (let i = first; i <= last; i++) this.selected.add(doc.pages[i].id);
      // the anchor stays where it was, so Shift again grows or shrinks the range
    } else if (toggle) {
      if (this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
      this.setAnchor(id);
    } else {
      this.selected.clear();
      this.selected.add(id);
      this.setAnchor(id);
    }
    this.markSelection();
    this.viewer.scrollToPage(id);
  }

  /**
   * Picks exactly these pages, the way a click on the last of them would: a
   * paste calls it so what it brought in is what the panel shows as picked.
   */
  select(ids: readonly string[]) {
    const doc = this.doc;
    if (!doc) return;
    const here = ids.filter((id) => doc.pageIndex(id) >= 0);
    this.selected.clear();
    for (const id of here) this.selected.add(id);
    if (here.length) this.setAnchor(here[here.length - 1]);
    this.markSelection();
    if (here.length) this.viewer.scrollToPage(here[0]);
  }

  /** The page Shift counts from, or null before anything has been clicked. */
  private anchorAt(): number | null {
    const doc = this.doc;
    if (!doc || !doc.pages.length || this.anchorIndex === null) return null;
    if (this.anchor) {
      const at = doc.pageIndex(this.anchor);
      if (at >= 0) return at;
    }
    return Math.min(Math.max(this.anchorIndex, 0), doc.pages.length - 1);
  }

  private setAnchor(id: string) {
    this.anchor = id;
    this.anchorIndex = this.doc ? this.doc.pageIndex(id) : null;
  }

  /** Picks a page for a right-click, leaving a selection it's already part of alone. */
  contextPage(id: string) {
    if (this.selected.has(id)) return;
    this.pick(id, false, false);
  }

  selectAll() {
    const doc = this.doc;
    if (!doc) return;
    doc.pages.forEach((p) => this.selected.add(p.id));
    if (doc.pages.length) this.setAnchor(doc.pages[doc.pages.length - 1].id);
    this.markSelection();
  }

  /** Empties the selection; the anchor stays, so Shift still has somewhere to count from. */
  clearSelection() {
    if (!this.selected.size) return;
    this.selected.clear();
    this.markSelection();
  }

  /** The pages picked, in document order. Empty when none are. */
  selectedPages(): string[] {
    const doc = this.doc;
    return doc ? doc.pages.filter((p) => this.selected.has(p.id)).map((p) => p.id) : [];
  }

  /** The pages picked, as zero-based indices in document order. */
  selectedIndices(): number[] {
    const doc = this.doc;
    return doc ? doc.pages.map((p, i) => (this.selected.has(p.id) ? i : -1)).filter((i) => i >= 0) : [];
  }

  /** Selected pages in document order, or the current page if none are. */
  chosenPages(): string[] {
    const picked = this.selectedPages();
    if (picked.length) return picked;
    return this.viewer.currentPageId ? [this.viewer.currentPageId] : [];
  }

  private markSelection() {
    for (const [id, t] of this.thumbs) {
      const on = this.selected.has(id);
      t.el.classList.toggle('selected', on);
      t.el.setAttribute('aria-selected', String(on));
    }
    this.dispatchEvent(new CustomEvent('selectionchange', { detail: { count: this.selected.size } }));
  }

  private markCurrent() {
    for (const [id, t] of this.thumbs) {
      const current = id === this.viewer.currentPageId;
      t.el.classList.toggle('current', current);
      if (current && !this.list.matches(':hover')) t.el.scrollIntoView({ block: 'nearest' });
    }
  }

  // --- drag & drop ----------------------------------------------------------

  private indexAt(clientY: number): number {
    const items = [...this.list.querySelectorAll<HTMLElement>('.thumb')];
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) return i;
    }
    return items.length;
  }

  private onDragOver(e: DragEvent) {
    const types = e.dataTransfer?.types ?? [];
    const pages = types.includes('application/x-inkleaf-pages');
    const files = types.includes('Files');
    if (!pages && !files) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = pages ? 'move' : 'copy';
    this.dragPointer = { x: e.clientX, y: e.clientY };
    this.followPointer();
  }

  /** Puts the drop indicator where the pointer is. */
  private followPointer() {
    if (!this.dragPointer) return;
    this.dropIndex = this.indexAt(this.dragPointer.y);
    const items = this.list.querySelectorAll<HTMLElement>('.thumb');
    const ref = items[this.dropIndex];
    if (ref) this.list.insertBefore(this.indicator, ref);
    else this.list.append(this.indicator);
  }

  /**
   * Scrolls the strip while a page is dragged near the top or bottom of it, so
   * a page can be taken from the top of a long document to the bottom without
   * letting go. The browser does this too, but only in the last few pixels and
   * without sending the dragover that would keep the indicator with it.
   */
  private startEdgeScroll() {
    this.stopEdgeScroll();
    window.addEventListener('keydown', this.onDragKey, true);
    const step = () => {
      this.dragFrame = requestAnimationFrame(step);
      const scroller = this.list.parentElement;
      if (!this.dragging.length || !this.dragPointer || !scroller) return;
      const box = scroller.getBoundingClientRect();
      const y = this.dragPointer.y;
      const above = box.top + EDGE_BAND - y;
      const below = y - (box.bottom - EDGE_BAND);
      const depth = above > 0 ? -above : below > 0 ? below : 0;
      if (!depth) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += Math.sign(depth) * Math.min(1, Math.abs(depth) / EDGE_BAND) * EDGE_SPEED;
      if (scroller.scrollTop !== before) this.followPointer();
    };
    this.dragFrame = requestAnimationFrame(step);
  }

  private stopEdgeScroll() {
    cancelAnimationFrame(this.dragFrame);
    this.dragFrame = 0;
    window.removeEventListener('keydown', this.onDragKey, true);
  }

  /** Escape during a drag drops nothing. */
  private onDragKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') this.dragCancelled = true;
  };

  private hideIndicator() {
    this.indicator.remove();
  }

  private onDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    this.dropped = true;
    this.hideIndicator();
    const doc = this.doc;
    if (!doc) return;
    const index = this.dropIndex >= 0 ? this.dropIndex : doc.pages.length;

    if (this.dragging.length) {
      this.dispatchEvent(new CustomEvent('move', { detail: { ids: this.dragging, index } }));
      return;
    }
    const pdfs = [...(e.dataTransfer?.files ?? [])].filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (pdfs.length) this.dispatchEvent(new CustomEvent('insert-files', { detail: { files: pdfs, index } }));
    else if (e.dataTransfer?.files.length) toast(t('Only PDF files can be inserted as pages.'), 'error');
  }

  // --- rendering --------------------------------------------------------------

  /** Re-renders thumbnails whose page or annotations changed. Cheap to call often. */
  schedule() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.renderVisible(), 180);
  }

  private async renderVisible() {
    const doc = this.doc;
    if (!doc) return;
    // A panel that is collapsed has no box, and every thumbnail inside it is a
    // zero-sized element in the same place, which the observer can report as
    // intersecting: the whole file then renders a page per page for a strip
    // nobody can see. When the panel is shown, app.ts schedules this again.
    if (!this.list.getClientRects().length) return;
    // And a thumbnail is drawn only when it is really near the strip's own
    // viewport, whatever the observer said: the strip can be laid out with no
    // height for a moment while a panel opens, and every element in it then
    // looks like it is on screen, which drew a page per page for the whole
    // file. The margin matches the observer's, so nothing that would have been
    // drawn in advance stops being drawn.
    const strip = this.list.parentElement?.getBoundingClientRect();
    const nearStrip = (el: HTMLElement) => {
      if (!strip) return true;
      const r = el.getBoundingClientRect();
      return r.bottom >= strip.top - 400 && r.top <= strip.bottom + 400;
    };
    for (const id of this.visible) {
      const t = this.thumbs.get(id);
      const ref = doc.page(id);
      if (!t || !ref || t.rendering) continue;
      if (!nearStrip(t.el)) continue;
      const rotation = doc.displayRotation(ref);
      const annots = doc.annots(id);
      const decor = doc.decor;
      if (t.rotation === rotation && t.annots === annots && t.decor === decor && t.pageKey === this.pageKey(id)) continue;
      t.rendering = true;
      try {
        await this.render(t, id);
        t.rotation = rotation;
        t.annots = annots;
        t.decor = decor;
      } catch (err) {
        console.warn('thumbnail failed', err);
      } finally {
        t.rendering = false;
      }
    }
  }

  /** Identifies what the bare page picture depends on. */
  private sourceIds = new WeakMap<object, number>();
  private sourceCounter = 0;
  private pageKey(id: string): string {
    const doc = this.doc!;
    const ref = doc.page(id)!;
    const pdf = doc.sources.get(ref.src)!.pdf;
    if (!this.sourceIds.has(pdf)) this.sourceIds.set(pdf, ++this.sourceCounter);
    // other apps' marks deleted here are left out of the page's drawing
    const hidden = ref.src === doc.mainSource ? [...doc.deletedOthers()].sort().join() : '';
    return `${doc.displayRotation(ref)}|${JSON.stringify(ref.crop ?? null)}|${JSON.stringify(ref.resize ?? null)}|${this.sourceIds.get(pdf)}|${hidden}`;
  }

  private async render(t: Thumb, id: string) {
    const doc = this.doc!;
    const ref = doc.page(id)!;
    const page = await doc.sources.get(ref.src)!.pdf.getPage(ref.index + 1);
    const { width } = doc.displaySize(ref);
    const ratio = window.devicePixelRatio || 1;
    const rotation = doc.displayRotation(ref);
    const viewport = pageViewport(page, (THUMB_WIDTH / width) * ratio, rotation, ref.crop, ref.resize);
    const key = this.pageKey(id);

    if (!t.page || t.pageKey !== key) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({
        canvas, canvasContext: canvas.getContext('2d')!, viewport, annotationMode: AnnotationMode.ENABLE,
        // see-through, so a background under the page can be drawn here
        background: 'rgba(0,0,0,0)',
      } as unknown as Parameters<typeof page.render>[0]).promise;
      t.page = canvas;
      t.pageKey = key;
    }

    if (t.canvas.width !== t.page.width || t.canvas.height !== t.page.height) {
      t.canvas.width = t.page.width;
      t.canvas.height = t.page.height;
    }
    const ctx = t.canvas.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const decor = decorMarks(doc, ref);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, t.canvas.width, t.canvas.height);
    if (decor.behind.length) drawAnnots(ctx, viewport.transform as Transform, decor.behind, doc.images);
    ctx.drawImage(t.page, 0, 0);
    drawAnnots(ctx, viewport.transform as Transform, [...decor.front, ...doc.annots(id)], doc.images, {
      coverFill: coverFillFrom(t.canvas, viewport.transform as Transform),
    });

    // an XFA form's page is HTML, which a canvas can't show: lay a small,
    // untouchable copy of it over the picture instead
    const form = xfaOf(doc);
    if (form && ref.src === doc.mainSource) {
      if (!t.xfa || t.xfa.dataset.key !== key) {
        t.xfa?.remove();
        t.xfa = await xfaThumbnail(form, page, THUMB_WIDTH / width);
        t.xfa.dataset.key = key;
        t.canvas.after(t.xfa);
      }
      const shown = t.canvas.clientWidth || THUMB_WIDTH;
      t.xfa.style.transform = `scale(${shown / THUMB_WIDTH})`;
    } else if (t.xfa) {
      t.xfa.remove();
      t.xfa = null;
    }

    // The page has been drawn to a thumbnail, and pdf.js keeps the parsed page
    // for the life of the document: on a long file that is the whole file held
    // in memory, page by page, because the strip follows the reading position
    // and draws each page it passes. Free it again unless the viewer is drawing
    // that same page object right now.
    if (this.viewer.views.get(id)?.pdfPage !== page) {
      // pdf.js returns a promise here and the app's typings say boolean: take
      // whichever it is, and never let a rejection escape as a renderer error
      const pending: unknown = page.cleanup();
      if (pending && typeof (pending as Promise<unknown>).catch === 'function') void (pending as Promise<unknown>).catch(() => undefined);
    }
  }

}
