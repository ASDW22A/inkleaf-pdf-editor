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

  constructor(private host: CompositeHost) {}

  /** A box in user space as a rectangle in the page's own device pixels. */
  private deviceRect(view: PageView, box: Box): [number, number, number, number] {
    const t = view.deviceTransform;
    const at = (x: number, y: number): [number, number] => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
    const [ax, ay] = at(box.x, box.y + box.h);
    const [bx, by] = at(box.x + box.w, box.y);
    return [Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)];
  }

  /** The colour the page has just outside the picture, which is what its old place is filled with. */
  private colourUnder(ctx: CanvasRenderingContext2D, w: number, h: number, r: [number, number, number, number]): string {
    const [x, y, rw, rh] = r;
    const pad = 3;
    const spots: [number, number][] = [
      [x - pad, y + rh / 2], [x + rw + pad, y + rh / 2],
      [x + rw / 2, y - pad], [x + rw / 2, y + rh + pad],
      [x - pad, y - pad], [x + rw + pad, y + rh + pad],
    ];
    let n = 0, sr = 0, sg = 0, sb = 0;
    for (const [sx, sy] of spots) {
      const px = Math.round(sx);
      const py = Math.round(sy);
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      const d = ctx.getImageData(px, py, 1, 1).data;
      sr += d[0];
      sg += d[1];
      sb += d[2];
      n++;
    }
    if (!n) return 'rgb(255, 255, 255)';
    return `rgb(${Math.round(sr / n)}, ${Math.round(sg / n)}, ${Math.round(sb / n)})`;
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
    this.under = this.colourUnder(sctx, snapshot.width, snapshot.height, was);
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
    c.strokeStyle = 'rgba(47, 122, 91, 0.9)';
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

  /** Whether a composite is up, and where it thinks the picture is. */
  state(): { up: boolean; box: Box | null; view: PageView | null } {
    return { up: !!this.canvas, box: this.drawn, view: this.view };
  }

  /** The canvas it draws into, for the tests that read its pixels. */
  element(): HTMLCanvasElement | null {
    return this.canvas;
  }
}
