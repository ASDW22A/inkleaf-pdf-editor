// SPDX-License-Identifier: GPL-3.0-or-later
// Where a paragraph's words sit while they are being edited.
//
// The box a paragraph is edited in opens on the paragraph's own edge: right for
// an Arabic paragraph, the middle for a centred one, left for a left-aligned
// one. It is the box that follows this, not the page - how the words are drawn
// on the page is decided by the annotation's own alignment and does not change.

import type { TextAlign } from './types';

/** The scripts written right to left, which is what decides an unaligned paragraph's edge. */
const RTL_TEXT = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** A letter that settles the direction: the first one in the paragraph is the one that counts. */
const LATIN_LETTER = /[A-Za-z\u00C0-\u024F]/;

export function editorAlign(annot: { text: string; align?: TextAlign }): TextAlign {
  if (annot.align) return annot.align;
  // no alignment recorded: the paragraph's first letter decides its edge, so
  // "Invoice — عقد إيجار" starts at the left and "عقد إيجار — Invoice" at the right
  for (const ch of annot.text) {
    if (RTL_TEXT.test(ch)) return 'right';
    if (LATIN_LETTER.test(ch)) return 'left';
  }
  return 'left';
}
