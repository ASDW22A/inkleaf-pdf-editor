// SPDX-License-Identifier: GPL-3.0-or-later
// Counting the words in a document: what Word Count in the View tab shows.
//
// A word is a run of letters or digits. Punctuation between words is not a
// word, and neither is a lone dash or a full stop standing on its own. The
// marks that sit above and below Arabic letters (the harakat) belong to the
// letter before them, so a word written with them counts once, not once per
// mark; the tatweel that stretches a word is part of it too. Bidi control
// characters, which poppler and other writers leave in a text layer, are not
// part of any word.

/** Characters that carry no sound of their own and never separate a word. */
const JOINING = /[\u0640\u200c\u200d\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** Letters, digits and the marks that belong to them: the body of a word. */
const BODY = /[\p{L}\p{N}\p{M}]/u;

/** True when this token is a word rather than punctuation on its own. */
function isWord(token: string): boolean {
  return BODY.test(token);
}

/**
 * The words in a piece of text. Whitespace separates them; the characters that
 * never stand alone are dropped first, so `كِتَابٌ` is one word and a line of
 * `،` and `-` is none.
 */
export function words(text: string): string[] {
  const cleaned = text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  const out: string[] = [];
  for (const raw of cleaned.split(/[\s\u00a0]+/)) {
    if (!raw) continue;
    // punctuation at either end of a word goes; what is inside it stays, so
    // "e-mail" and "١٤٤٥/١٢" remain one word each
    const trimmed = raw.replace(/^[^\p{L}\p{N}\p{M}]+/u, '').replace(/[^\p{L}\p{N}\p{M}]+$/u, '');
    if (!trimmed) continue;
    if (isWord(trimmed)) out.push(trimmed);
  }
  return out;
}

/** How many words a piece of text holds. */
export function wordCount(text: string): number {
  return words(text).length;
}

/** Characters that are not whitespace: what a person sees as letters and stops. */
export function charCount(text: string): number {
  return [...text.replace(JOINING, '')].filter((c) => !/\s/.test(c)).length;
}

export interface PageCount {
  page: number;
  words: number;
  chars: number;
}

export interface DocCount {
  words: number;
  chars: number;
  pages: PageCount[];
}

/** The whole document's count, page by page, from each page's own text. */
export function countPages(texts: string[]): DocCount {
  const pages = texts.map((text, i) => ({ page: i + 1, words: wordCount(text), chars: charCount(text) }));
  return {
    words: pages.reduce((n, p) => n + p.words, 0),
    chars: pages.reduce((n, p) => n + p.chars, 0),
    pages,
  };
}
