// SPDX-License-Identifier: GPL-3.0-or-later
// Where a moved picture goes.
//
// A picture the PDF itself drew is never copied: its bytes stay as they are
// and only the matrix it is drawn through changes. The save does that to the
// file (exporter.ts) and the display does it to a throwaway copy of the page
// (projections.ts), from the same numbers worked out here.

import { imageLocalSize, rotateVec } from './geometry';
import type { Annot, ImageAnnot, PageRef } from './types';

export interface Placement {
  /** Where the picture sits in the file: [left, bottom, right, top], page space. */
  box: [number, number, number, number];
  /** Where its own unit square should land, page space. */
  matrix: number[];
}

/** The matrix that maps a picture's own unit square onto the page. */
export function imagePlacement(a: ImageAnnot): number[] {
  const { lw, lh } = imageLocalSize(a);
  const [dx, dy] = rotateVec(-lw / 2, -lh / 2, a.angle);
  const rad = (a.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [lw * cos, lw * sin, -lh * sin, lh * cos, a.x + a.w / 2 + dx, a.y + a.h / 2 + dy];
}

/** True when the mark no longer draws the picture where the file has it. */
export function movedPicture(a: ImageAnnot): boolean {
  const at = a.native;
  if (!at) return false;
  const was = imagePlacement({ ...a, x: at.x, y: at.y, w: at.w, h: at.h });
  return imagePlacement(a).some((v, i) => Math.abs(v - was[i]) > 0.01);
}

/** A page's moved pictures, in the shape the core takes (see core.ts RedactJob). */
/**
 * A delete box on a shape he has moved names the place the shape is at now; the
 * file still has its path where it started. Give back the file's own box, and
 * drop the move: a shape that is being taken out has nothing left to move.
 * Without this the save looks for a path at the new place, finds none, and the
 * shape stays in the file - a delete that did nothing.
 */
export function deletesInFileBoxes<T extends { x0: number; y0: number; x1: number; y1: number }>(
  objects: T[],
  shapeMoves: { box: [number, number, number, number]; dx: number; dy: number }[],
): { objects: T[]; shapeMoves: { box: [number, number, number, number]; dx: number; dy: number }[] } {
  if (!objects.length || !shapeMoves.length) return { objects, shapeMoves };
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  const used = new Set<number>();
  const out = objects.map((o) => {
    const i = shapeMoves.findIndex((m) => near(m.box[0] + m.dx, o.x0) && near(m.box[1] + m.dy, o.y0)
      && near(m.box[2] + m.dx, o.x1) && near(m.box[3] + m.dy, o.y1));
    if (i < 0) return o;
    used.add(i);
    const m = shapeMoves[i];
    return { ...o, x0: m.box[0], y0: m.box[1], x1: m.box[2], y1: m.box[3] };
  });
  return { objects: out, shapeMoves: shapeMoves.filter((_, i) => !used.has(i)) };
}

export function placementsOn(annots: readonly Annot[]): Placement[] {
  const found: Placement[] = [];
  for (const a of annots) {
    if (a.type !== 'image' || !a.native || !movedPicture(a)) continue;
    const at = a.native;
    found.push({ box: [at.x, at.y, at.x + at.w, at.y + at.h], matrix: imagePlacement(a) });
  }
  return found;
}

/** What one source needs moved, by the file's own page number. */
export function sourcePlacements(doc: { pages: readonly PageRef[]; annots(pageId: string): readonly Annot[] }, srcId: string): { page: number; placements: Placement[] }[] {
  const jobs: { page: number; placements: Placement[] }[] = [];
  for (const page of doc.pages) {
    if (page.src !== srcId) continue;
    const placements = placementsOn(doc.annots(page.id));
    if (placements.length) jobs.push({ page: page.index, placements });
  }
  return jobs;
}

/** A box in the shape the core takes. */
type Rect = { x0: number; y0: number; x1: number; y1: number };

/** Everything a source's display copy has to show, per page. */
export interface SourceJob {
  page: number;
  rects: Rect[];
  pictureRects: Rect[];
  /** Boxes that take one painted path out and nothing else. */
  objects: Rect[];
  /** Boxes that take words out and nothing else. */
  textObjects: Rect[];
  /** Painted paths drawn somewhere else: a shape he moved. */
  shapeMoves: { box: [number, number, number, number]; dx: number; dy: number }[];
  placements: Placement[];
}

/**
 * What one source needs taken out or moved, in the shape the core takes: the
 * same job the save runs (exporter.ts redactionJobs), so the page on screen
 * shows what the file will hold once it is saved. A delete is therefore really
 * gone from the view the moment it is made, without writing anything.
 */
export function sourceJobs(doc: { pages: readonly PageRef[]; annots(pageId: string): readonly Annot[] }, srcId: string): SourceJob[] {
  const jobs: SourceJob[] = [];
  for (const page of doc.pages) {
    if (page.src !== srcId) continue;
    const annots = doc.annots(page.id);
    const box = (b: { x: number; y: number; w: number; h: number }): Rect => ({ x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h });
    // a box round a picture takes the picture out and leaves the words; a box
    // round a shape takes that shape's own path out and leaves the words
    // printed on it; a redaction, or a box that deletes words, takes everything
    const objectShape = (a: { objectDelete?: boolean; objectKind?: string }) =>
      !!a.objectDelete && (a.objectKind === 'shape' || a.objectKind === 'shading');
    const pictureRects = annots.flatMap((a) =>
      a.type === 'image' && a.cover ? [a.cover]
        : a.type === 'redact' && a.objectDelete && a.objectKind === 'image' ? [a] : []).map(box);
    const objectText = (a: { objectDelete?: boolean; objectKind?: string }) =>
      !!a.objectDelete && a.objectKind === 'text';
    const rects = annots.flatMap((a) => (a.type === 'replace' ? [a.cover]
      : a.type === 'redact' && !(a.objectDelete && (a.objectKind === 'image' || objectShape(a) || objectText(a))) ? [a]
        : [])).map(box);
    const textObjects = annots.flatMap((a) => (a.type === 'redact' && objectText(a) ? [a] : []))
      .map((a) => box(a as unknown as { x: number; y: number; w: number; h: number }));
    const shapeMoves = annots.flatMap((a) => (a.type === 'redact' && objectShape(a) && a.objectMove
      ? [{ box: [a.x, a.y, a.x + a.w, a.y + a.h] as [number, number, number, number], dx: a.objectMove.dx, dy: a.objectMove.dy }] : []));
    const deletes = annots.flatMap((a) => (a.type === 'redact' && objectShape(a) && !a.objectMove ? [a] : []))
      .map((a) => box(a as unknown as { x: number; y: number; w: number; h: number }));
    // a delete on a shape that has been moved names where the shape is now
    const fixed = deletesInFileBoxes(deletes, shapeMoves);
    const objects = fixed.objects;
    const moves = fixed.shapeMoves;
    const placements = placementsOn(annots);
    if (!rects.length && !pictureRects.length && !objects.length && !textObjects.length && !moves.length && !placements.length) continue;
    jobs.push({ page: page.index, rects, pictureRects, objects, textObjects, shapeMoves: moves, placements });
  }
  return jobs;
}

/**
 * Identifies what a source's display copy should show, so a copy made earlier
 * can be told apart from one the marks have since made out of date. Empty when
 * nothing on that source has moved or been taken out.
 */
export function placementSignature(doc: { pages: readonly PageRef[]; annots(pageId: string): readonly Annot[] }, srcId: string): string {
  const jobs = sourceJobs(doc, srcId);
  return jobs.length ? JSON.stringify(jobs) : '';
}
