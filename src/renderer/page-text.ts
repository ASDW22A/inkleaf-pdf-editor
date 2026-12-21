// SPDX-License-Identifier: GPL-3.0-or-later
// One rule for what a page's text is, wherever the app reads a page as words.
//
// A run is a stretch of text in one font, and a word can arrive as several
// runs. Chrome writes Arabic a run at a time, one letter each, so joining every
// run with a newline or a space breaks the word into letters and hands the
// model one letter per line. Runs that touch on the baseline are one word and
// join with nothing; a real gap between them is a space; a new line is a new
// line.
//
// A right-to-left line also arrives with its first letter on the right, so its
// runs come in visual order and have to be read back the other way, or every
// word comes out reversed.

import type { TextRun } from './text-finder';

/** Direction marks and bidi controls carry no words, and only confuse a model. */
const FORMAT = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;

/** Hebrew, Arabic, Syriac, Thaana, NKo and their presentation forms. */
const RTL = /[\u0591-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** Marks and controls that carry no words. */
export const stripFormat = (s: string) => s.replace(FORMAT, '');

/** Whether a line is written right to left, which decides which end is its start. */
export const isRtl = (s: string) => RTL.test(s);

export type PageRun = Pick<TextRun, 'str' | 'x' | 'y' | 'width' | 'size'>;

/** The page's words as a person reads them. */
export function pageText(runs: PageRun[]): string {
  const lines: PageRun[][] = [];
  for (const run of runs) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - run.y) < 1) line.push(run);
    else lines.push([run]);
  }
  return lines.map(lineText).filter((line) => line.trim()).join('\n');
}

/** One line's words, in reading order, from its pieces. */
export function lineText(line: PageRun[]): string {
  const visual = [...line].sort((a, b) => a.x - b.x);
  const str = (r: PageRun) => stripFormat(r.str);
  const ordered = isRtl(visual.map(str).join('')) ? visual.reverse() : visual;
  let out = '';
  let prev: PageRun | null = null;
  for (const run of ordered) {
    const text = str(run);
    if (!text) continue;
    if (prev) {
      const gap = Math.max(prev.x, run.x) - Math.min(prev.x + prev.width, run.x + run.width);
      if (gap > (run.size ?? 10) * 0.25 && !/\s$/.test(out)) out += ' ';
    }
    out += text;
    prev = run;
  }
  return out;
}
