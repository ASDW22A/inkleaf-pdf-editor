// SPDX-License-Identifier: GPL-3.0-or-later
// Resizing pages: the window behind the ribbon's Resize, which was a gap.
//
// A page is given a new size - a paper size from the list, or a width and a
// height typed in - and what is on the page is scaled to fit it and centred,
// which is what Foxit's Resize page does. The size chosen is the size seen, so
// a page shown on its side takes the box the other way round.
//
// The numbers are shown in the unit chosen (millimetres to begin with) and
// kept in points, which is what a PDF measures pages in.

import { num, parseNumber, t } from '../shared/i18n';
import type { EditorDoc } from './document';
import type { ToolHost } from './tools';
import { h, modal, toast } from './ui';
import { pageRange } from './page-range';

/** The paper sizes Foxit offers, in points. */
const SIZES: [string, [number, number]][] = [
  ['A4', [595.28, 841.89]],
  ['A5', [419.53, 595.28]],
  ['A3', [841.89, 1190.55]],
  ['Letter', [612, 792]],
  ['Legal', [612, 1008]],
  ['Tabloid', [792, 1224]],
];

type Unit = 'mm' | 'in' | 'pt';

const PER_UNIT: Record<Unit, number> = { mm: 72 / 25.4, in: 72, pt: 1 };

const unitLabel = (unit: Unit) => (unit === 'mm' ? t('Millimetres') : unit === 'in' ? t('Inches') : t('Points'));

const shown = (points: number, unit: Unit) => points / PER_UNIT[unit];

/** How many decimals each unit is written with, the same as the crop window. */
const DECIMALS: Record<Unit, number> = { mm: 0, in: 2, pt: 0 };

export async function resizePagesDialog(doc: EditorDoc, host: ToolHost, selectedIds: string[] = []): Promise<void> {
  const total = doc.pages.length;
  if (!total) return;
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

  // the window starts on the size the first page already is, so a page that is
  // A4 says A4 and a page that is nothing on the list says nothing
  const first = doc.pages[chosen[0] ?? (current >= 0 ? current : 0)];
  const start = first ? doc.displaySize(first) : { width: 595.28, height: 841.89 };
  let unit: Unit = 'mm';
  let size = { w: start.width, h: start.height };

  const preset = h('select', { class: 'field-input resize-preset', 'aria-label': t('Page size') },
    new Option(t('Custom'), ''),
    ...SIZES.map(([name]) => new Option(name, name))) as HTMLSelectElement;
  const unitSelect = h('select', { class: 'field-input resize-unit', 'aria-label': t('Unit') },
    ...(['mm', 'in', 'pt'] as Unit[]).map((u) => new Option(unitLabel(u), u))) as HTMLSelectElement;
  unitSelect.value = unit;

  const field = (key: 'w' | 'h', label: string) => {
    const input = h('input', { class: `field-input resize-${key}`, type: 'text', inputmode: 'decimal', dir: 'ltr', 'aria-label': label }) as HTMLInputElement;
    input.addEventListener('input', () => {
      const value = parseNumber(input.value);
      if (value === null || value <= 0) return;
      size = { ...size, [key]: value * PER_UNIT[unit] };
      preset.value = '';
    });
    return { input, el: h('label', { class: 'print-row' },
      h('span', { class: 'print-row-label' }, label),
      h('span', { class: 'print-row-controls' }, input)) };
  };
  const width = field('w', t('Width'));
  const height = field('h', t('Height'));

  const syncFields = () => {
    width.input.value = num(shown(size.w, unit), DECIMALS[unit]);
    height.input.value = num(shown(size.h, unit), DECIMALS[unit]);
    const match = SIZES.find(([, [w, h]]) => Math.abs(w - size.w) < 2 && Math.abs(h - size.h) < 2);
    preset.value = match ? match[0] : '';
  };
  syncFields();

  preset.addEventListener('change', () => {
    const found = SIZES.find(([name]) => name === preset.value);
    if (!found) return;
    size = { w: found[1][0], h: found[1][1] };
    syncFields();
  });
  unitSelect.addEventListener('change', () => {
    unit = unitSelect.value as Unit;
    syncFields();
  });

  const body = h('div', { class: 'resize-body' },
    range.el,
    h('label', { class: 'print-row' },
      h('span', { class: 'print-row-label' }, t('Page size')),
      h('span', { class: 'print-row-controls' }, preset)),
    width.el,
    height.el,
    h('label', { class: 'print-row' },
      h('span', { class: 'print-row-label' }, t('Unit')),
      h('span', { class: 'print-row-controls' }, unitSelect)),
    h('p', { class: 'field-hint' }, t('What is on the page is scaled to fit the new size.')));

  const answer = await modal({
    title: t('Resize pages'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Resize'), value: 'go', primary: true },
    ],
    dismissValue: 'cancel',
    validate: (value) => value !== 'go' || (chosen.length > 0 && size.w > 3 && size.h > 3),
  });
  if (answer !== 'go' || !chosen.length) return;

  const entries = chosen
    .map((index) => doc.pages[index]?.id)
    .filter((id): id is string => !!id)
    .map((pageId) => ({ pageId, width: Math.round(size.w * 100) / 100, height: Math.round(size.h * 100) / 100 }));
  doc.resizePages(entries);
  const name = SIZES.find(([, [w, h]]) => Math.abs(w - size.w) < 2 && Math.abs(h - size.h) < 2)?.[0]
    ?? `${num(Math.round(size.w))} × ${num(Math.round(size.h))} pt`;
  toast(t('{count, plural, one {Resized # page to {size}.} other {Resized # pages to {size}.}}', { count: entries.length, size: name }));
}
