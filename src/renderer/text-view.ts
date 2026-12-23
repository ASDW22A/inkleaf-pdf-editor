// SPDX-License-Identifier: GPL-3.0-or-later
// Text Viewer: the words on the page you are reading, as words, in a panel
// beside it - what Foxit's Text Viewer is for: reading a page without its
// layout, and copying the text out of it.
//
// It reads the page the way Find and Edit text read it (text-finder.ts) and
// joins the runs into lines the way the rest of the app does (page-text.ts),
// so a right-to-left page comes out in reading order and not letter by letter.
// It follows the page you turn to, and reads nothing twice for the same page.

import { t } from '../shared/i18n';
import { logCaught } from './debug-log';
import type { EditorDoc } from './document';
import { pageText } from './page-text';
import { pageRuns } from './text-finder';
import { h, icon, toast } from './ui';
import type { Viewer } from './viewer';

export class TextView {
  readonly el: HTMLElement;
  private readonly pageLabel: HTMLElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly body: HTMLElement;
  private shown = false;
  private key = '';
  private words = '';
  /** Which read is the latest, so a slow one that lands late is dropped. */
  private token = 0;

  constructor(
    private readonly getDoc: () => EditorDoc | null,
    private readonly viewer: Viewer,
    private readonly onChange: () => void,
  ) {
    this.pageLabel = h('span', { class: 'tv-page' });
    this.copyBtn = h('button', {
      class: 'btn small icon-only', type: 'button',
      title: t('Copy the page’s text'), 'aria-label': t('Copy the page’s text'),
    }, icon('copy')) as HTMLButtonElement;
    this.copyBtn.addEventListener('click', () => void this.copy());
    const close = h('button', {
      class: 'tv-close', type: 'button', title: t('Close'), 'aria-label': t('Close'),
    }, icon('x'));
    close.addEventListener('click', () => this.set(false));
    this.body = h('div', { class: 'tv-body' });
    this.el = h('aside', { id: 'text-view', class: 'text-view', hidden: true, 'aria-label': t('Text Viewer') },
      h('header', { class: 'tv-head' },
        icon('file-text'),
        h('h2', {}, t('Text Viewer')),
        this.pageLabel,
        this.copyBtn,
        close),
      this.body);
  }

  get open() {
    return this.shown;
  }

  toggle() {
    this.set(!this.shown);
  }

  set(on: boolean) {
    if (on === this.shown) return;
    this.shown = on;
    this.el.hidden = !on;
    if (on) void this.fill();
    this.onChange();
  }

  /** The page you turned to, or the document you switched to, if it is open. */
  refresh() {
    if (this.shown) void this.fill();
  }

  private async fill() {
    const token = ++this.token;
    const doc = this.getDoc();
    const pageId = this.viewer.currentPageId ?? doc?.pages[0]?.id ?? null;
    if (!doc || !pageId) {
      this.key = '';
      this.words = '';
      this.pageLabel.textContent = '';
      this.copyBtn.disabled = true;
      this.body.replaceChildren(h('p', { class: 'side-empty' }, t('Open a PDF to read its text.')));
      return;
    }
    const key = `${doc.version().snapshot}:${pageId}`;
    if (key === this.key) return;
    this.key = key;
    this.pageLabel.textContent = t('Page {n}', { n: doc.pageIndex(pageId) + 1 });
    const page = this.viewer.views.get(pageId)?.pdfPage ?? null;
    if (!page) {
      this.words = '';
      this.copyBtn.disabled = true;
      this.body.replaceChildren(h('p', { class: 'side-empty' }, t('This page isn’t drawn yet.')));
      return;
    }
    let words = '';
    try {
      words = pageText(await pageRuns(page)).trim();
    } catch (err) {
      logCaught('text-view.ts fill', err);
    }
    // the page turned again while this one was being read
    if (token !== this.token) return;
    this.words = words;
    this.copyBtn.disabled = !words;
    this.body.replaceChildren(words
      ? h('pre', { class: 'tv-text' }, words)
      : h('p', { class: 'side-empty' }, t('This page has no text in it. If it is a scan, run OCR first.')));
  }

  private async copy() {
    if (!this.words) return;
    try {
      await navigator.clipboard.writeText(this.words);
      toast(t('Copied the page’s text.'), 'success', 2500);
    } catch (err) {
      logCaught('text-view.ts copy', err);
      toast(t('Couldn’t copy the text.'), 'error');
    }
  }
}
