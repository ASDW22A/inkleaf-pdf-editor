// SPDX-License-Identifier: GPL-3.0-or-later
// The Word Count window: the number for the document, and the same number for
// each page. The counting itself is in word-count.ts, which the test reads
// without a window.

import type { EditorDoc } from './document';
import { t } from '../shared/i18n';
import { h, modal } from './ui';
import { countPages } from './word-count';


/** The text of every page, read the way Find and the AI tools read it. */
async function pageTexts(doc: EditorDoc): Promise<string[]> {
  const [{ exportPdf }, { loadPdf }, { pageRuns }] = await Promise.all([
    import('./exporter'), import('./pdf'), import('./text-finder'),
  ]);
  const bytes = (await exportPdf(doc, undefined, { allowUnsearchableText: true })).bytes;
  const pdf = await loadPdf(bytes);
  const out: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) out.push(textOf(await pageRuns(await pdf.getPage(n))));
  return out;
}

/**
 * The page's words as a person reads them. A run is a stretch of one font, and
 * a word can arrive as several runs - Chrome writes Arabic a run at a time - so
 * runs are joined without a space when they touch on the baseline and with one
 * when there is a gap between them. Joining every run with a space is what made
 * a 35-word page count as 136.
 */
function textOf(runs: { str: string; x: number; width: number; y: number; size?: number }[]): string {
  let out = '';
  let prev: { x: number; width: number; y: number; size?: number } | null = null;
  for (const r of runs) {
    if (!r.str) continue;
    if (prev) {
      const gap = Math.max(prev.x, r.x) - Math.min(prev.x + prev.width, r.x + r.width);
      const sameLine = Math.abs(prev.y - r.y) < 1;
      const tol = (r.size ?? 10) * 0.25;
      if (!sameLine) out += '\n';
      else if (gap > tol) out += ' ';
    }
    out += r.str;
    prev = r;
  }
  return out;
}

/** Word Count: what the document holds, and what each page holds. */
export async function showWordCount(doc: EditorDoc) {
  const count = countPages(await pageTexts(doc));
  const table = h('div', { class: 'wc-table' },
    ...count.pages.map((p) => h('div', { class: 'wc-row' },
      h('span', { class: 'wc-page' }, t('Page {n}', { n: p.page })),
      h('span', { class: 'wc-num' }, String(p.words)),
      h('span', { class: 'wc-num wc-dim' }, String(p.chars)))),
  );
  await modal({
    title: t('Word Count'),
    body: h('div', { class: 'wc-body' },
      h('div', { class: 'wc-total' },
        h('span', { class: 'wc-big' }, count.words.toLocaleString()),
        h('span', { class: 'wc-label' }, t('words'))),
      h('div', { class: 'wc-sub' }, count.pages.length === 1
        ? t('{chars} characters, one page', { chars: count.chars.toLocaleString() })
        : t('{chars} characters, {pages} pages', { chars: count.chars.toLocaleString(), pages: count.pages.length })),
      h('div', { class: 'wc-head' },
        h('span', { class: 'wc-page' }, t('Page')),
        h('span', { class: 'wc-num' }, t('Words')),
        h('span', { class: 'wc-num wc-dim' }, t('Characters'))),
      table),
    buttons: [{ label: t('Close'), value: 'ok', primary: true }],
  });
}
