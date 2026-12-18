// SPDX-License-Identifier: GPL-3.0-or-later
// Numbers as people write them. Every numeric field in the app reads
// Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩), the Persian forms (۰۱۲۳۴۵۶۷۸۹), the Arabic
// comma and decimal mark as well as the Western ones, so a range typed on an
// Arabic keyboard is never refused.

const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN = '۰۱۲۳۴۵۶۷۸۹';

/** Marks that stand in for a comma, a full stop or nothing at all. */
const SEPARATORS: Record<string, string> = {
  '،': ',', // Arabic comma
  '٬': '', // Arabic thousands separator
  '٫': '.', // Arabic decimal separator
  '؛': ';',
};

/** The same text with ASCII digits and Western separators. */
export function toWesternDigits(text: string): string {
  let out = '';
  for (const ch of text) {
    const arabic = ARABIC_INDIC.indexOf(ch);
    if (arabic >= 0) {
      out += String(arabic);
      continue;
    }
    const persian = PERSIAN.indexOf(ch);
    if (persian >= 0) {
      out += String(persian);
      continue;
    }
    out += SEPARATORS[ch] ?? ch;
  }
  return out;
}

/** A number typed in any of those ways, or null if it isn't one. */
export function parseNumber(text: string): number | null {
  const cleaned = toWesternDigits(text).replace(/[\s\u00a0\u202f]/g, '').replace(/,/g, '');
  if (!cleaned) return null;
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** A whole number typed in any of those ways, held between `min` and `max`. */
export function parseWhole(text: string, fallback: number, min: number, max: number): number {
  const value = parseNumber(text);
  if (value === null) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** The digits of `n` written in Arabic-Indic numerals. */
export function inArabicDigits(text: string): string {
  return text.replace(/[0-9]/g, (d) => ARABIC_INDIC[Number(d)]);
}

/** Languages whose numbers are written in Arabic-Indic or Persian digits by default. */
const ARABIC_DIGIT_LANGUAGES = new Set(['ar', 'fa', 'ur', 'ps', 'sd', 'ckb', 'ug']);

/**
 * `n` as the app's current language counts: 31 in English, ٣١ in Arabic, ۳۱
 * in Persian. One rule for every count in the interface, so a page counter
 * and a page range never disagree.
 */
export function countText(n: number, locale: string): string {
  const language = locale.split('-')[0].toLowerCase();
  if (ARABIC_DIGIT_LANGUAGES.has(language)) {
    return language === 'fa' ? String(n).replace(/[0-9]/g, (d) => PERSIAN[Number(d)]) : inArabicDigits(String(n));
  }
  try {
    return new Intl.NumberFormat(locale).format(n);
  } catch {
    return String(n);
  }
}
