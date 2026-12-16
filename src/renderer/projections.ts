// SPDX-License-Identifier: GPL-3.0-or-later
// The display copy of a page whose own picture has been moved.
//
// Moving a picture the file drew is a mark (types.ts ImageAnnot.native), and
// the file only changes on save (exporter.ts). On screen that would leave the
// picture where the file has it, with a cut-out copy of it following the
// pointer. So once a drag ends, the same core pass the save runs is run on the
// page's source and the result is shown in place of the original: the picture
// is then really drawn where it was dropped, at full quality.
//
// Nothing here is undoable or needs to be: undo only ever puts marks back, and
// the display catches up with them like it catches up with any other change.
// The file is never touched.

import { core } from './core';
import type { PDFDocumentProxy } from './pdf';
import type { EditorDoc } from './document';
import { loadPdf } from './pdf';
import { imagePlacement, movedPicture, placementSignature, sourcePlacements } from './placement';

/** Quiet time after the last change before a display copy is made. */
const DELAY = 40;

/** Far enough off the page that a picture drawn there is not on it at all. */
const OFF_PAGE = 20000;

export interface ProjectionHost {
  doc(): EditorDoc | null;
  /** A gesture is under way; its display copy waits for it to finish. */
  busy(): boolean;
  /** A source's display copy was installed or dropped, so its pages have to be drawn again. */
  changed(srcId: string): void;
  /** The picture a drag is carrying right now, while the page itself still draws it. */
  lifted?(): { srcId: string; pageId: string; annotId: string } | null;
}

/** How many pages without a picture to keep ready. Each is a parsed copy of its source. */
const READY_LIMIT = 4;

export class Projections {
  private timer = 0;
  private running = false;
  private again = false;
  /** Pages without a picture, built before the picture was picked up. */
  private ready = new Map<string, PDFDocumentProxy>();

  constructor(private host: ProjectionHost) {}

  /**
   * Called after every change to the document in front: brings its copies up to
   * date. `now` skips the quiet time, for the change that lifts a picture off
   * the page when it is picked up: the drag that follows is already moving, and
   * every millisecond here is a millisecond the page still shows the old one.
   */
  schedule(now = false) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), now ? 0 : DELAY);
  }

  /**
   * The page still draws the picture the pointer just picked up. Asking for a
   * copy that draws it far off the page takes it out of its old place at once,
   * so the drag shows the real picture moving with the pointer instead of a
   * copy over a picture that stayed behind. Nothing is written: the drop puts
   * the real placement back through the ordinary display copy.
   */
  /** A page drawn without the picture at `box` (and with every other moved picture where it is). */
  private async buildCopy(srcId: string, pageIndex: number, box: [number, number, number, number]): Promise<PDFDocumentProxy | null> {
    const doc = this.host.doc();
    if (!doc) return null;
    const source = doc.sources.get(srcId);
    if (!source) return null;
    const jobs: { page: number; rects: { x0: number; y0: number; x1: number; y1: number }[]; placements: { box: [number, number, number, number]; matrix: number[] }[] }[] = [];
    let lifted = false;
    for (const page of doc.pages) {
      if (page.src !== srcId) continue;
      const placements: { box: [number, number, number, number]; matrix: number[] }[] = [];
      for (const a of doc.annots(page.id)) {
        if (a.type !== 'image' || !a.native) continue;
        const same = page.index === pageIndex && Math.abs(a.native.x - box[0]) < 0.05 && Math.abs(a.native.y - box[1]) < 0.05;
        if (same) {
          // the picture goes off the page, wherever the page has it now
          const matrix = imagePlacement({ ...a, x: a.native.x, y: a.native.y, w: a.native.w, h: a.native.h });
          matrix[5] += OFF_PAGE;
          placements.push({ box: [a.native.x, a.native.y, a.native.x + a.native.w, a.native.y + a.native.h], matrix });
          lifted = true;
        } else if (movedPicture(a)) {
          placements.push({ box: [a.native.x, a.native.y, a.native.x + a.native.w, a.native.y + a.native.h], matrix: imagePlacement(a) });
        }
      }
      if (page.index === pageIndex && !lifted) {
        // nothing of that picture on the page yet: it is only hovering over it
        placements.push({ box, matrix: [box[2] - box[0], 0, 0, box[3] - box[1], box[0], box[1] + OFF_PAGE] });
      }
      if (placements.length) jobs.push({ page: page.index, rects: [], placements });
    }
    if (!jobs.length) return null;
    try {
      const { pdf: bytes } = await core.redact(source.bytes, jobs);
      return await loadPdf(bytes);
    } catch {
      return null;
    }
  }

  /**
   * Builds the page without the picture at `box` before it is picked up. A
   * pointer resting on a picture is the warning that it is about to be dragged,
   * and this is the half of the wait that can be spent before the press.
   */
  async prewarm(srcId: string, pageIndex: number, box: [number, number, number, number]) {
    const key = `${srcId}|${pageIndex}|${box.join(',')}`;
    if (this.ready.has(key)) return;
    const pdf = await this.buildCopy(srcId, pageIndex, box);
    if (!pdf) return;
    this.ready.set(key, pdf);
    while (this.ready.size > READY_LIMIT) {
      const oldest = this.ready.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.ready.get(oldest)?.loadingTask.destroy();
      this.ready.delete(oldest);
    }
  }

  /**
   * The page still draws the picture the pointer just picked up. Asking for a
   * copy that draws it far off the page takes it out of its old place at once,
   * so the drag shows the real picture moving with the pointer instead of a
   * copy over a picture that stayed behind. Nothing is written: the drop puts
   * the real placement back through the ordinary display copy.
   */
  async lift() {
    const doc = this.host.doc();
    const what = this.host.lifted?.();
    if (!doc || !what) return;
    const annot = doc.annots(what.pageId).find((a) => a.id === what.annotId);
    if (!annot || annot.type !== 'image' || !annot.native) return;
    const at = annot.native;
    const box: [number, number, number, number] = [at.x, at.y, at.x + at.w, at.y + at.h];
    const page = doc.pages.find((p) => p.id === what.pageId);
    if (!page) return;
    const key = `${what.srcId}|${page.index}|${box.join(',')}`;
    let pdf = this.ready.get(key) ?? null;
    if (pdf) this.ready.delete(key);
    else pdf = await this.buildCopy(what.srcId, page.index, box);
    if (!pdf) return;
    if (this.host.doc() !== doc) {
      pdf.loadingTask.destroy();
      return;
    }
    if (doc.setProjection(what.srcId, 'lift:' + what.annotId, pdf)) this.host.changed(what.srcId);
    else pdf.loadingTask.destroy();
  }

  /** The document in front is gone: drop what was queued for it. */
  forget() {
    clearTimeout(this.timer);
    this.timer = 0;
  }

  private async run() {
    const doc = this.host.doc();
    if (!doc) return;
    if (this.host.busy()) {
      this.schedule();
      return;
    }
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      // An XFA form is saved through pdf.js and its pages are laid out as HTML
      // over the page; there is no content stream here to draw a picture from.
      const xfa = doc.xfaSaveBase !== null;
      for (const srcId of [...doc.sources.keys()]) {
        const key = xfa ? '' : placementSignature(doc, srcId);
        if (key === doc.projectionKey(srcId)) continue;
        if (!key) {
          if (doc.clearProjection(srcId)) this.host.changed(srcId);
          continue;
        }
        const source = doc.sources.get(srcId);
        if (!source) continue;
        const jobs = sourcePlacements(doc, srcId).map(({ page, placements }) => ({ page, rects: [], placements }));
        let bytes: Uint8Array;
        try {
          ({ pdf: bytes } = await core.redact(source.bytes, jobs));
        } catch {
          // the save is where a refusal belongs; on screen the page stays as
          // it is, with the cut-out copy over it
          continue;
        }
        if (this.host.doc() !== doc || this.host.busy()) {
          this.again = true;
          return;
        }
        const pdf = await loadPdf(bytes);
        if (this.host.doc() !== doc) {
          pdf.loadingTask.destroy();
          return;
        }
        if (doc.setProjection(srcId, key, pdf)) this.host.changed(srcId);
        else pdf.loadingTask.destroy();
      }
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule();
      }
    }
  }
}
