// SPDX-License-Identifier: GPL-3.0-or-later
// Numbers typed in any of the digits an Arabic keyboard produces.
//
// A field that takes a number has to accept what the person's keyboard types.
// In Arabic that is usually Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩), sometimes the
// extended Persian ones (۰۱۲۳۴۵۶۷۸۹), and the separators that go with them:
// the Arabic comma ،, the Arabic thousands separator ٬, and the Arabic decimal
// separator ٫. A range typed as ١-٣ or ١،٣ or ١ إلى ٣ is the same range as
// 1-3, and nothing here rejects it for being typed in Arabic.

const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EXTENDED_ARABIC_INDIC = '۰۱۲۳۴۵۶۷۸۹';

/**
 * The same text with every digit in the Western 0-9 and the separators as
 * ordinary ones. Letters and everything else are left alone.
 */
export function westernDigits(text: string): string {
  let out = '';
  for (const ch of text) {
    const arabic = ARABIC_INDIC.indexOf(ch);
    if (arabic >= 0) {
      out += String(arabic);
      continue;
    }
    const extended = EXTENDED_ARABIC_INDIC.indexOf(ch);
    if (extended >= 0) {
      out += String(extended);
      continue;
    }
    if (ch === '،' || ch === '٬' || ch === ' ') out += ch === '٬' ? '' : ',';
    else if (ch === '٫') out += '.';
    else out += ch;
  }
  return out;
}

/**
 * A number typed into a field, or null when there isn't one. Accepts the
 * digits and separators of westernDigits, and a leading minus.
 */
export function parseNumber(text: string): number | null {
  const cleaned = westernDigits(text).trim();
  if (!/^-?\d*\.?\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/**
 * A number read from a field, kept inside the range the field allows. An
 * empty or unreadable field falls back, so a half-typed value never becomes
 * a wild number in the document.
 */
export function readNumber(input: HTMLInputElement, fallback: number, min: number, max: number): number {
  const typed = parseNumber(input.value);
  const value = typed === null ? fallback : typed;
  return Math.max(min, Math.min(max, value));
}

/** Keeps a field's own digits, Western or Arabic, in an LTR run that can't be reordered. */
export function ltr(input: HTMLInputElement | HTMLSelectElement): HTMLInputElement | HTMLSelectElement {
  input.setAttribute('dir', 'ltr');
  return input;
}
