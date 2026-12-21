// SPDX-License-Identifier: GPL-3.0-or-later
// Compare two PDFs word by word. Both are shown side by side with removed
// words marked on the left and added words on the right, and a list of every
// change to step through.
//
// The comparison works on the text, not the pixels: it finds the smallest set
// of words to remove and add to turn one version into the other (the Myers
// diff), first line by line and then word by word inside changed lines, which
// keeps it quick even for long documents.
//
// The text it compares is the text as a reader reads it (text-finder.ts): a
// right-to-left line is put in reading order rather than the order the file
// drew it, a line drawn one glyph per text item is read as words and not as
// letters, and each word is folded the way a search folds it (text-search.ts),
// so harakat, a tatweel, a joined form or an alef written with a hamza are the
// same word on both sides and never a change.

import { t } from '../shared/i18n';
import { loadPdf, PDFDocumentProxy } from './pdf';
import { matchQuads, pageLines, placeQuad, Quad, readLine } from './text-finder';
import { fold } from './text-search';
import { h, icon } from './ui';

interface Word {
  /** The word as the page reads it, which is what the list shows. */
  text: string;
  /** The word folded: what the comparison compares. */
  key: string;
  page: number;
  /** One box per run the word covers; a shaped line draws it a letter at a time. */
  quads: Quad[];
}

interface Line {
  /** The line's folded words, joined: what the line-by-line pass compares. */
  key: string;
  words: Word[];
}

interface Change {
  removed: Word[];
  added: Word[];
}

type Op = { kind: 'same' | 'del' | 'add'; a: number; b: number };

/**
 * Myers' shortest edit script between two lists. Returns null when they
 * differ by more than `limit` edits (too different to be worth showing).
 */
export function diff(a: string[], b: string[], limit = 4000): Op[] | null {
  const n = a.length, m = b.length, max = n + m;
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= Math.min(max, limit); d++) {
    trace.push(v.slice());
    const next = v;
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && next[offset + k - 1] < next[offset + k + 1]) ? next[offset + k + 1] : next[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    v = next;
    if (found >= 0) {
      trace.push(v.slice());
      break;
    }
  }
  if (found < 0) return null;

  // walk back through the saved frontiers to recover the edits
  const ops: Op[] = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = prev[offset + pk], py = px - pk;
    while (x > px && y > py) ops.push({ kind: 'same', a: --x, b: --y });
    if (down) ops.push({ kind: 'add', a: x, b: --y });
    else ops.push({ kind: 'del', a: --x, b: y });
  }
  while (x > 0 && y > 0) ops.push({ kind: 'same', a: --x, b: --y });
  return ops.reverse();
}

async function linesOf(pdf: PDFDocumentProxy, progress: (n: number) => void): Promise<Line[]> {
  const lines: Line[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    progress(p);
    const page = await pdf.getPage(p);
    // the page's own lines, each read the way Find reads it: in its own
    // direction, with a word space where the page leaves one
    for (const line of await pageLines(page)) {
      const read = readLine(line);
      const words: Word[] = [];
      for (const m of read.text.matchAll(/\S+/g)) {
        const key = fold(m[0]);
        // a lone haraka, or the space between two runs, is not a word
        if (!key) continue;
        const from = m.index!, to = from + m[0].length;
        words.push({ text: m[0], key, page: p - 1, quads: matchQuads(read, from, to) });
      }
      if (words.length) lines.push({ key: words.map((w) => w.key).join(' '), words });
    }
  }
  return lines;
}

/** Words removed and added, grouped into changes in reading order. */
function changes(a: Line[], b: Line[]): Change[] | null {
  const byLine = diff(a.map((l) => l.key), b.map((l) => l.key), 3000);
  if (!byLine) return null;
  const out: Change[] = [];
  let removedLines: Line[] = [], addedLines: Line[] = [];
  const flush = () => {
    if (!removedLines.length && !addedLines.length) return;
    // within the changed block, find exactly which words differ
    const aw = removedLines.flatMap((l) => l.words), bw = addedLines.flatMap((l) => l.words);
    const ops = diff(aw.map((w) => w.key), bw.map((w) => w.key), 2000);
    if (!ops) {
      out.push({ removed: aw, added: bw });
    } else {
      let cur: Change | null = null;
      for (const op of ops) {
        if (op.kind === 'same') {
          if (cur) out.push(cur);
          cur = null;
          continue;
        }
        cur ??= { removed: [], added: [] };
        if (op.kind === 'del') cur.removed.push(aw[op.a]);
        else cur.added.push(bw[op.b]);
      }
      if (cur) out.push(cur);
    }
    removedLines = [];
    addedLines = [];
  };
  for (const op of byLine) {
    if (op.kind === 'same') flush();
    else if (op.kind === 'del') removedLines.push(a[op.a]);
    else addedLines.push(b[op.b]);
  }
  flush();
  return out;
}

const excerpt = (words: Word[]) => {
  const text = words.map((w) => w.text).join(' ');
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};

/** Letters that read right to left: Arabic, Hebrew and their joined forms. */
const RTL = /[\u0590-\u05ff\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

/** Which way a run of words reads, so the list shows it the way the page does. */
const directionOf = (text: string) => (RTL.test(text) ? 'rtl' : 'ltr');

/** One side of the comparison: a scrolling column of rendered pages. */
class Column {
  readonly el: HTMLDivElement;
  private pages: HTMLDivElement[] = [];
  private scales: number[] = [];
  private observer: IntersectionObserver;

  constructor(private pdf: PDFDocumentProxy, private title: string, private side: 'old' | 'new') {
    this.el = h('div', { class: 'cmp-col' });
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) void this.render(Number((e.target as HTMLElement).dataset.index));
    }, { root: this.el, rootMargin: '600px 0px' });
  }

  async build(width: number, marks: Map<number, Quad[]>) {
    this.el.replaceChildren(h('div', { class: 'cmp-title' }, h('span', { class: `cmp-badge ${this.side}` }, this.side === 'old' ? t('Before') : t('After')), h('span', { dir: 'auto' }, this.title)));
    for (let i = 0; i < this.pdf.numPages; i++) {
      const page = await this.pdf.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      const scale = width / vp.width;
      const view = page.getViewport({ scale });
      const el = h('div', { class: 'cmp-page', 'data-index': String(i), style: `width:${Math.floor(view.width)}px;height:${Math.floor(view.height)}px` });
      for (const q of marks.get(i) ?? []) {
        const mark = h('div', { class: `cmp-mark ${this.side}` });
        placeQuad(mark, q, (x, y) => view.convertToViewportPoint(x, y) as [number, number], 1);
        el.append(mark);
      }
      this.pages.push(el);
      this.scales.push(scale);
      this.el.append(el);
      this.observer.observe(el);
    }
  }

  private async render(i: number) {
    const el = this.pages[i];
    if (!el || el.dataset.drawn) return;
    el.dataset.drawn = '1';
    const page = await this.pdf.getPage(i + 1);
    const ratio = window.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: this.scales[i] * ratio });
    const canvas = h('canvas', { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
    el.prepend(canvas);
  }

  /** Scrolls so a word on a page is a third of the way down. */
  reveal(page: number, quad: Quad | undefined) {
    const el = this.pages[page];
    if (!el) return;
    let top = el.offsetTop;
    if (quad) top += el.offsetHeight - quad[0][1] * this.scales[page] - 4;
    this.el.scrollTo({ top: top - this.el.clientHeight / 3, behavior: 'smooth' });
  }

  destroy() {
    this.observer.disconnect();
    void this.pdf.loadingTask.destroy();
  }
}

/**
 * Shows the comparison over the whole window. `before` is the other file,
 * `after` the open document (as it is now, edits included).
 */
export async function showComparison(
  before: { name: string; bytes: Uint8Array },
  after: { name: string; bytes: Uint8Array },
  progress: (message: string) => void,
): Promise<void> {
  const oldPdf = await loadPdf(before.bytes);
  const newPdf = await loadPdf(after.bytes);
  const a = await linesOf(oldPdf, (n) => progress(t('Reading “{name}”, page {n} of {total}…', { name: before.name, n, total: oldPdf.numPages })));
  const b = await linesOf(newPdf, (n) => progress(t('Reading “{name}”, page {n} of {total}…', { name: after.name, n, total: newPdf.numPages })));
  progress(t('Comparing…'));
  const found = changes(a, b);

  const marksOld = new Map<number, Quad[]>(), marksNew = new Map<number, Quad[]>();
  for (const c of found ?? []) {
    for (const w of c.removed) marksOld.set(w.page, [...(marksOld.get(w.page) ?? []), ...w.quads]);
    for (const w of c.added) marksNew.set(w.page, [...(marksNew.get(w.page) ?? []), ...w.quads]);
  }

  const left = new Column(oldPdf, before.name, 'old');
  const right = new Column(newPdf, after.name, 'new');
  const list = h('div', { class: 'cmp-list' });
  const count = h('span', { class: 'cmp-count' });
  const close = h('button', { class: 'btn' }, icon('x'), t('Close'));
  const prev = h('button', { class: 'btn btn-ghost', title: t('Previous change') }, icon('arrow-up'));
  const next = h('button', { class: 'btn btn-ghost', title: t('Next change') }, icon('arrow-down'));
  const overlay = h('div', { class: 'compare-view', role: 'dialog', 'aria-label': t('Compare documents') },
    h('header', { class: 'cmp-head' }, icon('git-compare'), h('strong', {}, t('Compare')), count, h('span', { class: 'spacer' }), prev, next, close),
    h('div', { class: 'cmp-body' }, left.el, right.el, list));
  document.body.append(overlay);

  const colWidth = Math.max(280, Math.floor((overlay.clientWidth - 300 - 64) / 2));
  await Promise.all([left.build(colWidth, marksOld), right.build(colWidth, marksNew)]);

  let current = -1;
  const items: HTMLElement[] = [];
  const go = (i: number) => {
    if (!found?.length) return;
    current = (i + found.length) % found.length;
    const c = found[current];
    const first = (ws: Word[]) => ws[0];
    const ra = first(c.removed), rb = first(c.added);
    // a pure addition has no words on the left: show the nearest spot there
    if (ra) left.reveal(ra.page, ra.quads[0]);
    if (rb) right.reveal(rb.page, rb.quads[0]);
    if (!ra && rb) left.reveal(Math.min(rb.page, oldPdf.numPages - 1), undefined);
    if (!rb && ra) right.reveal(Math.min(ra.page, newPdf.numPages - 1), undefined);
    items.forEach((el, k) => el.classList.toggle('current', k === current));
    items[current]?.scrollIntoView({ block: 'nearest' });
  };

  if (!found) {
    count.textContent = t('These documents are too different to compare word by word.');
  } else if (!found.length) {
    count.textContent = t('No differences in the text.');
    list.append(h('div', { class: 'side-empty' }, icon('check'), h('p', {}, t('The words are identical. (Pictures and layout aren’t compared.)'))));
  } else {
    count.textContent = t('{count, plural, one {# change} other {# changes}}', { count: found.length });
    found.forEach((c, i) => {
      const page = (c.added[0] ?? c.removed[0]).page + 1;
      const gone = c.removed.length ? excerpt(c.removed) : '';
      const came = c.added.length ? excerpt(c.added) : '';
      const el = h('button', { class: 'cmp-item' },
        h('span', { class: 'cmp-item-page' }, t('Page {page}', { page })),
        gone ? h('span', { class: 'cmp-del', dir: directionOf(gone) }, gone) : null,
        came ? h('span', { class: 'cmp-add', dir: directionOf(came) }, came) : null);
      el.addEventListener('click', () => go(i));
      items.push(el);
    });
    list.append(...items);
  }

  await new Promise<void>((resolve) => {
    const done = () => {
      document.removeEventListener('keydown', onKey, true);
      left.destroy();
      right.destroy();
      overlay.remove();
      resolve();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done();
      } else if (e.key === 'ArrowDown' || e.key === 'n') {
        e.preventDefault();
        go(current + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'p') {
        e.preventDefault();
        go(current - 1);
      }
    };
    document.addEventListener('keydown', onKey, true);
    close.addEventListener('click', done);
    prev.addEventListener('click', () => go(current - 1));
    next.addEventListener('click', () => go(current + 1));
  });
}
