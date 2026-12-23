// SPDX-License-Identifier: GPL-3.0-or-later
// The list a combine is built from, on screen: the files in the order they will
// be merged, with add, remove and reorder.
//
// The rules (what the order starts as, where each row starts in the merged file,
// what the file is called) are in shared/combine-order.ts. This file only draws
// them and asks for what it needs.

import { t } from '../shared/i18n';
import {
  addFiles, combineName, defaultOrder, move, pageStarts, removeAt, totals, type CombineItem,
} from '../shared/combine-order';
import { h, icon, modal, toast } from './ui';

const PICTURES = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);

const extOf = (name: string) => {
  const base = name.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
};

/** The folder a file is in, for telling two files with one name apart. */
function folderOf(file: string): string {
  const cut = Math.max(file.lastIndexOf('\\'), file.lastIndexOf('/'));
  return cut > 0 ? file.slice(0, cut) : '';
}

/** Its bytes, whether they came with the file or have to be read from disk. */
async function bytesOf(item: CombineItem): Promise<Uint8Array | null> {
  if (item.data) return item.data;
  if (!item.path) return null;
  try {
    const res = await fetch(`app://inkleaf/@open?path=${encodeURIComponent(item.path)}`);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * How many pages the row will add: a picture is one, a PDF is counted, and a
 * Word file or a spreadsheet is left unknown rather than converted just to be
 * counted.
 */
async function countPages(item: CombineItem): Promise<number | undefined> {
  const ext = extOf(item.name);
  if (PICTURES.has(ext)) return 1;
  if (ext !== 'pdf') return undefined;
  try {
    const bytes = await bytesOf(item);
    if (!bytes) return undefined;
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    return doc.getPageCount();
  } catch {
    return undefined;
  }
}

export interface CombineListOptions {
  files: CombineItem[];
  /** Files that were left out before the list opened, named so they are not a surprise. */
  leftOut?: string[];
  /** Opens the picker for "Add files"; what kinds it accepts is the flow's business. */
  pick: () => Promise<CombineItem[]>;
}

export interface CombineListResult {
  files: CombineItem[];
  /** What the Save dialog starts with, from the first row. */
  name: string;
}

/**
 * The list, and the answer: the files in the order the person left them, or
 * null when they closed it. Nothing is remembered between combines.
 */
export async function combineListDialog(options: CombineListOptions): Promise<CombineListResult | null> {
  let list = defaultOrder(options.files);
  let note = '';
  let dragging: number | null = null;

  const rows = h('div', { class: 'combine-rows', role: 'list' });
  const total = h('p', { class: 'field-hint combine-total' });
  const noteLine = h('p', { class: 'field-hint combine-note' });
  const live = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  let handle: { setDisabled: (value: string, disabled: boolean) => void } | null = null;

  const describe = (item: CombineItem, starts: (number | null)[]): string => {
    if (item.problem) return item.problem;
    if (item.pages === undefined) {
      const ext = extOf(item.name);
      if (ext === 'pdf') return t('Counting…');
      return t('{kind}, converted when you combine', { kind: ext ? ext.toUpperCase() : t('file') });
    }
    const pages = t('{count, plural, one {# page} other {# pages}}', { count: item.pages });
    const start = starts[list.indexOf(item)];
    return start === null || start === undefined
      ? pages
      : t('{pages}, starting on page {page}', { pages, page: start });
  };

  const render = () => {
    const starts = pageStarts(list);
    rows.replaceChildren(...list.map((item, index) => {
      const where = item.path ? folderOf(item.path) : '';
      const up = h('button', {
        type: 'button', class: 'btn small combine-up', title: t('Move up'), 'aria-label': t('Move “{name}” up', { name: item.name }),
        disabled: index === 0,
      }, icon('arrow-up'));
      const down = h('button', {
        type: 'button', class: 'btn small combine-down', title: t('Move down'), 'aria-label': t('Move “{name}” down', { name: item.name }),
        disabled: index === list.length - 1,
      }, icon('arrow-down'));
      const remove = h('button', {
        type: 'button', class: 'btn small combine-remove', title: t('Remove'), 'aria-label': t('Remove “{name}”', { name: item.name }),
      }, icon('x'));
      up.addEventListener('click', () => { list = move(list, index, index - 1); render(); });
      down.addEventListener('click', () => { list = move(list, index, index + 1); render(); });
      remove.addEventListener('click', () => { list = removeAt(list, index); render(); });

      const row = h('div', {
        class: `combine-row${item.problem ? ' combine-row-bad' : ''}`,
        role: 'listitem',
        draggable: 'true',
      },
      h('span', { class: 'combine-grip', 'aria-hidden': 'true', title: t('Drag to reorder') }),
      h('span', { class: 'combine-what' },
        h('strong', { class: 'combine-name' }, item.name),
        where ? h('span', { class: 'combine-where' }, where) : null),
      h('span', { class: 'combine-pages' }, describe(item, starts)),
      h('span', { class: 'combine-buttons' }, up, down, remove));

      row.addEventListener('dragstart', (e) => {
        dragging = index;
        e.dataTransfer?.setData('text/plain', String(index));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => {
        dragging = null;
        rows.querySelectorAll('.combine-row').forEach((r) => r.classList.remove('dragging', 'drop-before', 'drop-after'));
      });
      row.addEventListener('dragover', (e) => {
        if (dragging === null || dragging === index) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const box = row.getBoundingClientRect();
        const after = e.clientY > box.top + box.height / 2;
        row.classList.toggle('drop-before', !after);
        row.classList.toggle('drop-after', after);
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        if (dragging === null) return;
        const box = row.getBoundingClientRect();
        const after = e.clientY > box.top + box.height / 2;
        // taking the row out first shifts everything below it up by one
        const target = index + (after ? 1 : 0);
        list = move(list, dragging, dragging < target ? target - 1 : target);
        dragging = null;
        render();
      });
      return row;
    }));

    const counted = totals(list);
    const parts = [
      t('{count, plural, one {# file} other {# files}}', { count: list.length }),
      counted.pages ? t('{count, plural, one {# page} other {# pages}}', { count: counted.pages }) : '',
      counted.unknown ? t('{count, plural, one {# still counting} other {# still counting}}', { count: counted.unknown }) : '',
      counted.skipped ? t('{count, plural, one {# will be skipped} other {# will be skipped}}', { count: counted.skipped }) : '',
    ].filter(Boolean);
    total.textContent = parts.join(' · ');
    noteLine.textContent = note;
    // nothing usable left: the button that would make an empty PDF goes quiet
    handle?.setDisabled('ok', counted.pages === 0 && counted.unknown === 0);
    live.textContent = '';
  };

  const addButton = h('button', { type: 'button', class: 'btn small combine-add' }, icon('plus'), t('Add files…'));
  addButton.addEventListener('click', async () => {
    addButton.disabled = true;
    try {
      const picked = await options.pick();
      const result = addFiles(list, picked);
      list = result.list;
      note = result.already.length
        ? t('Already in the list: {names}', { names: result.already.join(', ') })
        : '';
      render();
      void countAll();
    } catch {
      toast(t('Couldn’t add those files.'), 'error');
    } finally {
      addButton.disabled = false;
    }
  });
  const sortButton = h('button', { type: 'button', class: 'btn small combine-sort' }, t('Sort by name'));
  sortButton.addEventListener('click', () => { list = defaultOrder(list); render(); });

  const body = h('div', { class: 'combine' },
    h('p', { class: 'modal-text' }, t('The pages follow this order, top to bottom. Drag a file, or use its arrows, to move it.')),
    rows,
    h('div', { class: 'combine-tools' }, addButton, sortButton),
    total,
    noteLine,
    options.leftOut?.length
      ? h('p', { class: 'field-hint warn' }, t('Left out, and why: {names}', { names: options.leftOut.join(', ') }))
      : null,
    live);

  /** Counts the pages in the background, one file at a time, so the list is up at once. */
  let counting = false;
  const countAll = async () => {
    if (counting) return;
    counting = true;
    try {
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (item.pages !== undefined || item.problem) continue;
        const pages = await countPages(item);
        if (pages !== undefined) {
          item.pages = pages;
          render();
        }
      }
    } finally {
      counting = false;
    }
  };

  const answer = await modal({
    title: t('Combine into one PDF'),
    size: 'md',
    body,
    dismissValue: 'cancel',
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Combine'), value: 'ok', primary: true },
    ],
    validate: (value) => {
      if (value !== 'ok') return true;
      const counted = totals(list);
      if (counted.pages === 0 && counted.unknown === 0) {
        toast(t('There is nothing to combine: add a file first.'), 'error');
        return false;
      }
      return true;
    },
    onOpen: (_close, dialogHandle) => {
      handle = dialogHandle;
      render();
      void countAll();
    },
  });
  if (answer !== 'ok') return null;
  return { files: list.filter((item) => !item.problem), name: combineName(list) };
}
