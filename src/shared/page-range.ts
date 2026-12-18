// SPDX-License-Identifier: GPL-3.0-or-later
// Which pages a window acts on. Every page-marking window (print, crop,
// header & footer, watermark, page-number format, Bates) asks the same
// question, so the reading of a range lives here once, away from any window:
// the page on screen, a typed range (1-5, 9-12, 5-, -3, 5-1 backwards), every
// page, odd or even pages only, in either direction.
//
// A range is read in Western digits and in Arabic-Indic (٠١٢٣٤٥٦٧٨٩) and
// Persian (۰۱۲۳۴۵۶۷۸۹) digits alike; the Arabic comma ، and the Arabic
// thousands separator ٬ separate ranges beside the Western comma and semicolon.
// Nothing here touches the page: it says which pages the choice means.

import { isRtl, pageNum, t } from './i18n';

/** Where the pages come from: the page on screen, a typed range, all of them, or the pages picked in the document. */
export type PageRangeMode = 'current' | 'range' | 'all' | 'selected';
/** Which pages of the range are kept. */
export type PageSubset = 'all' | 'odd' | 'even';

/** The user's choice, as the window keeps it. */
export interface PageRangeChoice {
  mode: PageRangeMode;
  /** The range as typed. Kept as typed so the field shows the user's own words. */
  text: string;
  subset: PageSubset;
  reverse: boolean;
}

/** The choice with the pages it resolves to, zero-based, in the order to use them. */
export interface PageRangeValue extends PageRangeChoice {
  pages: number[];
  count: number;
  /** Why the choice means no pages, or null when it means some. */
  problem: PageRangeProblem | null;
}

/** Why a choice means no pages. */
export type PageRangeProblem =
  | { kind: 'no-document' }
  | { kind: 'no-current' }
  | { kind: 'empty' }
  | { kind: 'unreadable'; part: string }
  | { kind: 'below-one'; page: number }
  | { kind: 'past-end'; page: number; last: number }
  | { kind: 'no-odd' }
  | { kind: 'no-even' };

export interface PageRangeResolution {
  pages: number[];
  problem: PageRangeProblem | null;
}

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/**
 * The text with every digit in Western form. Arabic-Indic and Persian digits
 * become 0-9, the Arabic comma ، and thousands separator ٬ become commas, and
 * the bidi control marks a phone keyboard sometimes adds are dropped.
 */
export function normalizeDigits(text: string): string {
  let out = '';
  for (const ch of text) {
    const arabic = ARABIC_DIGITS.indexOf(ch);
    const persian = PERSIAN_DIGITS.indexOf(ch);
    if (arabic >= 0) out += String(arabic);
    else if (persian >= 0) out += String(persian);
    else if (ch === '،' || ch === '٬') out += ',';
    else if (ch === '\u200e' || ch === '\u200f' || ch === '\u061c') continue;
    else out += ch;
  }
  return out;
}

/**
 * The same range in the app's own digits: ١-٣ becomes 1-3, ٥،٩ becomes 5,9.
 * Used when the field loses focus, so the field and the count beside it are
 * written in the same digits while what was typed is kept until then.
 */
export function tidyRangeText(text: string): string {
  return normalizeDigits(text).trim();
}

/** The page numbers a typed range names, each group in the order typed. */
export function parseRangeText(text: string, pageCount: number): { groups: number[][] } | { problem: PageRangeProblem } {
  const clean = normalizeDigits(text).trim();
  if (!clean) return { problem: { kind: 'empty' } };
  const groups: number[][] = [];
  for (const raw of clean.split(/[,;\n]+/)) {
    const part = raw.trim();
    if (!part) continue;
    // "5" — one page; "1-5" and "9-12" — a run; "5-" and "-3" — open at one
    // end, which means the last or the first page; "5-1" runs backwards.
    const single = part.match(/^\d+$/);
    const pair = part.match(/^(\d*)\s*(?:-|–|—|to|إلى)\s*(\d*)$/i);
    let start: number;
    let end: number;
    if (single) {
      start = end = Number(part);
    } else if (pair && (pair[1] || pair[2])) {
      start = pair[1] ? Number(pair[1]) : 1;
      end = pair[2] ? Number(pair[2]) : pageCount;
    } else {
      return { problem: { kind: 'unreadable', part } };
    }
    for (const page of [start, end]) {
      if (page < 1) return { problem: { kind: 'below-one', page } };
      if (page > pageCount) return { problem: { kind: 'past-end', page, last: pageCount } };
    }
    const step = start <= end ? 1 : -1;
    const group: number[] = [];
    for (let page = start; page !== end + step; page += step) group.push(page - 1);
    groups.push(group);
  }
  return groups.length ? { groups } : { problem: { kind: 'empty' } };
}

/** The pages `choice` means for a document of `pageCount` pages, `current` being the one on screen (zero-based). */
export function resolvePageRange(choice: PageRangeChoice, pageCount: number, current?: number | null, selected?: number[]): PageRangeResolution {
  if (pageCount < 1) return { pages: [], problem: { kind: 'no-document' } };
  let pages: number[];
  if (choice.mode === 'current') {
    if (current === undefined || current === null || current < 0 || current >= pageCount) {
      return { pages: [], problem: { kind: 'no-current' } };
    }
    pages = [current];
  } else if (choice.mode === 'all') {
    pages = Array.from({ length: pageCount }, (_, i) => i);
  } else if (choice.mode === 'selected') {
    // the pages picked in the document, in page order whatever order they were
    // picked in, and only the ones that still exist
    const picked = (selected ?? []).filter((page) => page >= 0 && page < pageCount);
    if (!picked.length) return { pages: [], problem: { kind: 'empty' } };
    pages = [...new Set(picked)].sort((x, y) => x - y);
  } else {
    const parsed = parseRangeText(choice.text, pageCount);
    if ('problem' in parsed) return { pages: [], problem: parsed.problem };
    pages = [];
    const seen = new Set<number>();
    for (const group of parsed.groups) {
      for (const page of group) {
        if (seen.has(page)) continue;
        seen.add(page);
        pages.push(page);
      }
    }
  }
  // the subset sorts a range; a single page on screen is that page
  if (choice.subset !== 'all' && choice.mode !== 'current') {
    const was = pages.length;
    pages = pages.filter((page) => (choice.subset === 'odd' ? page % 2 === 0 : page % 2 === 1));
    // a range with no odd (or no even) pages in it is worth saying out loud,
    // but a range that named nothing has its own answer
    if (!pages.length && was) return { pages: [], problem: { kind: choice.subset === 'odd' ? 'no-odd' : 'no-even' } };
  }
  if (choice.reverse) pages.reverse();
  return { pages, problem: null };
}

/** "1-3, 5" from [0,1,2,4]: runs in the order given, so a reversed run reads 12-10. */
export function describePages(pages: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    const step = i + 1 < pages.length ? pages[i + 1] - pages[i] : 0;
    if (step === 1 || step === -1) {
      while (j + 1 < pages.length && pages[j + 1] - pages[j] === step) j++;
    }
    parts.push(j > i ? `${pageNum(pages[i] + 1)}-${pageNum(pages[j] + 1)}` : pageNum(pages[i] + 1));
    i = j;
  }
  const separator = isRtl() ? '، ' : ', ';
  const whole = parts.join(separator);
  if (whole.length <= 48) return whole;
  // a long list is cut in the middle: the start and the end say what happened
  return [parts[0], parts[1], '…', parts[parts.length - 1]].join(separator);
}

/** The sentence that explains `problem`, in the interface language. A {part} stays for the caller to place as an LTR run. */
export function problemText(problem: PageRangeProblem): string {
  switch (problem.kind) {
    case 'no-document':
      return t('Open a document to choose pages.');
    case 'no-current':
      return t('There’s no page on screen to take.');
    case 'empty':
      return t('Type the pages you want, for example 1 to 5.');
    case 'unreadable':
      return t('“{part}” isn’t a page or a range.');
    case 'below-one':
      return t('Pages start at 1.');
    case 'past-end':
      return t('{count, plural, one {This document has # page.} other {This document has # pages.}}', { count: problem.last });
    case 'no-odd':
      return t('There are no odd pages in that choice.');
    case 'no-even':
      return t('There are no even pages in that choice.');
  }
}

/** The default line under the control: how many pages the choice means. */
export function chosenSentence(count: number): string {
  return t('{count, plural, one {# page} other {# pages}} chosen.', { count });
}
