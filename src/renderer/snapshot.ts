// SPDX-License-Identifier: GPL-3.0-or-later
// Snapshot: Foxit's Home › Snapshot - drag a box over the page and that piece
// of it goes to the clipboard as a picture, to paste into a message, a slide
// or a chat. It copies the pixels the page is drawn with, at the sharp
// render's own resolution and not the screen's, so a snapshot taken while
// zoomed out is still legible.
//
// It is a one-shot tool, as Foxit's is: after the box is copied the tool goes
// back to Select, and Esc or a click with nothing dragged leaves the document
// as it was. Nothing is written to the file.

import { t } from '../shared/i18n';
import { logCaught } from './debug-log';
import { h, toast } from './ui';
import type { PageView, Viewer } from './viewer';

const api = window.inkleaf;

/** A box smaller than this on either side was a click, not a snapshot. */
const MIN_SIDE = 3;

export class Snapshot {
  private on = false;
  private start: { view: PageView; x: number; y: number } | null = null;
  private box: HTMLElement | null = null;

  constructor(
    private readonly viewer: Viewer,
    private readonly viewport: HTMLElement,
    private readonly onChange: () => void,
  ) {
    // the capture phase, so the box is drawn instead of the page's own tools
    // seeing the drag: a snapshot is not an edit
    viewport.addEventListener('pointerdown', (e) => this.down(e), true);
    window.addEventListener('pointermove', (e) => this.move(e), true);
    window.addEventListener('pointerup', (e) => void this.up(e), true);
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.on) return;
      e.preventDefault();
      this.set(false);
    }, true);
  }

  get active() {
    return this.on;
  }

  toggle() {
    this.set(!this.on);
  }

  set(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.viewport.classList.toggle('snapshotting', on);
    if (!on) {
      this.start = null;
      this.clearBox();
    } else {
      toast(t('Drag a box over the page to copy that part as a picture.'), 'info', 4000);
    }
    this.onChange();
  }

  private down(e: PointerEvent) {
    if (!this.on || e.button !== 0) return;
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('.page');
    const id = el?.dataset.pageId;
    const view = id ? this.viewer.views.get(id) : undefined;
    if (!el || !view) return;
    e.preventDefault();
    e.stopPropagation();
    this.start = { view, x: e.clientX, y: e.clientY };
    this.clearBox();
    const at = el.getBoundingClientRect();
    this.box = h('div', { class: 'snapshot-box' });
    this.box.style.left = `${e.clientX - at.left}px`;
    this.box.style.top = `${e.clientY - at.top}px`;
    el.append(this.box);
  }

  private move(e: PointerEvent) {
    const start = this.start;
    if (!start || !this.box) return;
    const at = start.view.el.getBoundingClientRect();
    const x = Math.min(start.x, e.clientX) - at.left;
    const y = Math.min(start.y, e.clientY) - at.top;
    this.box.style.left = `${x}px`;
    this.box.style.top = `${y}px`;
    this.box.style.width = `${Math.abs(e.clientX - start.x)}px`;
    this.box.style.height = `${Math.abs(e.clientY - start.y)}px`;
  }

  private async up(e: PointerEvent) {
    const start = this.start;
    this.start = null;
    this.clearBox();
    if (!start) return;
    const at = start.view.el.getBoundingClientRect();
    const left = Math.min(start.x, e.clientX) - at.left;
    const top = Math.min(start.y, e.clientY) - at.top;
    const width = Math.abs(e.clientX - start.x);
    const height = Math.abs(e.clientY - start.y);
    // the tool is done either way: a click with nothing dragged is not a snapshot
    this.set(false);
    if (width < MIN_SIDE || height < MIN_SIDE) {
      toast(t('A snapshot needs a box: drag across the part of the page you want.'), 'info');
      return;
    }
    try {
      const copied = await this.copy(start.view, left, top, width, height);
      if (copied) toast(t('The picture is on the clipboard. Paste it wherever you need it.'), 'success', 4000);
      else toast(t('Couldn’t copy the picture.'), 'error');
    } catch (err) {
      logCaught('snapshot.ts copy', err);
      toast(t('Couldn’t copy the picture.'), 'error');
    }
  }

  /** That piece of the page as a PNG on the system clipboard: the size it took, or null. */
  private async copy(view: PageView, left: number, top: number, width: number, height: number): Promise<{ width: number; height: number } | null> {
    const source = view.base.width && view.base.height ? view.base : view.preview;
    if (!source.width || !source.height || !view.el.clientWidth) return null;
    // the sharp render is drawn at the window's device pixels, the box in CSS
    // ones: the same piece of page is a bigger box in the picture
    const ratio = source.width / view.el.clientWidth;
    const sx = Math.max(0, Math.round(left * ratio));
    const sy = Math.max(0, Math.round(top * ratio));
    const sw = Math.min(source.width - sx, Math.round(width * ratio));
    const sh = Math.min(source.height - sy, Math.round(height * ratio));
    if (sw < 1 || sh < 1) return null;
    const out = document.createElement('canvas');
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
    if (!blob || !api.copyImage) return null;
    return api.copyImage(new Uint8Array(await blob.arrayBuffer()));
  }

  private clearBox() {
    this.box?.remove();
    this.box = null;
  }
}
