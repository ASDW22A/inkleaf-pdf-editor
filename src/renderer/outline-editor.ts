// SPDX-License-Identifier: GPL-3.0-or-later
// Outline and bookmark editor: the document's outline as a tree, with add,
// rename, delete and reorder, written back into the saved file. It does not
// wire itself into the ribbon or menus, and it does not preserve outline
// actions (a bookmark that opens a web page), colours or bold/italic flags:
// saving rewrites the outline as page destinations, the way the exporter
// already does for edited bookmarks. The caller hands it the document's
// bytes and the current page, and receives the saved bytes back.

import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef,
  PDFString, type PDFObject,
} from 'pdf-lib';
import { pageNum, t } from '../shared/i18n';

/** One bookmark. Pages count from 0; null where the bookmark names no page in this document. */
export interface OutlineNode {
  id: string;
  title: string;
  pageIndex: number | null;
  children: OutlineNode[];
}

export interface OutlineEditorOptions {
  /** The open document's bytes, as last saved or serialised by the caller. */
  bytes: Uint8Array;
  /** Where to draw the panel. Without one the tree is still read and returned. */
  container?: HTMLElement;
  /** The page a new bookmark points at, counting from 0. */
  currentPageIndex?: number;
  /** Called with the saved bytes when Save is pressed. */
  onSave?: (bytes: Uint8Array) => void;
}

export interface OutlineEditor {
  element: HTMLElement | null;
  /** A copy of the tree as it stands, edits included. */
  tree(): OutlineNode[];
  select(id: string): void;
  /** Adds a bookmark at the current page, at the top level. Returns its id. */
  add(title: string): string;
  rename(id: string, title: string): void;
  remove(id: string): void;
  /** Moves a bookmark among its siblings; -1 is up, 1 is down. */
  move(id: string, step: -1 | 1): void;
  /** Writes the outline into the document and returns the saved bytes. */
  save(): Promise<Uint8Array>;
  close(): void;
}

interface Node extends OutlineNode {
  children: Node[];
  /** The destination after the page ([XYZ left top zoom] and friends), kept as read. */
  destTail: PDFObject[];
}

const MAX_DEPTH = 100;

function titleOf(dict: PDFDict): string {
  const title = dict.lookup(PDFName.of('Title'));
  return title instanceof PDFString || title instanceof PDFHexString ? title.decodeText() : '';
}

/** A named destination's array, from /Dests or the /Names name tree. */
function namedDest(doc: PDFDocument, name: string): PDFArray | undefined {
  const catalog = doc.catalog;
  const dests = catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
  const direct = dests?.lookupMaybe(PDFName.of(name), PDFArray)
    ?? dests?.lookupMaybe(PDFName.of(name), PDFDict)?.lookupMaybe(PDFName.of('D'), PDFArray);
  if (direct) return direct;
  const names = catalog.lookupMaybe(PDFName.of('Names'), PDFDict)
    ?.lookupMaybe(PDFName.of('Dests'), PDFDict)
    ?.lookupMaybe(PDFName.of('Names'), PDFArray);
  if (!names) return undefined;
  for (let i = 0; i + 1 < names.size(); i += 2) {
    const key = names.lookup(i);
    if ((key instanceof PDFString || key instanceof PDFHexString) && key.decodeText() === name) {
      return names.lookupMaybe(i + 1, PDFArray)
        ?? names.lookupMaybe(i + 1, PDFDict)?.lookupMaybe(PDFName.of('D'), PDFArray);
    }
  }
  return undefined;
}

function readTree(doc: PDFDocument): Node[] {
  const pageIndexByRef = new Map(doc.getPages().map((page, i) => [page.ref.toString(), i]));
  let counter = 0;
  const seen = new Set<string>();

  const destination = (dict: PDFDict): { pageIndex: number | null; destTail: PDFObject[] } => {
    let dest = dict.lookup(PDFName.of('Dest'));
    if (!dest) {
      const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
      if (action?.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText() === 'GoTo') {
        dest = action.lookup(PDFName.of('D'));
      }
    }
    if (dest instanceof PDFString || dest instanceof PDFHexString) dest = namedDest(doc, dest.decodeText());
    else if (dest instanceof PDFName) dest = namedDest(doc, dest.decodeText());
    if (!(dest instanceof PDFArray) || !dest.size()) return { pageIndex: null, destTail: [] };
    const target = dest.get(0);
    const pageIndex = target instanceof PDFRef
      ? pageIndexByRef.get(target.toString()) ?? null
      : target instanceof PDFNumber ? target.asNumber() : null;
    const tail: PDFObject[] = [];
    for (let i = 1; i < dest.size(); i++) tail.push(dest.get(i));
    return { pageIndex, destTail: tail };
  };

  const level = (first: PDFObject | undefined, depth: number): Node[] => {
    const nodes: Node[] = [];
    let ref = first;
    while (ref instanceof PDFRef && depth <= MAX_DEPTH && !seen.has(ref.toString())) {
      seen.add(ref.toString());
      const dict = doc.context.lookupMaybe(ref, PDFDict);
      if (!dict) break;
      nodes.push({
        id: `bm-${++counter}`,
        title: titleOf(dict),
        ...destination(dict),
        children: level(dict.get(PDFName.of('First')), depth + 1),
      });
      ref = dict.get(PDFName.of('Next'));
    }
    return nodes;
  };

  const outlines = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  return outlines ? level(outlines.get(PDFName.of('First')), 0) : [];
}

function writeTree(doc: PDFDocument, nodes: Node[]): void {
  const ctx = doc.context;
  if (!nodes.length) {
    doc.catalog.delete(PDFName.of('Outlines'));
    return;
  }
  const pageRefs = doc.getPages().map((page) => page.ref);
  const rootRef = ctx.nextRef();
  const level = (list: Node[], parent: PDFRef): { first: PDFRef; last: PDFRef; count: number } => {
    const refs = list.map(() => ctx.nextRef());
    let count = list.length;
    list.forEach((node, i) => {
      const dict = ctx.obj({ Title: PDFHexString.fromText(node.title), Parent: parent });
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < list.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
      if (node.pageIndex !== null && pageRefs[node.pageIndex]) {
        const tail = node.destTail.length ? node.destTail : [PDFName.of('Fit')];
        dict.set(PDFName.of('Dest'), ctx.obj([pageRefs[node.pageIndex], ...tail]));
      }
      if (node.children.length) {
        const kids = level(node.children, refs[i]);
        dict.set(PDFName.of('First'), kids.first);
        dict.set(PDFName.of('Last'), kids.last);
        dict.set(PDFName.of('Count'), ctx.obj(kids.count));
        count += kids.count;
      }
      ctx.assign(refs[i], dict);
    });
    return { first: refs[0], last: refs[refs.length - 1], count };
  };
  const { first, last, count } = level(nodes, rootRef);
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: first, Last: last, Count: count }));
  doc.catalog.set(PDFName.of('Outlines'), rootRef);
}

/** Opens the outline editor. The one entry point; nothing else here is wired up. */
export async function openOutlineEditor(options: OutlineEditorOptions): Promise<OutlineEditor> {
  const doc = await PDFDocument.load(options.bytes, { ignoreEncryption: true, updateMetadata: false });
  const nodes = readTree(doc);
  let counter = 0;
  const countAll = (list: Node[]): number => list.reduce((n, node) => n + 1 + countAll(node.children), 0);
  counter = countAll(nodes);
  let selectedId: string | null = null;

  const locate = (list: Node[], id: string): { list: Node[]; index: number } | null => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return { list, index: i };
      const inside = locate(list[i].children, id);
      if (inside) return inside;
    }
    return null;
  };
  const find = (id: string): Node | null => {
    const spot = locate(nodes, id);
    return spot ? spot.list[spot.index] : null;
  };

  let element: HTMLElement | null = null;
  let render = () => {};

  const editor: OutlineEditor = {
    get element() { return element; },
    tree: () => JSON.parse(JSON.stringify(nodes, (key, value) => (key === 'destTail' ? undefined : value))) as OutlineNode[],
    select(id) {
      if (find(id)) selectedId = id;
      render();
    },
    add(title) {
      const node: Node = {
        id: `bm-${++counter}`,
        title: title.trim() || t('Untitled bookmark'),
        pageIndex: options.currentPageIndex ?? 0,
        children: [],
        destTail: [],
      };
      nodes.push(node);
      selectedId = node.id;
      render();
      return node.id;
    },
    rename(id, title) {
      const node = find(id);
      if (node && title.trim()) node.title = title.trim();
      render();
    },
    remove(id) {
      const spot = locate(nodes, id);
      if (spot) spot.list.splice(spot.index, 1);
      if (selectedId === id) selectedId = null;
      render();
    },
    move(id, step) {
      const spot = locate(nodes, id);
      if (!spot) return;
      const to = spot.index + step;
      if (to < 0 || to >= spot.list.length) return;
      [spot.list[spot.index], spot.list[to]] = [spot.list[to], spot.list[spot.index]];
      render();
    },
    async save() {
      writeTree(doc, nodes);
      const bytes = await doc.save({ updateFieldAppearances: false });
      options.onSave?.(bytes);
      return bytes;
    },
    close() {
      element?.remove();
      element = null;
    },
  };

  if (options.container) {
    const owner = options.container.ownerDocument;
    const make = (tag: string, className: string, text?: string) => {
      const el = owner.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    element = make('section', 'outline-editor');
    element.setAttribute('aria-label', t('Bookmarks'));
    const head = make('div', 'outline-editor-head');
    const count = make('span', 'outline-editor-count');
    head.append(make('h2', 'outline-editor-title', t('Bookmarks')), count);

    const treeEl = make('div', 'outline-editor-tree');
    treeEl.setAttribute('role', 'tree');

    const input = make('input', 'outline-editor-input') as HTMLInputElement;
    input.setAttribute('type', 'text');
    input.setAttribute('aria-label', t('Bookmark title'));
    input.setAttribute('placeholder', t('Bookmark title'));

    const button = (action: string, label: string, run: () => void | Promise<void>) => {
      const el = make('button', 'outline-editor-button', label) as HTMLButtonElement;
      el.setAttribute('type', 'button');
      el.setAttribute('data-action', action);
      el.addEventListener('click', () => run());
      return el;
    };
    const addBtn = button('add', t('Add bookmark'), () => { editor.add(input.value); input.value = ''; });
    const renameBtn = button('rename', t('Rename'), () => { if (selectedId) editor.rename(selectedId, input.value); });
    const deleteBtn = button('delete', t('Delete'), () => { if (selectedId) editor.remove(selectedId); });
    const upBtn = button('up', t('Move up'), () => { if (selectedId) editor.move(selectedId, -1); });
    const downBtn = button('down', t('Move down'), () => { if (selectedId) editor.move(selectedId, 1); });
    const saveBtn = button('save', t('Save'), async () => { await editor.save(); });
    const controls = make('div', 'outline-editor-controls');
    controls.append(input, addBtn, renameBtn, deleteBtn, upBtn, downBtn, saveBtn);
    element.append(head, treeEl, controls);
    options.container.append(element);

    render = () => {
      count.textContent = t('{count, plural, one {# bookmark} other {# bookmarks}}', { count: countAll(nodes) });
      const needsSelection = !selectedId;
      renameBtn.disabled = needsSelection;
      deleteBtn.disabled = needsSelection;
      upBtn.disabled = needsSelection;
      downBtn.disabled = needsSelection;
      const selected = selectedId ? find(selectedId) : null;
      if (selected && input.value !== selected.title && owner.activeElement !== input) {
        input.value = selected.title;
      }
      const draw = (list: Node[]): HTMLElement => {
        const ul = make('ul', 'outline-editor-level');
        for (const node of list) {
          const li = make('li', 'outline-editor-item');
          const row = make('button', `outline-editor-row${node.id === selectedId ? ' selected' : ''}`) as HTMLButtonElement;
          row.setAttribute('type', 'button');
          row.setAttribute('role', 'treeitem');
          row.setAttribute('aria-selected', String(node.id === selectedId));
          row.setAttribute('data-id', node.id);
          const title = make('span', 'outline-editor-name', node.title);
          title.setAttribute('dir', 'auto');
          row.append(title);
          if (node.pageIndex !== null) {
            row.append(make('span', 'outline-editor-page', t('Page {page}', { page: pageNum(node.pageIndex + 1) })));
          }
          row.addEventListener('click', () => editor.select(node.id));
          li.append(row);
          if (node.children.length) li.append(draw(node.children));
          ul.append(li);
        }
        return ul;
      };
      treeEl.replaceChildren(nodes.length
        ? draw(nodes)
        : make('p', 'outline-editor-empty', t('No bookmarks in this document.')));
    };
    render();
  }

  return editor;
}
