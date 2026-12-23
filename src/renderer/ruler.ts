// SPDX-License-Identifier: GPL-3.0-or-later
// Ruler: Foxit's View › Ruler, a scale along the top and the left of the page
// you are reading, in centimetres, that follows the zoom, the scroll and the
// page you are on. Zero is the page's own top-left corner - the paper, not the
// window - so it measures the page and not the desk around it, which is what
// it is for: "is this margin 2 cm or 3?", "how wide is this table?".
//
// It is drawn on two small canvases pinned to the window's top-left corner and
// redrawn when anything it depends on moves. Nothing about the document
// changes, so it writes nothing and nothing is undone.

import type { Viewer } from './viewer';

/** Points in a centimetre: 72 to the inch, 2.54 to the centimetre. */
const PT_PER_CM = 72 / 2.54;
/** How tall the top scale and how wide the left one, in CSS pixels. */
const BAND = 18;

export class Ruler {
  readonly el: HTMLElement;
  private readonly across: HTMLCanvasElement;
  private readonly down: HTMLCanvasElement;
  private on = false;
  private frame = 0;

  constructor(private readonly viewer: Viewer, private readonly viewport: HTMLElement) {
    this.across = document.createElement('canvas');
    this.across.className = 'ruler-h';
    this.down = document.createElement('canvas');
    this.down.className = 'ruler-v';
    this.el = document.createElement('div');
    this.el.id = 'ruler';
    this.el.className = 'ruler';
    this.el.hidden = true;
    this.el.append(this.across, this.down);
    viewport.prepend(this.el);

    viewport.addEventListener('scroll', () => this.schedule(), { passive: true });
    window.addEventListener('resize', () => this.schedule());
    viewer.addEventListener('zoom', () => this.schedule());
    viewer.addEventListener('pagechange', () => this.schedule());
    viewer.addEventListener('modechange', () => this.schedule());
  }

  get shown() {
    return this.on;
  }

  toggle() {
    this.set(!this.on);
  }

  set(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.el.hidden = !on;
    // drawn now rather than on the next frame, so it is never up and blank
    if (on) this.draw();
  }

  /** Redraws once the window has settled, however many things moved at once. */
  schedule() {
    if (!this.on) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  draw() {
    if (!this.on) return;
    const vp = this.viewport.getBoundingClientRect();
    const width = Math.max(0, Math.round(vp.width));
    const height = Math.max(0, Math.round(vp.height));
    if (!width || !height) return;

    // the page as it is on screen, and the zoom the window is at: the page's
    // own element is what the numbers have to line up with, whether or not its
    // view has been registered yet
    const el = this.viewport.querySelector<HTMLElement>('.page');
    const scale = this.viewer.scale;
    const perCm = scale * PT_PER_CM;
    const page = el ? el.getBoundingClientRect() : null;
    // where the page's own corner is, in the window's coordinates
    const ox = page ? page.left - vp.left : 0;
    const oy = page ? page.top - vp.top : 0;

    const css = getComputedStyle(document.body);
    const colors = {
      paper: css.getPropertyValue('--panel').trim() || '#ffffff',
      ink: css.getPropertyValue('--ink-2').trim() || '#5b6470',
      edge: css.getPropertyValue('--line').trim() || '#d5d9de',
      accent: css.getPropertyValue('--accent').trim() || '#2f6fed',
    };
    const dpr = window.devicePixelRatio || 1;
    // zoomed out far enough that a label every centimetre would collide
    const every = perCm >= 34 ? 1 : perCm >= 14 ? 5 : 10;

    const across = this.across;
    across.width = Math.round(width * dpr);
    across.height = Math.round(BAND * dpr);
    across.style.width = `${width}px`;
    across.style.height = `${BAND}px`;
    const a = across.getContext('2d');
    if (!a) return;
    a.setTransform(dpr, 0, 0, dpr, 0, 0);
    a.fillStyle = colors.paper;
    a.fillRect(0, 0, width, BAND);
    a.fillStyle = colors.edge;
    a.fillRect(0, BAND - 1, width, 1);
    if (page) {
      // the page's own width, shaded, so the scale shows what it measures
      a.fillStyle = colors.accent;
      a.globalAlpha = 0.08;
      a.fillRect(ox, 0, page.width, BAND - 1);
      a.globalAlpha = 1;
      a.fillStyle = colors.ink;
      a.font = '9px system-ui, sans-serif';
      a.textBaseline = 'top';
      const first = Math.max(0, Math.ceil((0 - ox) / perCm));
      const last = Math.floor((width - ox) / perCm);
      for (let cm = first; cm <= last; cm++) {
        const x = Math.round(ox + cm * perCm) + 0.5;
        a.fillRect(x, BAND - 7, 1, 6);
        if (cm % every === 0 && x > 12) a.fillText(String(cm), x + 2, 2);
        const half = Math.round(ox + (cm + 0.5) * perCm) + 0.5;
        if (half < width) a.fillRect(half, BAND - 4, 1, 3);
      }
    }

    const down = this.down;
    down.width = Math.round(BAND * dpr);
    down.height = Math.round(height * dpr);
    down.style.width = `${BAND}px`;
    down.style.height = `${height}px`;
    const d = down.getContext('2d');
    if (!d) return;
    d.setTransform(dpr, 0, 0, dpr, 0, 0);
    d.fillStyle = colors.paper;
    d.fillRect(0, 0, BAND, height);
    d.fillStyle = colors.edge;
    d.fillRect(BAND - 1, 0, 1, height);
    if (page) {
      d.fillStyle = colors.accent;
      d.globalAlpha = 0.08;
      d.fillRect(0, oy, BAND - 1, page.height);
      d.globalAlpha = 1;
      d.fillStyle = colors.ink;
      d.font = '9px system-ui, sans-serif';
      d.textBaseline = 'top';
      const first = Math.max(0, Math.ceil((0 - oy) / perCm));
      const last = Math.floor((height - oy) / perCm);
      for (let cm = first; cm <= last; cm++) {
        const y = Math.round(oy + cm * perCm) + 0.5;
        d.fillRect(BAND - 7, y, 6, 1);
        if (cm % every === 0 && y > 12) {
          // the number reads up the side, as on a ruler
          d.save();
          d.translate(9, y + 2);
          d.rotate(-Math.PI / 2);
          d.fillText(String(cm), 0, 0);
          d.restore();
        }
        const half = Math.round(oy + (cm + 0.5) * perCm) + 0.5;
        if (half < height) d.fillRect(BAND - 4, half, 3, 1);
      }
    }
  }
}
