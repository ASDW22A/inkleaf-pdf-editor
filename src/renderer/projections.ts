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
  lifted?(): { srcId: string; annotId: string } | null;
}

export class Projections {
  private timer = 0;
  private running = false;
  private again = false;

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
  async lift() {
    const doc = this.host.doc();
    const what = this.host.lifted?.();
    if (!doc || !what) return;
    const source = doc.sources.get(what.srcId);
    if (!source) return;
    const jobs: { page: number; rects: { x0: number; y0: number; x1: number; y1: number }[]; placements: { box: [number, number, number, number]; matrix: number[] }[] }[] = [];
    for (const page of doc.pages) {
      if (page.src !== what.srcId) continue;
      const annots = doc.annots(page.id);
      const placements: { box: [number, number, number, number]; matrix: number[] }[] = [];
      for (const a of annots) {
        if (a.type !== 'image' || !a.native) continue;
        if (a.id === what.annotId) {
          // the picture being dragged goes off the page, wherever the page has it now
          const at = a.native;
          const matrix = imagePlacement({ ...a, x: at.x, y: at.y, w: at.w, h: at.h });
          matrix[5] += OFF_PAGE;
          placements.push({ box: [at.x, at.y, at.x + at.w, at.y + at.h], matrix });
        } else if (movedPicture(a)) {
          placements.push({ box: [a.native.x, a.native.y, a.native.x + a.native.w, a.native.y + a.native.h], matrix: imagePlacement(a) });
        }
      }
      if (placements.length) jobs.push({ page: page.index, rects: [], placements });
    }
    if (!jobs.length) return;
    let bytes: Uint8Array;
    try {
      ({ pdf: bytes } = await core.redact(source.bytes, jobs));
    } catch {
      // the page stays as it is, with the copy following the pointer
      return;
    }
    const pdf = await loadPdf(bytes);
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
