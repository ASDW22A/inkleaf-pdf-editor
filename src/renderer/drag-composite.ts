// SPDX-License-Identifier: GPL-3.0-or-later
// The picture itself, under the pointer, while it is being moved.
//
// The page draws its own picture where the file has it. Moving it is a mark the
// save writes (see projections.ts), so during the drag the page would still show
// it at the old place. Redrawing the page without it costs a whole raster at the
// moment the drag starts, which is the stall you feel and the reason the page
// looks different mid-drag.
//
// This draws it instead: one copy of the page taken at the press, the picture's
// own pixels cut out of it once, and every frame two drawImage calls — the page
// with the picture's old place painted out, and the picture where the pointer
// has it. Nothing in a frame is awaited, so the picture is in the same frame as
// the event that moved it.

import type { PageView } from './viewer';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * How far the colours just outside a picture may stray before the page counts
 * as having something drawn behind it. Measured on the app's own pages: a plain
 * page or a scan in a margin gives 0 to 3 of 255, artwork crossing the edge
 * gives 60 and up. 24 sits in the gap with room on both sides.
 */
export const FLAT_MAX_SPREAD = 24;

export interface Under {
  /** The colour the picture's old place is filled with: the most common around it. */
  colour: string;
  /** The largest per-channel distance of any sample from that colour, 0-255. */
  spread: number;
  samples: number;
}

export interface CompositeHost {
  /** Where a canvas laid over a page goes, so it sits under the words and the marks. */
  insert(view: PageView, canvas: HTMLCanvasElement): void;
}

export class DragComposite {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  /** The page as the press found it, in device pixels. */
  private snapshot: HTMLCanvasElement | null = null;
  /** The picture's own pixels, cut out of the snapshot once. */
  private picture: HTMLCanvasElement | null = null;
  /** Where the picture sat in the snapshot. */
  private was: [number, number, number, number] = [0, 0, 0, 0];
  /** The colour the page has where the picture is not. */
  private under = 'rgb(255, 255, 255)';
  private view: PageView | null = null;
  private drawn: Box | null = null;
  /** How far the colours around the picture disagreed when it started. */
  private spread = 0;

  constructor(private host: CompositeHost) {}

  /** A box in user space as a rectangle in the page's own device pixels. */
  private deviceRect(view: PageView, box: Box): [number, number, number, number] {
    const t = view.deviceTransform;
    const at = (x: number, y: number): [number, number] => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
    const [ax, ay] = at(box.x, box.y + box.h);
    const [bx, by] = at(box.x + box.w, box.y);
    return [Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)];
  }

  /**
   * The colour the page has around the picture, and how much it disagrees with
   * itself there. A ring of samples, most of them used: on a page with one
   * background colour the answer is that colour to within a level or two, and
   * where something is drawn behind the picture the samples disagree, which is
   * the page this cannot fake with a flat fill.
   */
  measure(ctx: CanvasRenderingContext2D, w: number, h: number, r: [number, number, number, number]): Under | null {
    const [x, y, rw, rh] = r;
    const pad = Math.max(2, Math.round(Math.min(rw, rh) * 0.01));
    const spots: [number, number][] = [];
    const steps = 6;
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      spots.push([x + rw * f, y - pad], [x + rw * f, y + rh + pad]);
      spots.push([x - pad, y + rh * f], [x + rw + pad, y + rh * f]);
    }
    spots.push([x - pad, y - pad], [x + rw + pad, y - pad], [x - pad, y + rh + pad], [x + rw + pad, y + rh + pad]);

    const read: [number, number, number][] = [];
    for (const [sx, sy] of spots) {
      const px = Math.round(sx);
      const py = Math.round(sy);
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      const d = ctx.getImageData(px, py, 1, 1).data;
      read.push([d[0], d[1], d[2]]);
    }
    if (!read.length) return null;

    // the most common colour, counted in 16-level buckets so near-identical
    // pixels of the same paper agree
    const buckets = new Map<string, [number, number, number][]>();
    for (const c of read) {
      const key = `${c[0] >> 4},${c[1] >> 4},${c[2] >> 4}`;
      const list = buckets.get(key);
      if (list) list.push(c);
      else buckets.set(key, [c]);
    }
    let best: [number, number, number][] = read;
    for (const list of buckets.values()) if (list.length > best.length) best = list;
    const mean = best.reduce((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2]] as [number, number, number], [0, 0, 0])
      .map((v) => Math.round(v / best.length)) as [number, number, number];

    let spread = 0;
    for (const c of read) spread = Math.max(spread, Math.abs(c[0] - mean[0]), Math.abs(c[1] - mean[1]), Math.abs(c[2] - mean[2]));
    return { colour: `rgb(${mean[0]}, ${mean[1]}, ${mean[2]})`, spread, samples: read.length };
  }

  /**
   * Starts the composite for the picture at `box`. False when the page has no
   * sharp render to take a copy of, in which case the caller keeps whatever it
   * did before.
   */
  start(view: PageView, box: Box): boolean {
    this.stop();
    const base = view.base;
    if (!view.viewport || !view.renderedKey || !base?.width || !base?.height) return false;
    const was = this.deviceRect(view, box);
    if (was[2] < 1 || was[3] < 1) return false;
    // what the page has around the picture decides whether a flat fill can stand
    // in for its old place: where the samples disagree, something is drawn
    // behind it, and the drag keeps the old path instead of showing a patch
    const under = this.measure(base.getContext('2d') as CanvasRenderingContext2D, base.width, base.height, was);
    if (!under || under.spread > FLAT_MAX_SPREAD) return false;

    const snapshot = document.createElement('canvas');
    snapshot.width = base.width;
    snapshot.height = base.height;
    const sctx = snapshot.getContext('2d', { alpha: false })!;
    sctx.drawImage(base, 0, 0);

    const picture = document.createElement('canvas');
    picture.width = Math.max(1, Math.round(was[2]));
    picture.height = Math.max(1, Math.round(was[3]));
    picture.getContext('2d')!.drawImage(base, was[0], was[1], was[2], was[3], 0, 0, picture.width, picture.height);

    const canvas = document.createElement('canvas');
    canvas.className = 'page-live drag-composite';
    canvas.width = snapshot.width;
    canvas.height = snapshot.height;
    this.host.insert(view, canvas);

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.snapshot = snapshot;
    this.picture = picture;
    this.was = was;
    this.under = under.colour;
    this.spread = under.spread;
    this.view = view;
    this.drawn = { ...box };
    this.draw(box);
    return true;
  }

  /** One frame: the page, its picture's old place painted out, the picture where the pointer has it. */
  draw(box: Box): void {
    const c = this.ctx;
    const view = this.view;
    if (!c || !view || !this.snapshot || !this.picture) return;
    const [nx, ny, nw, nh] = this.deviceRect(view, box);
    this.drawn = { ...box };
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(this.snapshot, 0, 0);
    c.fillStyle = this.under;
    c.fillRect(this.was[0], this.was[1], this.was[2], this.was[3]);
    c.drawImage(this.picture, nx, ny, nw, nh);
    const ratio = view.pixelRatio || 1;
    c.strokeStyle = 'rgba(22, 104, 214, 0.9)';
    c.lineWidth = Math.max(1, 1.25 * ratio);
    c.strokeRect(nx + 0.5, ny + 0.5, Math.max(0, nw - 1), Math.max(0, nh - 1));
  }

  /**
   * Takes it down. Called when the page draws the picture in its new place
   * itself, or when the gesture is cancelled.
   */
  stop(): void {
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
    this.snapshot = null;
    this.picture = null;
    this.view = null;
    this.drawn = null;
  }

  /** Whether a composite is up, where it thinks the picture is, and how flat the page was. */
  state(): { up: boolean; box: Box | null; view: PageView | null; spread: number } {
    return { up: !!this.canvas, box: this.drawn, view: this.view, spread: this.spread };
  }

  /** The canvas it draws into, for the tests that read its pixels. */
  element(): HTMLCanvasElement | null {
    return this.canvas;
  }
}
