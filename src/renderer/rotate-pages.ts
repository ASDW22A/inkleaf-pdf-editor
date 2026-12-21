// SPDX-License-Identifier: GPL-3.0-or-later
// Turning pages round, and which pages: the Rotate PDF window.
//
// The All tools entry used to promise "Turn the selected pages" and then run
// the same command as the toolbar's rotate button, which turns the thumbnail
// selection - the page on screen when nothing is selected. The promise is now
// kept: the window says which pages it will turn, using the same page-range
// control every page-marking window uses, and the entry says what it does.

import { t } from '../shared/i18n';
import type { ToolHost } from './tools';
import type { EditorDoc } from './document';
import { h, modal } from './ui';
import { pageRange } from './page-range';

const DIRECTIONS: [string, string][] = [
  ['90', t('Turn right')],
  ['-90', t('Turn left')],
  ['180', t('Turn upside down')],
];

/**
 * Asks which pages to turn and which way, then turns them. With nothing else
 * chosen the window starts on the selection if there is one and on the page on
 * screen otherwise, which is what the command did before it had a window.
 */
export async function rotatePagesDialog(doc: EditorDoc, host: ToolHost, selectedIds: string[] = []): Promise<void> {
  const total = doc.pages.length;
  if (!total) return;
  const here = host.currentPageId() ?? doc.pages[0].id;
  const current = doc.pageIndex(here);
  const selected = selectedIds.map((id) => doc.pageIndex(id)).filter((index) => index >= 0);
  const chosen: number[] = [];
  let direction = '90';

  const range = pageRange({
    pageCount: total,
    current: current >= 0 ? current : null,
    value: { mode: selected.length ? 'selected' : 'current' },
    onChange: (value) => {
      chosen.length = 0;
      chosen.push(...value.pages);
    },
  });
  chosen.push(...range.value().pages);

  const select = h('select', { class: 'field-input rotate-direction', 'aria-label': t('Which way') },
    ...DIRECTIONS.map(([value, label]) => new Option(label, value))) as HTMLSelectElement;
  select.addEventListener('change', () => { direction = select.value; });

  const body = h('div', { class: 'rotate-body' },
    range.el,
    h('label', { class: 'print-row rotate-row' },
      h('span', { class: 'print-row-label' }, t('Which way')),
      h('span', { class: 'print-row-controls' }, select)));

  const answer = await modal({
    title: t('Rotate pages'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Rotate'), value: 'go', primary: true },
    ],
    dismissValue: 'cancel',
    validate: (value) => value !== 'go' || chosen.length > 0,
  });
  if (answer !== 'go' || !chosen.length) return;
  const pages = chosen.map((index) => doc.pages[index]?.id).filter((id): id is string => !!id);
  if (pages.length) doc.rotatePages(pages, Number(direction));
}
