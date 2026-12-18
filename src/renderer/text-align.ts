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

/**
 * The edge the first strong letter belongs to, or null while there is no such
 * letter (digits, punctuation, an empty box). It is the rule a new text box
 * follows: Arabic in, right; English in, left.
 */
export function firstStrongAlign(text: string | undefined): 'right' | 'left' | null {
  for (const ch of text ?? '') {
    if (RTL_TEXT.test(ch)) return 'right';
    if (LATIN_LETTER.test(ch)) return 'left';
  }
  return null;
}

/** The interface's own edge: the right in Arabic, the left in English. */
export function interfaceAlign(): 'right' | 'left' {
  return document.documentElement.dir === 'rtl' ? 'right' : 'left';
}

/**
 * Where a box sits on the page: its own alignment when it has one, else the
 * edge of its first strong letter, else the interface's edge (an empty box,
 * before a letter is typed).
 */
export function restingAlign(annot: { text?: string; align?: TextAlign }): TextAlign {
  return annot.align ?? firstStrongAlign(annot.text) ?? interfaceAlign();
}

export function editorAlign(annot: { text: string; align?: TextAlign }): TextAlign {
  if (annot.align) return annot.align;
  // no alignment recorded: the paragraph's first letter decides its edge, so
  // "Invoice — عقد إيجار" starts at the left and "عقد إيجار — Invoice" at the right
  return firstStrongAlign(annot.text) ?? 'left';
}
