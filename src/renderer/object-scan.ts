// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 2, E1 only: enumerate native PDF objects on a page without any
// content-stream surgery. Only the top-level content stream is selectable;
// objects painted through a Form XObject (paintXObject) are reported but
// left unavailable (greyed) — Foxit parity.
//
// Non-text objects come from the pdf.js operator list: a PDFOperatorList
// ({ fnArray, argsArray }), whose fnArray holds numeric OPS codes, not
// names. Path points are rebuilt through the save/restore/transform ops
// so bboxes come out in PDF user space (the same space the text runs from
// text-finder.ts use). Text objects come from pageRuns().
//
// opIndex identifies an object within one scan of one page render. It is
// session-ephemeral: callers must convert it to an Annot or exporter job
// immediately and never persist it (see PageObject).

import { OPS } from './pdf';
import type { PDFPageProxy } from './pdf';
import { pageRuns, runBox } from './text-finder';
import type { Box } from './types';

export interface PageObject {
  kind: 'text' | 'image' | 'shape' | 'shading';
  /** Bounding box in PDF user space (1 unit = 1 point = 1/72 inch). */
  box: Box;
  /** Index within the scanned operator/run list — never persisted. */
  opIndex: number;
  /** True for objects we can see but E1 cannot edit (inside a Form XObject). */
  unavailable?: boolean;
  /**
   * Images only: intrinsic pixel size when the operator list carries it, and
   * the name of the picture object the op paints.
   */
  image?: { widthPx?: number; heightPx?: number; ref?: string };
  /** Shading only: true when the box is the page box, not a clip path. */
  shading?: { approx: boolean };
}

export const ALL_KINDS: PageObject['kind'][] = ['text', 'image', 'shape', 'shading'];

export function available(obj: PageObject): boolean {
  return !obj.unavailable;
}

/** A 2x3 transformation matrix: [a b c d e f]. */
type Mat = number[];
type Pt = { x: number; y: number };

const identity = (): Mat => [1, 0, 0, 1, 0, 0];

/** Matrix product a x b (apply b first, then a), PDF concatenation order. */
function compose(a: Mat, b: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = a;
  const [a2, b2, c2, d2, e2, f2] = b;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

function applyPoint(m: Mat, x: number, y: number): Pt {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function boxFromPoints(pts: Pt[], ctm: Mat): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    const q = applyPoint(ctm, p.x, p.y);
    x0 = Math.min(x0, q.x);
    y0 = Math.min(y0, q.y);
    x1 = Math.max(x1, q.x);
    y1 = Math.max(y1, q.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Bbox of the unit square mapped through m (how pdf.js places images). */
function unitBox(m: Mat): Box {
  return boxFromPoints([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }], m);
}

function isMat(v: unknown): v is Mat {
  return Array.isArray(v) && v.length >= 6 && v.every((n) => typeof n === 'number');
}

interface ImgLike {
  width?: number;
  height?: number;
}

function imageInfo(args: unknown[]): PageObject['image'] {
  const first = args[0] as ImgLike | string | undefined;
  const info: NonNullable<PageObject['image']> = {};
  // a named picture's op carries [name, width, height]; an inline one carries
  // the picture itself, which has no name to recognise it by
  if (typeof first === 'string') info.ref = first;
  const inline = typeof first === 'object' && first !== null ? first : undefined;
  const w = typeof args[1] === 'number' ? args[1] : inline?.width;
  const h = typeof args[2] === 'number' ? args[2] : inline?.height;
  if (typeof w === 'number') info.widthPx = w;
  if (typeof h === 'number') info.heightPx = h;
  return Object.keys(info).length ? info : undefined;
}

/**
 * Enumerate the native objects on one page. This is the only E1 entry
 * point: callers act on the results immediately (see the header note on
 * opIndex lifetimes).
 */
export async function scanPageObjects(page: PDFPageProxy): Promise<PageObject[]> {
  const [text, nonText] = await Promise.all([scanText(page), scanNonText(page)]);
  return [...nonText, ...text];
}

/**
 * Just the objects the page draws, with no text runs: what picking a picture
 * needs, and cheaper than the whole page because the words are read separately.
 */
export async function scanPageDrawn(page: PDFPageProxy): Promise<PageObject[]> {
  return scanNonText(page);
}

async function scanText(page: PDFPageProxy): Promise<PageObject[]> {
  const runs = await pageRuns(page);
  const out: PageObject[] = [];
  runs.forEach((run, i) => {
    const box = runBox(run, 0);
    if (box.w > 0 && box.h > 0) out.push({ kind: 'text', box, opIndex: i });
  });
  return out;
}

async function scanNonText(page: PDFPageProxy): Promise<PageObject[]> {
  const list = await page.getOperatorList();
  const { fnArray, argsArray } = list;
  const objects: PageObject[] = [];
  const ctmStack: Mat[] = [];
  let ctm = identity();
  let path: Pt[] = [];
  let clipBox: Box | null = null;
  /** Index of the last constructPath that may still turn out to be a clip. */
  let pendingAt = -1;
  /** The box of that path, worked out when it was read. */
  let pendingBox: Box | null = null;
  /** True while the fill colour is a shading pattern (a gradient panel). */
  let fillShading = false;

  /** Records a painted path: a shading when it is filled with a pattern, else a shape. */
  const pushPath = (box: Box | null, opIndex: number) => {
    if (!box || box.w <= 0 || box.h <= 0) return;
    if (fillShading) objects.push({ kind: 'shading', box, opIndex, shading: { approx: false } });
    else objects.push({ kind: 'shape', box, opIndex });
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] as unknown[];

    // A path that painted nothing is only there to clip what comes next (the
    // clip op follows its constructPath), and a shading fill uses that clip as
    // its own box. Painted paths are recorded where they are read.
    if (pendingAt >= 0) {
      const box = pendingBox;
      pendingAt = -1;
      pendingBox = null;
      if (fn === OPS.clip || fn === OPS.eoClip || fn === OPS.shadingFill) {
        if (box) clipBox = box;
      }
    }

    switch (fn) {
      case OPS.save:
        ctmStack.push(ctm.slice());
        break;
      case OPS.restore:
        ctm = ctmStack.pop() ?? identity();
        break;
      case OPS.transform: {
        // pdf.js passes the matrix as the op's own operands ([a b c d e f]);
        // some builds wrap it in an array
        const m = isMat(args) ? args : isMat(args[0]) ? args[0] : null;
        if (m) ctm = compose(ctm, m);
        break;
      }
      case OPS.moveTo:
      case OPS.lineTo:
        path.push({ x: args[0] as number, y: args[1] as number });
        break;
      case OPS.curveTo:
        path.push({ x: args[0] as number, y: args[1] as number });
        path.push({ x: args[2] as number, y: args[3] as number });
        path.push({ x: args[4] as number, y: args[5] as number });
        break;
      case OPS.curveTo2:
        path.push({ x: args[0] as number, y: args[1] as number });
        path.push({ x: args[2] as number, y: args[3] as number });
        break;
      case OPS.curveTo3:
        path.push({ x: args[0] as number, y: args[1] as number });
        path.push({ x: args[2] as number, y: args[3] as number });
        break;
      case OPS.closePath:
        break;
      case OPS.constructPath: {
        // pdf.js bundles a whole path into one op: [paint, [commands], minMax].
        // The paint operand says what the path was for — a fill, a stroke, or
        // nothing at all when a clip follows (endPath) — and minMax is the
        // path's own box, [x0, y0, x1, y1], so that is the box we want.
        const paint = args[0] as number;
        const minMax = args[2] as ArrayLike<number> | undefined;
        let box: Box | null = null;
        if (minMax && typeof minMax.length === 'number' && minMax.length === 4 && typeof minMax[0] === 'number') {
          box = boxFromPoints([{ x: minMax[0], y: minMax[1] }, { x: minMax[2], y: minMax[3] }], ctm);
        } else if (path.length >= 2) {
          // an older pdf.js leaves the path in the ops before this one
          box = boxFromPoints(path, ctm);
        }
        path = [];
        if (paint === OPS.fill || paint === OPS.eoFill || paint === OPS.stroke || paint === OPS.fillStroke || paint === OPS.eoFillStroke) {
          pushPath(box, i);
        } else {
          pendingAt = i;
          pendingBox = box;
        }
        break;
      }
      case OPS.rectangle: {
        const [x, y, w, h] = args as number[];
        path.push({ x, y }, { x: x + w, y: y + h });
        break;
      }
      case OPS.fill:
      case OPS.stroke:
      case OPS.fillStroke:
      case OPS.eoFill:
      case OPS.eoFillStroke:
        // only an older pdf.js paints a path with a separate op
        pushPath(path.length >= 2 ? boxFromPoints(path, ctm) : null, i);
        path = [];
        break;
      case OPS.endPath:
        path = [];
        break;
      case OPS.clip:
      case OPS.eoClip:
        // Clipping intersects the current clip with this path but does not
        // consume it (endPath follows); remember it for a following shFill.
        // The path itself was read with the constructPath above.
        break;
      case OPS.shadingFill: {
        const hadClip = clipBox !== null;
        const box = clipBox ?? pageBox(page);
        clipBox = null;
        path = [];
        if (box.w > 0 && box.h > 0) {
          objects.push({ kind: 'shading', box, opIndex: i, shading: { approx: !hadClip } });
        }
        break;
      }
      case OPS.setFillColorSpace:
        // a pattern colour space says the next colour is a pattern, not a plain colour
        fillShading = false;
        break;
      case OPS.setFillColorN:
        // ['Shading', patternId, matrix] for a gradient, ['Pattern', …] otherwise
        fillShading = args[0] === 'Shading';
        break;
      case OPS.setFillRGBColor:
      case OPS.setFillGray:
      case OPS.setFillCMYKColor:
        fillShading = false;
        break;
      case OPS.paintImageXObject: {
        // args are [image] (transform already applied via OPS.transform) or
        // [image, transform] depending on the pdf.js version's evaluator.
        const m = isMat(args[1]) ? args[1] : ctm;
        const box = unitBox(m);
        if (box.w > 0 && box.h > 0) {
          objects.push({ kind: 'image', box, opIndex: i, image: imageInfo(args) });
        }
        break;
      }
      case OPS.paintInlineImageXObject:
        // An inline picture (BI ... EI) is drawn inside the page's content
        // stream, not through a named XObject, so the save has nothing to
        // point at when it is asked to move or remove one: it either leaves
        // the picture where it was or refuses the file. Left out of what can
        // be picked until it can be edited for real.
        break;
      case OPS.paintXObject:
        // A Form XObject: its contents are not in this operator list, so
        // E1 can show where it lands but cannot edit inside it.
        objects.push({ kind: 'image', box: unitBox(ctm), opIndex: i, unavailable: true });
        break;
      default:
        break;
    }
  }
  return objects;
}

function pageBox(page: PDFPageProxy): Box {
  const vp = page.getViewport({ scale: 1 });
  return { x: 0, y: 0, w: vp.width, h: vp.height };
}
