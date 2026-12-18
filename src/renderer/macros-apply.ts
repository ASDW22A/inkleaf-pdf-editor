// SPDX-License-Identifier: GPL-3.0-or-later
// Applying one macro step to an open document. A document step sets what is
// drawn when the file is saved - the same objects the single-file windows set -
// and never touches the page itself, so build time and run time share one code
// path and there is no second set of defaults to drift.
//
// A picture watermark is the one setting that does not travel as it is stored:
// WatermarkPicture.asset is an id into the document it was picked in, so a step
// carries the picture's data URL and this file re-adds it to the file being
// worked on.

import type { EditorDoc } from './document';
import type { MacroStep } from './macros';
import type { Decor, Watermark, WatermarkPicture } from './types';

/** The picture in a watermark step, as a data URL, put back into this document. */
async function pictureFor(doc: EditorDoc, mark: Watermark | null): Promise<Watermark | null> {
  if (!mark || !mark.picture) return mark;
  const picture = mark.picture;
  // the step carries the picture itself, because the asset id only means
  // something inside the file it was picked in
  const dataUrl = (picture as unknown as { dataUrl?: string }).dataUrl;
  if (!dataUrl) return mark;
  const asset = await doc.addAsset(dataUrl);
  const placed: WatermarkPicture = { ...picture, asset: asset.id };
  return { ...mark, picture: placed };
}

/** Applies one step to the document. Document steps only; finish and output steps come after the export. */
export async function applyDocumentStep(doc: EditorDoc, step: MacroStep): Promise<void> {
  const settings = step.settings as Record<string, unknown>;
  switch (step.kind) {
    case 'numbers':
    case 'hf':
    case 'watermark':
    case 'background': {
      const next = { ...doc.decor } as Decor;
      if (step.kind === 'numbers') next.numbers = (settings.numbers ?? null) as Decor['numbers'];
      if (step.kind === 'hf') {
        next.hf = (settings.hf ?? null) as Decor['hf'];
        next.header = (settings.header ?? next.header) as Decor['header'];
        next.footer = (settings.footer ?? next.footer) as Decor['footer'];
      }
      if (step.kind === 'watermark') next.watermark = await pictureFor(doc, (settings.watermark ?? null) as Watermark | null);
      if (step.kind === 'background') next.background = await pictureFor(doc, (settings.background ?? null) as Watermark | null);
      doc.setDecor(next);
      return;
    }
    case 'crop': {
      // the same margin off each edge of every page; setCrop clips it to each page's own box
      const margin = Number(settings.margin ?? 0);
      const ids = doc.pages.map((p) => p.id);
      doc.setCrop(ids, margin > 0 ? { x: margin, y: margin, w: 0, h: 0, inset: margin } as never : null);
      return;
    }
    case 'rotate': {
      const delta = Number(settings.angle ?? 90);
      doc.rotatePages(doc.pages.map((p) => p.id), delta);
      return;
    }
    default:
      return;
  }
}
