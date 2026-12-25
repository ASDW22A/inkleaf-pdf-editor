// SPDX-License-Identifier: GPL-3.0-or-later
// The document's own properties: the words a reader shows about the file
// itself, rather than anything on its pages.
//
// They are read from the file when it is opened and shown in the Document
// panel, and this is the one window that changes them: File › Document
// properties…, or the button under the facts. Everything is written on OK as a
// single change that can be undone, and reaches the file's information
// dictionary - and, for the language, the catalog where a reader looks for it
// - when the file is saved. Empty means empty: a field cleared here is taken
// out of the file, not written as a blank line.

import { t } from '../shared/i18n';
import { LANGUAGES } from '../shared/languages';
import type { EditorDoc } from './document';
import { h, icon, modal } from './ui';

/** One row of the window: what the value is called, and the box it is typed in. */
function field(label: string, input: HTMLElement, hint?: string) {
  return h('label', { class: 'field' },
    h('span', { class: 'field-label' }, label),
    input,
    hint ? h('span', { class: 'field-hint' }, hint) : null);
}

/**
 * Shows the properties window for `doc`. Resolves once it is closed; the
 * document is changed only if the person pressed OK, and then in one step.
 */
export async function documentProperties(doc: EditorDoc): Promise<void> {
  const info = doc.documentInfo;
  // dir=auto so a value in Arabic starts at the right of its box and a Latin
  // one at the left, whichever language the window itself is in
  const box = (value: string | null) => h('input', { class: 'field-input', type: 'text', dir: 'auto', value: value ?? '', spellcheck: 'false' });
  const title = box(info.title);
  const author = box(info.author);
  const subject = box(info.subject);
  const keywords = box(info.keywords);
  // The document's language is one of its properties too, and it is written in
  // a different place in the file: the catalog, where a screen reader looks.
  const language = h('select', { class: 'field-input' },
    new Option(t('Not stated'), ''),
    ...LANGUAGES.map((one) => new Option(`${one.name} (${one.code})`, one.code))) as HTMLSelectElement;
  language.value = doc.lang ?? '';

  const body = h('div', { class: 'doc-props' },
    field(t('Title'), title, t('What the reader shows in its title bar.')),
    field(t('Author'), author),
    field(t('Subject'), subject),
    field(t('Keywords'), keywords, t('Separate them with commas.')),
    field(t('Language'), language, t('Saved where a reader looks for the language, so a screen reader reads the pages aloud in the right one.')),
    h('p', { class: 'field-hint' }, icon('info'), t('Saved with the document the next time you save it. Leave a box empty to take that property out of the file.')));

  const choice = await modal({
    title: t('Document properties'),
    size: 'md',
    body,
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('OK'), value: 'ok', primary: true }],
  });
  if (choice !== 'ok') return;
  // one undo step for the whole window, language included
  doc.setInfo({ title: title.value, author: author.value, subject: subject.value, keywords: keywords.value }, false);
  doc.setLang(language.value || null, false);
  doc.commit();
}
