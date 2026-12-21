// SPDX-License-Identifier: GPL-3.0-or-later
// Comments panel: every annotation in the document, in one scrollable list.
// It does not add, edit or delete annotations, and it does not wire itself
// into the ribbon or menus: the caller hands it the document's bytes and a
// place to draw, and is told when a row is picked so it can move the viewer
// and select the annotation there. Form widgets and popups are not listed:
// a widget is a form field, and a popup is only the window a markup
// annotation opens, so listing either would double-count the document.

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, PDFHexString } from 'pdf-lib';
import { pageNum, t } from '../shared/i18n';

/** One annotation, as the list shows it. Pages count from 0 here. */
export interface CommentRow {
  /** The annotation's object reference (for example "12 0 R"), or "page:index" for a direct dictionary. */
  id: string;
  pageIndex: number;
  /** highlight, note, ink, stamp, link, or the file's own subtype name in lower case for anything else. */
  type: string;
  author: string;
  /** Contents where the format has them; a link's address, a stamp's name, or a subject otherwise. */
  text: string;
  rect: [number, number, number, number] | null;
}

export interface CommentsPanelOptions {
  /** The open document's bytes, as last saved or serialised by the caller. */
  bytes: Uint8Array;
  /** Where to draw the panel. Without one the rows are still read and returned. */
  container?: HTMLElement;
  /** Called when a row is picked: move the viewer to this page and select this annotation. */
  onJump?: (pageIndex: number, row: CommentRow) => void;
}

export interface CommentsPanel {
  element: HTMLElement | null;
  rows: CommentRow[];
  /** Picks a row exactly as clicking it does. */
  select(index: number): void;
  close(): void;
}

const TYPE_LABELS: Record<string, () => string> = {
  highlight: () => t('Highlight'),
  note: () => t('Note'),
  ink: () => t('Ink'),
  stamp: () => t('Stamp'),
  link: () => t('Link'),
};

const SUBTYPES: Record<string, string> = {
  Highlight: 'highlight',
  Text: 'note',
  Ink: 'ink',
  Stamp: 'stamp',
  Link: 'link',
};

function textOf(dict: PDFDict, key: string): string {
  const value = dict.lookup(PDFName.of(key));
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
  return '';
}

function rectOf(dict: PDFDict): CommentRow['rect'] {
  const rect = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
  if (!rect || rect.size() !== 4) return null;
  const numbers = [0, 1, 2, 3].map((i) => rect.lookup(i));
  const values = numbers.map((n) => (n && 'asNumber' in n ? (n as { asNumber(): number }).asNumber() : NaN));
  return values.every(Number.isFinite) ? (values as [number, number, number, number]) : null;
}

function rowText(dict: PDFDict, type: string): string {
  const contents = textOf(dict, 'Contents');
  if (contents) return contents;
  if (type === 'link') {
    const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
    const uri = action ? textOf(action, 'URI') : '';
    if (uri) return uri;
  }
  if (type === 'stamp') {
    const name = dict.lookupMaybe(PDFName.of('Name'), PDFName)?.decodeText();
    if (name) return name;
  }
  return textOf(dict, 'Subj');
}

async function readRows(bytes: Uint8Array): Promise<CommentRow[]> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const rows: CommentRow[] = [];
  doc.getPages().forEach((page, pageIndex) => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) return;
    for (let i = 0; i < annots.size(); i++) {
      const entry = annots.get(i);
      const dict = annots.lookupMaybe(i, PDFDict);
      if (!dict) continue;
      const subtype = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() ?? '';
      if (subtype === 'Widget' || subtype === 'Popup') continue;
      const type = SUBTYPES[subtype] ?? subtype.toLowerCase();
      rows.push({
        id: entry instanceof PDFRef ? entry.toString() : `${pageIndex}:${i}`,
        pageIndex,
        type,
        author: textOf(dict, 'T'),
        text: rowText(dict, type),
        rect: rectOf(dict),
      });
    }
  });
  return rows;
}

/** Opens the comments panel. The one entry point; nothing else here is wired up. */
export async function openCommentsPanel(options: CommentsPanelOptions): Promise<CommentsPanel> {
  const rows = await readRows(options.bytes);
  const select = (index: number) => {
    const row = rows[index];
    if (row) options.onJump?.(row.pageIndex, row);
  };

  let element: HTMLElement | null = null;
  if (options.container) {
    const doc = options.container.ownerDocument;
    const make = (tag: string, className: string, text?: string) => {
      const el = doc.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    element = make('section', 'comments-panel');
    element.setAttribute('aria-label', t('Comments'));
    const head = make('div', 'comments-panel-head');
    head.append(make('h2', 'comments-panel-title', t('Comments')));
    head.append(make('span', 'comments-panel-count',
      t('{count, plural, one {# annotation} other {# annotations}}', { count: rows.length })));
    element.append(head);

    const list = make('div', 'comments-panel-list');
    if (!rows.length) {
      list.append(make('p', 'comments-panel-empty', t('No annotations in this document.')));
    }
    rows.forEach((row, index) => {
      const button = make('button', 'comments-panel-row');
      button.setAttribute('type', 'button');
      button.setAttribute('data-index', String(index));
      const meta = make('span', 'comments-panel-meta',
        t('Page {page} · {type}', { page: pageNum(row.pageIndex + 1), type: TYPE_LABELS[row.type]?.() ?? row.type }));
      const author = make('span', 'comments-panel-author', row.author || t('Unknown author'));
      author.setAttribute('dir', 'auto');
      const text = make('span', 'comments-panel-text', row.text);
      text.setAttribute('dir', 'auto');
      button.append(meta, author, text);
      button.addEventListener('click', () => select(index));
      list.append(button);
    });
    element.append(list);
    options.container.append(element);
  }

  return {
    element,
    rows,
    select,
    close() {
      element?.remove();
      element = null;
    },
  };
}
