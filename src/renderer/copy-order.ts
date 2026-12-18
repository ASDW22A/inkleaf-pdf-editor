// SPDX-License-Identifier: GPL-3.0-or-later
// The order of copied words.
//
// pdf.js lays a page's words out in the order the file drew them, which for a
// shaped Arabic line is back to front: the reader sees the line one way and a
// copy comes out another. The page's own text is read in the right order by
// text-finder.ts (pageText), but the browser copies from the DOM, so a copy of
// a selection is put back in reading order here, where we own the output.
//
// The reorder is geometric rather than by run index, so it holds whatever the
// DOM order is - a line drawn back to front, a line whose runs arrive out of
// order across a stream boundary, or an ordinary line that needs no change.

/** The letters behind the joined forms a shaped font draws: ﻋ becomes ع. */
function baseLetters(text: string): string {
  return text.normalize('NFKC');
}

const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const RTL = /[\u0590-\u05ff\u0600-\u06ff\u0700-\u074f\u0750-\u077f\ufb1d-\ufdff\ufe70-\ufeff]/;
const LETTER = /[\p{L}]/u;

interface Piece {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The words a selection covers, with where each sits on the screen. */
function piecesOf(range: Range): Piece[] {
  const pieces: Piece[] = [];
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const root = range.commonAncestorContainer;
  const visit = (node: Text) => {
    if (!range.intersectsNode(node)) return;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.data.length;
    const raw = node.data.slice(from, to);
    if (!raw.length) return;
    // a space the file draws is a piece of its own; dropping it would run two
    // words together
    const text = raw.trim() ? raw : ' ';
    const at = document.createRange();
    at.setStart(node, from);
    at.setEnd(node, to);
    const box = at.getBoundingClientRect();
    if (!box.width && !box.height) return;
    // a browser-made PDF stores a shaped line as joined forms: the copy says
    // what the page shows, so the letters come back before it is written
    pieces.push({ text: baseLetters(text.normalize('NFKC')), left: box.left, right: box.right, top: box.top, bottom: box.bottom });
  };
  if (root.nodeType === Node.TEXT_NODE) visit(root as Text);
  else for (let n = walker.nextNode(); n; n = walker.nextNode()) visit(n as Text);
  return pieces;
}

/** Whether a line reads right to left: most of its letters are Arabic or Hebrew. */
function readsRtl(text: string): boolean {
  // the first strong character decides, the way bidi does: a line that starts
  // in Arabic reads right to left even when most of it is Latin
  for (const ch of text) {
    if (!LETTER.test(ch)) continue;
    return RTL.test(ch);
  }
  return false;
}

/** The pieces split into columns: boxes that do not overlap left to right. */
function columnsOf(pieces: readonly Piece[]): Piece[][] {
  const columns: Piece[][] = [];
  for (const piece of [...pieces].sort((a, b) => a.left - b.left)) {
    const column = columns.find((c) => {
      const right = Math.max(...c.map((p) => p.right));
      const left = Math.min(...c.map((p) => p.left));
      // a word space is a fraction of a line; a column gutter is several
      const height = Math.max(...c.map((p) => p.bottom - p.top), 1);
      return piece.left <= right + height * 3 && piece.right >= left - height * 3;
    });
    if (column) column.push(piece);
    else columns.push([piece]);
  }
  return columns;
}

/** A selection put back into the order a person reads it. */
export function inReadingOrder(pieces: readonly Piece[]): string {
  if (!pieces.length) return '';
  // a page set in columns is read one column at a time: ordering by boxes alone
  // would put the left column's first line beside the right column's first line
  const columns = columnsOf(pieces);
  if (columns.length > 1) {
    const rtlPage = readsRtl(pieces.map((p) => p.text).join(''));
    const ordered = rtlPage
      ? [...columns].sort((a, b) => Math.max(...b.map((p) => p.right)) - Math.max(...a.map((p) => p.right)))
      : [...columns].sort((a, b) => Math.min(...a.map((p) => p.left)) - Math.min(...b.map((p) => p.left)));
    return ordered.map((column) => inReadingOrder(column)).join('\n');
  }
  // lines first: pieces whose boxes overlap vertically
  const lines: Piece[][] = [];
  for (const piece of [...pieces].sort((a, b) => a.top - b.top)) {
    const line = lines.find((l) => {
      const first = l[0];
      const overlap = Math.min(first.bottom, piece.bottom) - Math.max(first.top, piece.top);
      return overlap > (first.bottom - first.top) * 0.5;
    });
    if (line) line.push(piece);
    else lines.push([piece]);
  }
  const out: string[] = [];
  for (const line of lines) {
    const rtl = readsRtl(line.map((p) => p.text).join(''));
    // right to left reads from the right edge; left to right from the left
    const ordered = [...line].sort((a, b) => (rtl ? b.right - a.right : a.left - b.left));
    if (rtl) {
      // a Latin word inside an Arabic line keeps its own left-to-right order:
      // sorting the whole line one way would spell it backwards
      for (let i = 0; i < ordered.length; i++) {
        if (readsRtl(ordered[i].text)) continue;
        let j = i;
        while (j < ordered.length && !readsRtl(ordered[j].text)) j++;
        if (j - i > 1) ordered.splice(i, j - i, ...ordered.slice(i, j).sort((a, b) => a.left - b.left));
        i = j;
      }
    }
    let text = '';
    ordered.forEach((piece, i) => {
      text += piece.text;
      const next = ordered[i + 1];
      if (!next) return;
      if (/\s$/.test(piece.text) || /^\s/.test(next.text)) return;
      const last = [...piece.text].pop() ?? '';
      const first = [...next.text][0] ?? '';
      // a column set one character per run is joined without spaces
      if (CJK.test(last) && CJK.test(first)) return;
      // a bracket or a dash sits against its word: punctuation never earns a
      // space, whatever the gap between the boxes
      const wordish = (t: string) => /[\p{L}\p{N}]/u.test(t);
      if (!wordish(last) || !wordish(first)) return;
      const gap = rtl ? piece.left - next.right : next.left - piece.right;
      if (gap > (piece.bottom - piece.top) * 0.2) text += ' ';
    });
    out.push(text);
  }
  return out.join('\n').replace(/ {2,}/g, ' ');
}

/**
 * Puts a copy of the page's words back in reading order. A selection outside a
 * page's text layer is left to the browser.
 */
export function installCopyOrder(target: Document = document): void {
  target.addEventListener('copy', (event) => {
    const selection = target.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const host = (range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentElement
      : (range.commonAncestorContainer as Element))?.closest('.page-text-layer');
    if (!host) return;
    const text = inReadingOrder(piecesOf(range));
    if (!text.trim()) return;
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    event.preventDefault();
    data.setData('text/plain', text);
  });
}
