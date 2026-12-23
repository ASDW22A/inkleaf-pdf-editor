// SPDX-License-Identifier: GPL-3.0-or-later
// Moving pages, and swapping two of them: the two arrange commands that only
// change the order of the pages.
//
// Both were gaps in the ribbon. The engine already knew how to move pages
// (EditorDoc.movePages), so what was missing was a way to say where the pages
// go, and a way to say which two pages trade places. Each window says what it
// did when it closes, so the change is never silent.

// The three page windows Foxit keeps in Organize, which used to be gaps in the
// ribbon: Rearrange (drag the pages into the order you want), Replace (swap one
// page for a page out of another file) and Interleaving (weave two documents
// into one, a page from each).
//
// Each window is a dialog over the document that changes nothing until its own
// button is pressed, and what it then does is one undo step, the same as every
// other page edit. A window whose choice cannot apply yet says why in its own
// line and keeps its button greyed out, instead of pressing it and nothing
// happening: the page numbers are greyed out until a file is chosen, and the
// file button is the only live thing until then.

import { isRtl, t } from '../shared/i18n';
import { h, icon, modal, toast } from './ui';
import type { ModalHandle } from './ui';
import { AnnotationMode, pageViewport } from './pdf';
import { coverFillFrom, drawAnnots } from './render';
import type { Transform } from './render';
import { withUnlocked } from './page-tools';
import type { EditorDoc } from './document';
import type { ToolHost } from './tools';
import { pageRange } from './page-range';

/** Where the pages go: before or after a page, or at either end of the document. */
type Where = 'start' | 'end' | 'before' | 'after';

/** A list of the document's page numbers, 1 to the last, with one chosen. */
function pageNumbers(label: string, value: number, total: number, cls: string): HTMLSelectElement {
  const select = h('select', { class: `field-input ${cls}`, 'aria-label': label }) as HTMLSelectElement;
  for (let n = 1; n <= total; n++) select.append(new Option(String(n), String(n)));
  select.value = String(Math.min(Math.max(1, value), total));
  return select;
}

function row(label: string, ...controls: (HTMLElement | null)[]): HTMLElement {
  return h('label', { class: 'print-row' },
    h('span', { class: 'print-row-label' }, label),
    h('span', { class: 'print-row-controls' }, ...controls));
}

/**
 * Moves the pages chosen to where the window says. The pages keep their own
 * order among themselves, and every other page stays where it is.
 */
export async function movePagesDialog(doc: EditorDoc, host: ToolHost, selectedIds: string[] = []): Promise<void> {
  const total = doc.pages.length;
  if (total < 2) return;
  const here = host.currentPageId() ?? doc.pages[0].id;
  const current = doc.pageIndex(here);
  const selected = selectedIds.map((id) => doc.pageIndex(id)).filter((index) => index >= 0);
  const chosen: number[] = [];
  const range = pageRange({
    pageCount: total,
    current: current >= 0 ? current : null,
    selected,
    value: { mode: selected.length ? 'selected' : 'current' },
    legend: t('Pages'),
    onChange: (value) => {
      chosen.length = 0;
      chosen.push(...value.pages);
    },
  });
  chosen.push(...range.value().pages);

  const whereSelect = h('select', { class: 'field-input arrange-where', 'aria-label': t('Move to') },
    new Option(t('The end'), 'end'),
    new Option(t('The beginning'), 'start'),
    new Option(t('Before page'), 'before'),
    new Option(t('After page'), 'after')) as HTMLSelectElement;
  // read at use time: the select is the only thing that changes it
  const where = (): Where => whereSelect.value as Where;
  // the page the pages go before or after; the last chosen page is the one a
  // person is most likely thinking of
  const neighbour = pageNumbers(t('Page number'), (chosen.length ? chosen[chosen.length - 1] : current) + 1, total, 'arrange-page');
  const neighbourRow = row(t('Page number'), neighbour);
  const sync = () => {
    const w = where();
    neighbourRow.hidden = !(w === 'before' || w === 'after');
  };
  whereSelect.addEventListener('change', sync);
  sync();

  const body = h('div', { class: 'arrange-body' }, range.el, row(t('Move to'), whereSelect), neighbourRow);
  const answer = await modal({
    title: t('Move pages'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Move'), value: 'go', primary: true },
    ],
    dismissValue: 'cancel',
    validate: (value) => value !== 'go' || chosen.length > 0,
  });
  if (answer !== 'go' || !chosen.length) return;

  const at = Number(neighbour.value) - 1;
  const w = where();
  const to = w === 'start' ? 0 : w === 'end' ? total : w === 'before' ? at : at + 1;
  const ids = chosen.map((index) => doc.pages[index]?.id).filter((id): id is string => !!id);
  const before = doc.pages.map((p) => p.id).join();
  doc.movePages(ids, to);
  if (doc.pages.map((p) => p.id).join() === before) {
    toast(t('Those pages are already there.'));
    return;
  }
  toast(t('{count, plural, one {Moved # page.} other {Moved # pages.}}', { count: ids.length }));
}

/**
 * Puts two pages in each other's places. With exactly two pages picked in the
 * document, the window asks nothing: it swaps them, which is what pressing
 * Swap after picking two pages means.
 */
export async function swapPagesDialog(doc: EditorDoc, host: ToolHost, selectedIds: string[] = []): Promise<void> {
  const total = doc.pages.length;
  if (total < 2) return;
  const here = doc.pageIndex(host.currentPageId() ?? doc.pages[0].id);
  const selected = selectedIds.map((id) => doc.pageIndex(id)).filter((index) => index >= 0);

  if (selected.length === 2) {
    const [first, second] = selected.map((index) => doc.pages[index].id);
    doc.swapPages(first, second);
    toast(t('Swapped pages {first} and {second}.', { first: selected[0] + 1, second: selected[1] + 1 }));
    return;
  }

  const one = pageNumbers(t('First page'), (selected[0] ?? (here >= 0 ? here : 0)) + 1, total, 'arrange-first');
  const two = pageNumbers(t('Second page'), (selected[1] ?? (here + 1 < total ? here + 1 : here - 1)) + 1, total, 'arrange-second');
  const body = h('div', { class: 'arrange-body' },
    h('p', { class: 'field-hint' }, t('Pick two different pages to swap.')),
    row(t('First page'), one),
    row(t('Second page'), two));
  const answer = await modal({
    title: t('Swap pages'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Swap'), value: 'go', primary: true },
    ],
    dismissValue: 'cancel',
    validate: (value) => value !== 'go' || one.value !== two.value,
  });
  if (answer !== 'go' || one.value === two.value) return;
  const first = doc.pages[Number(one.value) - 1]?.id;
  const second = doc.pages[Number(two.value) - 1]?.id;
  if (!first || !second) return;
  doc.swapPages(first, second);
  toast(t('Swapped pages {first} and {second}.', { first: Number(one.value), second: Number(two.value) }));
}

/** How wide a page in the Rearrange grid is drawn, in CSS pixels. */
const TILE_WIDTH = 118;

/**
 * Puts the pages in a new order. The grid is the document's pages as pictures,
 * numbered by the place each one is in: drag a page over another to move it
 * there, or pick one with Tab and use the arrow keys. Nothing is applied until
 * Rearrange is pressed, and then it is one undo step.
 */
export async function rearrangePagesDialog(doc: EditorDoc): Promise<void> {
  const total = doc.pages.length;
  if (total < 2) {
    toast(t('This document has one page, so there is nothing to rearrange.'), 'info');
    return;
  }
  const grid = h('div', { class: 'arrange-grid', role: 'list', 'aria-label': t('The pages, in the order they will be in') });
  const said = h('p', { class: 'arrange-said', role: 'status', 'aria-live': 'polite' });
  const tiles = new Map<string, HTMLElement>();
  const labels = new Map<string, HTMLElement>();
  let dragging = '';

  const paint = async (id: string, canvas: HTMLCanvasElement) => {
    const ref = doc.page(id);
    if (!ref) return;
    try {
      // the page as it is on screen, moved pictures and all (projections.ts)
      const pdf = doc.projectionFor(ref.src) ?? doc.sources.get(ref.src)!.pdf;
      const page = await pdf.getPage(ref.index + 1);
      const rotation = doc.displayRotation(ref);
      const { width } = doc.displaySize(ref);
      const ratio = window.devicePixelRatio || 1;
      const viewport = pageViewport(page, (TILE_WIDTH / width) * ratio, rotation, ref.crop);
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport, annotationMode: AnnotationMode.ENABLE } as unknown as Parameters<typeof page.render>[0]).promise;
      // the marks made in this app are not the page's own drawing, so they go on after it
      drawAnnots(ctx, viewport.transform as Transform, [...doc.annots(id)], doc.images, {
        coverFill: coverFillFrom(canvas, viewport.transform as Transform),
      });
    } catch (err) {
      console.warn('rearrange tile failed', err);
    }
  };

  /** Renumbers the grid and says, per tile, which place it is in. */
  const renumber = () => {
    [...grid.children].forEach((el, i) => {
      const tile = el as HTMLElement;
      const label = labels.get(tile.dataset.pageId!);
      if (label) label.textContent = String(i + 1);
      tile.setAttribute('aria-label', t('Place {place} of {total}', { place: i + 1, total }));
    });
  };

  const say = (id: string) => {
    const place = [...grid.children].findIndex((el) => (el as HTMLElement).dataset.pageId === id);
    said.textContent = t('That page is now in place {place} of {total}.', { place: place + 1, total });
  };

  /** Moves a page `by` places (negative is earlier), keeping the focus on it. */
  const move = (id: string, by: number) => {
    const tile = tiles.get(id);
    if (!tile) return;
    const from = [...grid.children].indexOf(tile);
    const to = Math.min(Math.max(from + by, 0), grid.children.length - 1);
    if (to === from) return;
    const at = grid.children[to];
    // in a right-to-left grid the next tile is to the left, so "after" is the other side
    grid.insertBefore(tile, by > 0 ? at.nextSibling : at);
    renumber();
    tile.focus();
    say(id);
  };

  const makeTile = (id: string): HTMLElement => {
    const canvas = h('canvas', { class: 'arrange-page' });
    const label = h('span', { class: 'arrange-number' });
    const tile = h('div', { class: 'arrange-tile', 'data-page-id': id, tabindex: '0', role: 'listitem' },
      h('div', { class: 'arrange-frame' }, canvas), label);
    labels.set(id, label);
    void paint(id, canvas);
    // the drag is the pointer's, not the browser's own drag-and-drop: it keeps
    // the page under the finger and it is the same code in every window
    tile.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = id;
      tile.classList.add('dragging');
      tile.setPointerCapture(e.pointerId);
    });
    tile.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const under = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('.arrange-tile');
      if (!under || under === tile) return;
      const box = under.getBoundingClientRect();
      const middle = box.left + box.width / 2;
      // the side of the tile the pointer is on, in the direction the grid reads
      const after = isRtl() ? e.clientX < middle : e.clientX > middle;
      grid.insertBefore(tile, after ? under.nextSibling : under);
      renumber();
    });
    const release = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = '';
      tile.classList.remove('dragging');
      if (tile.hasPointerCapture(e.pointerId)) tile.releasePointerCapture(e.pointerId);
      say(id);
    };
    tile.addEventListener('pointerup', release);
    tile.addEventListener('pointercancel', release);
    tile.addEventListener('keydown', (e) => {
      const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      const on = e.key === 'ArrowRight' || e.key === 'ArrowDown';
      if (back || on) {
        e.preventDefault();
        // a grid that reads right to left goes the other way round
        const forward = on === !isRtl();
        move(id, forward ? 1 : -1);
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const place = e.key === 'Home' ? 0 : grid.children.length - 1;
        move(id, place - [...grid.children].indexOf(tile));
      }
    });
    return tile;
  };

  for (const page of doc.pages) {
    const tile = makeTile(page.id);
    tiles.set(page.id, tile);
    grid.append(tile);
  }
  renumber();

  const answer = await modal({
    title: t('Rearrange pages'),
    body: h('div', { class: 'arrange-body' },
      h('p', { class: 'field-hint' }, t('Drag a page to where you want it, or pick one with Tab and move it with the arrow keys. Nothing changes until you press Rearrange.')),
      grid,
      said),
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Rearrange'), value: 'go', primary: true },
    ],
    size: 'lg',
    dismissValue: 'cancel',
    remember: 'rearrange-pages',
  });
  if (answer !== 'go') return;
  const order = [...grid.children].map((el) => (el as HTMLElement).dataset.pageId!);
  if (doc.reorderPages(order)) toast(t('The pages are in their new order. Press Ctrl+Z to undo.'), 'success');
}

/** A PDF picked in one of these windows, read once so the window knows its pages. */
interface PickedSource {
  id: string;
  name: string;
  pages: number;
}

/**
 * Reads a picked PDF into the document as a source, so its pages can be taken.
 * A file that needs a password is asked for it here, once, through the same
 * unlock every other insert uses.
 */
async function readPicked(doc: EditorDoc, file: { name: string; data: Uint8Array }): Promise<PickedSource | null> {
  const source = await withUnlocked(file.data, file.name, (bytes) => doc.addSource(bytes, file.name));
  return source ? { id: source.id, name: file.name, pages: source.pages.length } : null;
}

/**
 * Takes a PDF dropped onto one of these windows, through the same path its own
 * button takes one from the picker: a drop is not a second way to bring a file
 * in that behaves differently from the first.
 */
function acceptDrops(zone: HTMLElement, take: (file: File) => void) {
  // a drop that lands here is this window's: it must not also reach the page
  // behind it, where the same file would be inserted as pages
  zone.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    zone.classList.add('dropping');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dropping'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    zone.classList.remove('dropping');
    const file = [...(e.dataTransfer?.files ?? [])][0];
    if (file) take(file);
  });
}

/** A dropped file as bytes, in the shape the picker hands files over. */
async function droppedFile(file: File): Promise<{ name: string; data: Uint8Array }> {
  return { name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
}

/**
 * Replaces one page with a page out of another file. The page keeps its place
 * and its id, so links and bookmarks that point at it still do; the marks that
 * were on it belong to the page that is replaced, so they go with it, and the
 * window says so before anything is pressed.
 */
export async function replacePageDialog(doc: EditorDoc, selectedIds: string[] = []): Promise<boolean> {
  const total = doc.pages.length;
  if (!total) return false;
  const chosenIndex = selectedIds.length ? doc.pageIndex(selectedIds[0]) : 0;
  const picked: { file: PickedSource | null } = { file: null };
  let handle: ModalHandle | null = null;

  const pageField = h('input', {
    class: 'field-input', type: 'number', min: '1', max: String(total),
    value: String((chosenIndex >= 0 ? chosenIndex : 0) + 1),
  }) as HTMLInputElement;
  const nameField = h('span', { class: 'file-name' }, t('No file chosen'));
  const choose = h('button', { class: 'file-choose', type: 'button' }, icon('folder-open'), h('span', {}, t('Choose a PDF…')));
  // greyed out with a reason until there is a file whose pages can be numbered
  const fromField = h('input', { class: 'field-input', type: 'number', min: '1', value: '1', disabled: true }) as HTMLInputElement;
  const hint = h('p', { class: 'field-hint' }, t('Choose the PDF to take the page from, or drop it on this window.'));
  const error = h('p', { class: 'field-error' });

  const usePdf = async (file: { name: string; data: Uint8Array }) => {
    const source = await readPicked(doc, file);
    if (!source) return;
    if (picked.file) doc.dropSource(picked.file.id);
    picked.file = source;
    nameField.textContent = file.name;
    fromField.disabled = false;
    fromField.max = String(source.pages);
    fromField.value = '1';
    hint.textContent = t('That file has {count, plural, one {# page} other {# pages}}. The page keeps its place here; the marks on the page it replaces go with it.', { count: source.pages });
    error.textContent = '';
    handle?.setDisabled('go', false);
  };

  choose.addEventListener('click', async () => {
    const [file] = await window.inkleaf.pickPdfs(t('Choose the PDF to take the page from'));
    if (file) await usePdf(file);
  });

  const body = h('div', { class: 'form-stack' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Page to replace')), pageField),
    h('div', { class: 'field' },
      h('span', { class: 'field-label' }, t('Replace it with')),
      h('div', { class: 'file-pick' }, choose, nameField)),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Page in that file')), fromField),
    hint,
    error);
  acceptDrops(body, (file) => {
    if (!/\.pdf$/i.test(file.name)) {
      error.textContent = t('Only a PDF can be taken as a page.');
      return;
    }
    void droppedFile(file).then(usePdf);
  });

  const answer = await modal({
    title: t('Replace a page'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Replace'), value: 'go', primary: true, disabled: true },
    ],
    dismissValue: 'cancel',
    onOpen: (_close, api) => { handle = api; },
    validate: () => {
      const at = Number(pageField.value);
      const from = Number(fromField.value);
      if (!Number.isInteger(at) || at < 1 || at > total) {
        error.textContent = t('{count, plural, one {This document has # page.} other {This document has # pages.}}', { count: total });
        return false;
      }
      if (!picked.file) {
        error.textContent = t('Choose the PDF to take the page from.');
        return false;
      }
      if (!Number.isInteger(from) || from < 1 || from > picked.file.pages) {
        error.textContent = t('That file has {count, plural, one {# page.} other {# pages.}}', { count: picked.file.pages });
        return false;
      }
      return true;
    },
  });
  if (answer !== 'go' || !picked.file) {
    if (picked.file) doc.dropSource(picked.file.id);
    return false;
  }
  const at = Number(pageField.value) - 1;
  const from = Number(fromField.value) - 1;
  const page = doc.pages[at];
  const source = picked.file;
  if (!page) return false;
  // the comments the file has on the page that comes in come along as notes
  const notes = await doc.notesIn(source.id);
  const done = doc.replacePage(page.id, source.id, from, notes.get(from));
  if (done) toast(t('Replaced page {page} with page {from} of “{name}”.', { page: at + 1, from: from + 1, name: source.name }), 'success');
  return done;
}

/**
 * Interleaves another file's pages among this document's: this page, that
 * page, this page, that page, which is what a form printed on two sides or a
 * scan split in two needs. Whichever document runs out first, the rest of the
 * longer one follows in its own order.
 */
export async function interleaveDialog(doc: EditorDoc): Promise<boolean> {
  const mine = doc.pages.length;
  if (!mine) return false;
  const picked: { file: PickedSource | null } = { file: null };
  let handle: ModalHandle | null = null;
  let otherFirst = false;

  const nameField = h('span', { class: 'file-name' }, t('No file chosen'));
  const choose = h('button', { class: 'file-choose', type: 'button' }, icon('folder-open'), h('span', {}, t('Choose a PDF…')));
  const hint = h('p', { class: 'field-hint' }, t('Choose the second PDF to weave into this one, or drop it on this window.'));
  const error = h('p', { class: 'field-error' });

  const order = (value: 'this' | 'other', label: string) => {
    const input = h('input', { type: 'radio', name: 'interleave-order', value }) as HTMLInputElement;
    input.checked = value === 'this';
    input.addEventListener('change', () => { if (input.checked) otherFirst = value === 'other'; });
    return h('label', { class: 'radio-row' }, input, h('span', {}, label));
  };

  const usePdf = async (file: { name: string; data: Uint8Array }) => {
    const source = await readPicked(doc, file);
    if (!source) return;
    if (picked.file) doc.dropSource(picked.file.id);
    picked.file = source;
    nameField.textContent = file.name;
    hint.textContent = t('{mine} pages here and {theirs} there make {total} pages. Extra pages of the longer document come after the last pair.', {
      mine, theirs: source.pages, total: mine + source.pages,
    });
    error.textContent = '';
    handle?.setDisabled('go', false);
  };

  choose.addEventListener('click', async () => {
    const [file] = await window.inkleaf.pickPdfs(t('Choose the second PDF to weave into this one'));
    if (file) await usePdf(file);
  });

  const body = h('div', { class: 'form-stack' },
    h('div', { class: 'field' },
      h('span', { class: 'field-label' }, t('Second document')),
      h('div', { class: 'file-pick' }, choose, nameField)),
    h('div', { class: 'field' },
      h('span', { class: 'field-label' }, t('Which document goes first')),
      h('div', { class: 'radio-col' },
        order('this', t('This document’s pages first')),
        order('other', t('The other document’s pages first')))),
    hint,
    error);
  acceptDrops(body, (file) => {
    if (!/\.pdf$/i.test(file.name)) {
      error.textContent = t('Only a PDF can be taken as pages.');
      return;
    }
    void droppedFile(file).then(usePdf);
  });

  const answer = await modal({
    title: t('Interleave two documents'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Interleave'), value: 'go', primary: true, disabled: true },
    ],
    dismissValue: 'cancel',
    onOpen: (_close, api) => { handle = api; },
    validate: () => {
      if (!picked.file) {
        error.textContent = t('Choose the second PDF to weave into this one.');
        return false;
      }
      return true;
    },
  });
  if (answer !== 'go' || !picked.file) {
    if (picked.file) doc.dropSource(picked.file.id);
    return false;
  }
  const source = picked.file;
  const notes = await doc.notesIn(source.id);
  const created = doc.interleavePages(source.id, source.pages, otherFirst, notes);
  toast(t('Interleaved {count, plural, one {# page} other {# pages}} from “{name}”. Press Ctrl+Z to undo.', { count: created.length, name: source.name }), 'success');
  return created.length > 0;
}
