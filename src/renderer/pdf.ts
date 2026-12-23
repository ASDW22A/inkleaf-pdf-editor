// SPDX-License-Identifier: GPL-3.0-or-later
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.mjs';

export type { PDFDocumentProxy, PDFPageProxy };
export type PageViewport = ReturnType<PDFPageProxy['getViewport']>;
export const AnnotationMode = pdfjs.AnnotationMode;
export const OPS = pdfjs.OPS;
export const TextLayer = pdfjs.TextLayer;
export type TextLayer = InstanceType<typeof pdfjs.TextLayer>;

/**
 * How many objects pdf-lib reads or writes before it pauses to let the window
 * redraw. Its own defaults (100 read, 50 written) made long documents slow:
 * every pause costs at least 4 ms, and saving a 300-page file (23,000 objects)
 * spent four of its five seconds paused. This many keeps the window
 * responsive while costing almost nothing.
 */
export const PDF_LIB_STEP = 1500;

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  // pdf.js transfers the buffer to its worker, so hand it a copy and keep ours.
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    cMapUrl: './vendor/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: './vendor/pdfjs/standard_fonts/',
    wasmUrl: './vendor/pdfjs/wasm/',
    iccUrl: './vendor/pdfjs/iccs/',
    // XFA forms (many government and tax forms) are laid out as HTML over
    // their pages, to be filled in (xfa.ts)
    enableXfa: true,
    // keeps each font's real name ("ABCDEF+Calibri-Bold") on hand, which
    // Edit text uses to match weight, slant and the original font file
    fontExtraProperties: true,
    // we decrypt with the Rust core before pdf.js ever sees a file, so a
    // password prompt here would mean something has gone wrong
    password: '',
  });
  return task.promise;
}

export interface PageInfo {
  /** Size of the visible page area in points, before rotation. */
  width: number;
  height: number;
  /** The visible area itself, [x0, y0, x1, y1] in user space. */
  view: [number, number, number, number];
  /** The page's own /Rotate, in degrees clockwise. */
  rotate: number;
}

export async function readPageInfo(pdf: PDFDocumentProxy): Promise<PageInfo[]> {
  // ask for every page at once; the worker answers them in parallel, which is
  // far quicker than one round trip per page
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)));
  return pages.map((page) => {
    const [x0, y0, x1, y1] = page.view;
    return { width: x1 - x0, height: y1 - y0, rotate: page.rotate, view: [x0, y0, x1, y1] };
  });
}

/**
 * A viewport for a page, optionally showing only part of it (a crop). pdf.js
 * doesn't export its viewport class, so a crop borrows the constructor from
 * an ordinary viewport.
 */
/**
 * The viewport a page is drawn with: its own box, its crop, or the size a
 * Resize gave it. A resized page draws what is on it scaled to fit that size
 * and centred in it. That is done by drawing a larger area at a larger scale:
 * the content keeps its place inside the page, the page shows the size it was
 * given, and everything laid over the page (its words, its marks) comes from
 * this one viewport, so it moves with the content.
 */
export function pageViewport(
  page: PDFPageProxy,
  scale: number,
  rotation: number,
  crop?: { x: number; y: number; w: number; h: number } | null,
  resize?: { w: number; h: number } | null,
): PageViewport {
  const vp = page.getViewport({ scale, rotation });
  if (!crop && !resize) return vp;
  const Viewport = vp.constructor as new (options: object) => PageViewport;
  const [x0, y0, x1, y1] = page.view as [number, number, number, number];
  const source = crop ?? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const userUnit = (page as unknown as { userUnit?: number }).userUnit ?? 1;
  if (!resize) {
    return new Viewport({
      viewBox: [source.x, source.y, source.x + source.w, source.y + source.h],
      userUnit,
      scale,
      rotation,
      offsetX: 0,
      offsetY: 0,
      dontFlip: false,
    });
  }
  // the size chosen is the size seen, so a page shown on its side takes that
  // box the other way round
  const sideways = rotation % 180 !== 0;
  const target = sideways ? { w: resize.h, h: resize.w } : { w: resize.w, h: resize.h };
  const fit = Math.min(target.w / source.w, target.h / source.h);
  const offX = (target.w - source.w * fit) / 2;
  const offY = (target.h - source.h * fit) / 2;
  const box = { x: source.x - offX / fit, y: source.y - offY / fit, w: target.w / fit, h: target.h / fit };
  return new Viewport({
    viewBox: [box.x, box.y, box.x + box.w, box.y + box.h],
    userUnit,
    scale: scale * fit,
    rotation,
    offsetX: 0,
    offsetY: 0,
    dontFlip: false,
  });
}

const ENCRYPT = new TextEncoder().encode('/Encrypt');

function contains(bytes: Uint8Array, needle: Uint8Array, from: number, to: number): boolean {
  const first = needle[0];
  for (let i = bytes.indexOf(first, from); i !== -1 && i <= to - needle.length; i = bytes.indexOf(first, i + 1)) {
    let j = 1;
    while (j < needle.length && bytes[i + j] === needle[j]) j++;
    if (j === needle.length) return true;
  }
  return false;
}

/**
 * Quick check for encryption. The /Encrypt entry lives in the trailer, which
 * is at the end of the file (and near the start too in "fast web view"
 * files), so there's no need to read the middle of a big PDF.
 *
 * Looking at the file's bytes rather than at its objects is safe here, and
 * stays safe for files InkLeaf writes itself: a trailer - or the dictionary of
 * an xref stream standing in for one - is never packed into an object stream,
 * so "/Encrypt" is always written out plainly. That is the test for this kind
 * of gate: the needle has to be somewhere the writer can't compress. The one
 * that failed it was mayHaveSignatures (digital-signatures.ts), whose
 * "/ByteRange" lives in an ordinary object, which is exactly where a file
 * InkLeaf saves keeps it - so it said "no signatures" for every signed PDF the
 * app had written. Do not trade this check for a full parse on every open.
 */
export function mightBeEncrypted(bytes: Uint8Array): boolean {
  const window = 1 << 20;
  if (bytes.length <= window * 2) return contains(bytes, ENCRYPT, 0, bytes.length);
  return contains(bytes, ENCRYPT, 0, window) || contains(bytes, ENCRYPT, bytes.length - window, bytes.length);
}
