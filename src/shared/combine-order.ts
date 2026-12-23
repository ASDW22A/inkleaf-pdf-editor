// SPDX-License-Identifier: GPL-3.0-or-later
// The list a combine is built from: which files, in what order, and what the
// merged file will be called.
//
// Pure, and free of the window, so the rules that decide the order can be
// tested on their own (tests/combine-order.mjs). The dialog in
// renderer/combine-order.ts only draws what this says, and the two flows that
// combine (the right-click verb and the app's own command) both go through it.

/** A name without its extension, whichever separator the path uses. */
function stemOf(file: string): string {
  const base = file.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? file;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export interface CombineItem {
  /** Where the file is, when it came from File Explorer or the picker. */
  path?: string;
  name: string;
  /** The file's bytes, when the flow handed them over rather than a path. */
  data?: Uint8Array;
  /** Its pages, once counted: a PDF's own, 1 for a picture, unknown for a document. */
  pages?: number;
  /** Set when the file cannot go into the result, and why. */
  problem?: string;
}

/**
 * Two rows are the same file when they are the same path. A file picked in the
 * app has no path until it is read, so there the name is all there is.
 */
export const itemKey = (item: CombineItem) => (item.path ? `p:${item.path.toLowerCase()}` : `n:${item.name.toLowerCase()}`);

/** Name order, numbers counted properly: page 2 before page 10. The order a list starts in. */
export function defaultOrder(items: CombineItem[]): CombineItem[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * Files added to the list go on the end, in name order among themselves: a list
 * someone has already arranged must not be reshuffled under them, and a file
 * that is already in it is not added twice.
 */
export function addFiles(list: CombineItem[], incoming: CombineItem[]): { list: CombineItem[]; added: number; already: string[] } {
  const have = new Set(list.map(itemKey));
  const already: string[] = [];
  const fresh: CombineItem[] = [];
  for (const item of defaultOrder(incoming)) {
    const key = itemKey(item);
    if (have.has(key)) {
      already.push(item.name);
      continue;
    }
    have.add(key);
    fresh.push(item);
  }
  return { list: [...list, ...fresh], added: fresh.length, already };
}

export function removeAt(list: CombineItem[], index: number): CombineItem[] {
  return list.filter((_, i) => i !== index);
}

/** Moves one row to another place, keeping every other row's order. */
export function move(list: CombineItem[], from: number, to: number): CombineItem[] {
  if (from === to || from < 0 || from >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item);
  return next;
}

export const moveUp = (list: CombineItem[], index: number) => move(list, index, index - 1);
export const moveDown = (list: CombineItem[], index: number) => move(list, index, index + 1);

/**
 * The page each row starts on, once the ones before it are in: null where a
 * count is not known yet. This is what makes the order mean something on the
 * page rather than only in the list.
 */
export function pageStarts(list: CombineItem[]): (number | null)[] {
  const starts: (number | null)[] = [];
  let page = 1;
  let known = true;
  for (const item of list) {
    starts.push(known ? page : null);
    if (item.pages === undefined || item.problem) known = false;
    else page += item.pages;
  }
  return starts;
}

/** What the list comes to: pages counted so far, how many are still being counted, and how many will be skipped. */
export function totals(list: CombineItem[]): { pages: number; unknown: number; skipped: number } {
  let pages = 0;
  let unknown = 0;
  let skipped = 0;
  for (const item of list) {
    if (item.problem) skipped++;
    else if (item.pages === undefined) unknown++;
    else pages += item.pages;
  }
  return { pages, unknown, skipped };
}

/**
 * What the Save dialog starts with: the first row's name and how many others
 * are in it, so two different combinations in one folder never want the same
 * name. Null when there is nothing to name.
 */
export function combineName(list: CombineItem[]): string {
  const usable = list.filter((item) => !item.problem);
  if (!usable.length) return 'Combined.pdf';
  const others = usable.length - 1;
  return others > 0 ? `${stemOf(usable[0].name)}+${others}.pdf` : `${stemOf(usable[0].name)}.pdf`;
}
