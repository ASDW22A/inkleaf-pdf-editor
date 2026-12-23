// SPDX-License-Identifier: GPL-3.0-or-later
// Moving pages, and swapping two of them: the two arrange commands that only
// change the order of the pages.
//
// Both were gaps in the ribbon. The engine already knew how to move pages
// (EditorDoc.movePages), so what was missing was a way to say where the pages
// go, and a way to say which two pages trade places. Each window says what it
// did when it closes, so the change is never silent.

import { t } from '../shared/i18n';
import type { EditorDoc } from './document';
import type { ToolHost } from './tools';
import { h, modal, toast } from './ui';
import { pageRange } from './page-range';

/** Where the pages go: before or after a page, or at either end of the document. */
type Where = 'start' | 'end' | 'before' | 'after';

/** A list of the document's page numbers, 1 to the last, with one chosen. */
function pageNumbers(label: string, value: number, total: number, cls: string): HTMLSelectElement {
  const select = h('select', { class: `field-input ${cls}`, 'aria-label': label }) as HTMLSelectElement;
  for (let n = 1; n <= total; n++) select.append(new Option(String(n), String(n)));
  select.value = String(Math.min(Math.max(1, value), total));
  return select;
}

function row(label: string, ...controls: (HTMLElement | null)[]): HTMLElement {
  return h('label', { class: 'print-row' },
    h('span', { class: 'print-row-label' }, label),
    h('span', { class: 'print-row-controls' }, ...controls));
}

/**
 * Moves the pages chosen to where the window says. The pages keep their own
 * order among themselves, and every other page stays where it is.
 */
export async function movePagesDialog(doc: EditorDoc, host: ToolHost, selectedIds: string[] = []): Promise<void> {
  const total = doc.pages.length;
  if (total < 2) return;
  const here = host.currentPageId() ?? doc.pages[0].id;
  const current = doc.pageIndex(here);
  const selected = selectedIds.map((id) => doc.pageIndex(id)).filter((index) => index >= 0);
  const chosen: number[] = [];
  const range = pageRange({
    pageCount: total,
    current: current >= 0 ? current : null,
    selected,
    value: { mode: selected.length ? 'selected' : 'current' },
    legend: t('Pages'),
    onChange: (value) => {
      chosen.length = 0;
      chosen.push(...value.pages);
    },
  });
  chosen.push(...range.value().pages);

  const whereSelect = h('select', { class: 'field-input arrange-where', 'aria-label': t('Move to') },
    new Option(t('The end'), 'end'),
    new Option(t('The beginning'), 'start'),
    new Option(t('Before page'), 'before'),
    new Option(t('After page'), 'after')) as HTMLSelectElement;
  // read at use time: the select is the only thing that changes it
  const where = (): Where => whereSelect.value as Where;
  // the page the pages go before or after; the last chosen page is the one a
  // person is most likely thinking of
  const neighbour = pageNumbers(t('Page number'), (chosen.length ? chosen[chosen.length - 1] : current) + 1, total, 'arrange-page');
  const neighbourRow = row(t('Page number'), neighbour);
  const sync = () => {
    const w = where();
    neighbourRow.hidden = !(w === 'before' || w === 'after');
  };
  whereSelect.addEventListener('change', sync);
  sync();

  const body = h('div', { class: 'arrange-body' }, range.el, row(t('Move to'), whereSelect), neighbourRow);
  const answer = await modal({
    title: t('Move pages'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Move'), value: 'go', primary: true },
    ],
    dismissValue: 'cancel',
    validate: (value) => value !== 'go' || chosen.length > 0,
  });
  if (answer !== 'go' || !chosen.length) return;

  const at = Number(neighbour.value) - 1;
  const w = where();
  const to = w === 'start' ? 0 : w === 'end' ? total : w === 'before' ? at : at + 1;
  const ids = chosen.map((index) => doc.pages[index]?.id).filter((id): id is string => !!id);
  const before = doc.pages.map((p) => p.id).join();
  doc.movePages(ids, to);
  if (doc.pages.map((p) => p.id).join() === before) {
    toast(t('Those pages are already there.'));
    return;
  }
  toast(t('{count, plural, one {Moved # page.} other {Moved # pages.}}', { count: ids.length }));
}

/**
 * Puts two pages in each other's places. With exactly two pages picked in the
 * document, the window asks nothing: it swaps them, which is what pressing
 * Swap after picking two pages means.
 */
export async function swapPagesDialog(doc: EditorDoc, host: ToolHost, selectedIds: string[] = []): Promise<void> {
  const total = doc.pages.length;
  if (total < 2) return;
  const here = doc.pageIndex(host.currentPageId() ?? doc.pages[0].id);
  const selected = selectedIds.map((id) => doc.pageIndex(id)).filter((index) => index >= 0);

  if (selected.length === 2) {
    const [first, second] = selected.map((index) => doc.pages[index].id);
    doc.swapPages(first, second);
    toast(t('Swapped pages {first} and {second}.', { first: selected[0] + 1, second: selected[1] + 1 }));
    return;
  }

  const one = pageNumbers(t('First page'), (selected[0] ?? (here >= 0 ? here : 0)) + 1, total, 'arrange-first');
  const two = pageNumbers(t('Second page'), (selected[1] ?? (here + 1 < total ? here + 1 : here - 1)) + 1, total, 'arrange-second');
  const body = h('div', { class: 'arrange-body' },
    h('p', { class: 'field-hint' }, t('Pick two different pages to swap.')),
    row(t('First page'), one),
    row(t('Second page'), two));
  const answer = await modal({
    title: t('Swap pages'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Swap'), value: 'go', primary: true },
    ],
    dismissValue: 'cancel',
    validate: (value) => value !== 'go' || one.value !== two.value,
  });
  if (answer !== 'go' || one.value === two.value) return;
  const first = doc.pages[Number(one.value) - 1]?.id;
  const second = doc.pages[Number(two.value) - 1]?.id;
  if (!first || !second) return;
  doc.swapPages(first, second);
  toast(t('Swapped pages {first} and {second}.', { first: Number(one.value), second: Number(two.value) }));
}
