// SPDX-License-Identifier: GPL-3.0-or-later
// A date as a PDF writes it ("D:20261224120000+02'00'"), read as milliseconds.
// Its own module so that reading a file's comments (own-marks.ts) doesn't have
// to pull in the document.

/** The date in a PDF's text as milliseconds, or null if it isn't one. */
export function parsePdfDate(text: string | null | undefined): number | null {
  const m = text?.match(/^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/);
  if (!m) return null;
  const [, y, mo = '01', d = '01', hh = '00', mi = '00', ss = '00', sign, oh = '00', om = '00'] = m;
  let ms = Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss);
  if (sign === '+' || sign === '-') ms -= (sign === '+' ? 1 : -1) * (+oh * 60 + +om) * 60000;
  return Number.isFinite(ms) ? ms : null;
}
