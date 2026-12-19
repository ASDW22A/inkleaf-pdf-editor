// SPDX-License-Identifier: GPL-3.0-or-later
// The app's own words in other languages.
//
// Text is written in English in the code and passed through t():
//
//   t('Saved the Word document.')
//   t('Deleted page {n}. Press Ctrl+Z to undo.', { n: 3 })
//   t('{count, plural, one {# page} other {# pages}}', { count })
//
// Translations live in src/renderer/i18n/<language>.json, keyed by a short
// fingerprint of the English text (see key()), so the files stay small and
// a changed English sentence simply shows in English until it's translated
// again. `node scripts/i18n.mjs` lists every string and what's missing.

import { countText as languageCount } from './digits';

/** Languages the interface is available in (codes from shared/languages.ts). */
export const UI_LANGUAGES = [
  'en', 'hi', 'bn', 'es', 'fr', 'ar', 'zh-CN', 'zh-TW', 'pt', 'ru', 'ja', 'de', 'id', 'it', 'ko', 'tr', 'vi',
  'ur', 'fa', 'mr', 'ta', 'te', 'gu', 'pl', 'uk', 'nl', 'th', 'he', 'ms', 'sw',
] as const;

export const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur']);

/** FNV-1a, as 7 base-36 characters. */
export function key(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

let strings: Record<string, string> = {};
let locale = 'en';
let plurals = new Intl.PluralRules('en');
/** Switches language. `catalog` is the language file's "strings". */
export function setLocale(code: string, catalog: Record<string, string>) {
  locale = code;
  strings = catalog;
  try {
    plurals = new Intl.PluralRules(code);
  } catch {
    plurals = new Intl.PluralRules('en');
  }
}

export const currentLocale = () => locale;
export const isRtl = () => RTL_LANGUAGES.has(locale);

type Vars = Record<string, string | number>;

/** Finds the end of a {...} block, allowing nested braces. */
function closing(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Fills in {name} and {n, plural, one {...} other {...}} (a small part of ICU MessageFormat). */
export function format(message: string, vars: Vars = {}): string {
  let out = '';
  for (let i = 0; i < message.length; ) {
    if (message[i] !== '{') {
      out += message[i++];
      continue;
    }
    const end = closing(message, i);
    if (end < 0) {
      out += message.slice(i);
      break;
    }
    const inner = message.slice(i + 1, end);
    const comma = inner.indexOf(',');
    if (comma < 0) {
      const v = vars[inner.trim()];
      out += v === undefined ? `{${inner}}` : typeof v === 'number' ? valueDigits(v) : v;
    } else {
      const name = inner.slice(0, comma).trim();
      const rest = inner.slice(comma + 1);
      const kind = rest.slice(0, rest.indexOf(',')).trim();
      const body = rest.slice(rest.indexOf(',') + 1);
      const options = new Map<string, string>();
      for (let j = 0; j < body.length; ) {
        const brace = body.indexOf('{', j);
        if (brace < 0) break;
        const label = body.slice(j, brace).trim();
        const stop = closing(body, brace);
        options.set(label, body.slice(brace + 1, stop));
        j = stop + 1;
      }
      const value = vars[name];
      let chosen: string | undefined;
      if (kind === 'plural') {
        const n = Number(value);
        chosen = options.get(`=${n}`) ?? options.get(plurals.select(n)) ?? options.get('other');
        chosen = chosen?.replace(/#/g, languageCount(n, locale));
      } else {
        chosen = options.get(String(value)) ?? options.get('other');
      }
      out += format(chosen ?? '', vars);
    }
    i = end + 1;
  }
  return out;
}

/**
 * Every string looked up in a language other than English that the catalogue
 * had no line for. The fallback is the English text, which is right for the
 * window but invisible to a count: this is what a test can read to prove that
 * nothing reaches a translated window without a translation.
 */
const misses = new Set<string>();
export const i18nMisses = (): string[] => [...misses];

/** The interface text in the current language. */
export function t(english: string, vars?: Vars): string {
  const found = strings[key(english)];
  // only English text can be missing from a catalogue: a string that is
  // already in another script is a label on its way back through t()
  if (found === undefined && locale !== 'en' && /[A-Za-z]/.test(english) && !/[^\x00-\x7F]/.test(english)) misses.add(english);
  return format(found ?? english, vars);
}

// --- numbers -------------------------------------------------------------------
//
// Two kinds of number, and the difference is what the number is for.
//
// A value - a version, a file size, a page number, a percentage, a margin in
// points - is written in the Western digits 0-9 in every language. It is read
// against the same number somewhere else: the page it names, the version the
// update window offers, the size the file manager shows. Arabic-Indic digits
// there would say a different thing from the thing they name.
//
// A count inside a sentence is written the way the sentence's language writes
// numbers: ٣ صفحات in Arabic, ۳ صفحه in Persian, 3 pages in English. It is read
// as part of the words, so it takes the words' digits.

/**
 * A number as a value: Western digits, the given decimals, and no thousands
 * separator, so a range stays a range and a page count reads 1240 rather than
 * 1,240.
 */
export function valueDigits(value: number, decimals = 0): string {
  const v = Number.isFinite(value) ? value : 0;
  if (decimals > 0) return v.toFixed(decimals);
  // a value that is whole is written whole, and one that is not keeps the
  // fraction it has: a 0.5 pt line is half a point, not one point. Only float
  // noise is trimmed, and no thousands separator is ever added.
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toFixed(3)));
}

/**
 * A number as the language writes it: Arabic-Indic digits (١٢٣) in Arabic,
 * Persian ones in Persian, Western ones elsewhere. For the counts a sentence
 * counts, not for the values it names.
 */
export const countText = (value: number): string => languageCount(value, locale);

/** A number as a value, in the interface's own terms: the same Western digits. */
export const num = (value: number, decimals = 0): string => valueDigits(value, decimals);

/** A page number: a value, so the Western digits, and never a thousands separator. */
export const pageNum = (value: number): string => valueDigits(value);

/** ٠-٩ and ۰-۹ as the Western digit they stand for. */
function asciiDigit(ch: string): string {
  const code = ch.codePointAt(0)!;
  if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
  if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
  return ch;
}

/**
 * A number typed into a field, in whatever digits the keyboard gave: ١٢٫٥,
 * ۱۲.۵, 12,5 and 12.5 all read the same. null when it isn't a number at all,
 * so a field being cleared doesn't jump to zero.
 */
export function parseNumber(text: string): number | null {
  const ascii = [...text.trim()]
    .map(asciiDigit)
    .join('')
    .replace(/[٫،,]/g, '.')
    .replace(/[٬\u00a0\s]/g, '');
  if (!/^[-+]?\d*\.?\d*$/.test(ascii) || !/\d/.test(ascii)) return null;
  const value = Number(ascii);
  return Number.isFinite(value) ? value : null;
}

/** Marks text for translation where it's defined; t() translates it where it's shown. */
export const msg = (english: string) => english;

// In a window, the preload script has already fetched this run's language,
// so text is translated from the very first t() call.
{
  const preset = (globalThis as { inkleaf?: { i18n?: { locale: string; strings: Record<string, string> } } }).inkleaf?.i18n;
  if (preset && preset.locale !== 'en') setLocale(preset.locale, preset.strings);
}
