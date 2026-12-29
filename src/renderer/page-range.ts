// SPDX-License-Identifier: GPL-3.0-or-later
// The page-range control every page-marking window puts in its own window:
// the page on screen, a typed range, every page, odd or even pages only, and
// the reverse order. It says which pages the choice means and explains itself
// when the document makes a choice meaningless (nothing open, a range past the
// last page, a range that comes to nothing).
//
//   const pages = pageRange({ pageCount: doc.pages.length, current: 3, onChange: (v) => … });
//   body.append(pages.el);
//   pages.value().pages   // zero-based, in the order to use them
//
// The window owns the wording of its own summary line; everything else (the
// syntax, the digits, the direction, the disabling) is the same everywhere.

import { t } from '../shared/i18n';
import {
  chosenSentence, describePages, problemText, resolvePageRange, tidyRangeText,
  type PageRangeChoice, type PageRangeMode, type PageRangeProblem, type PageRangeValue,
} from '../shared/page-range';
import { h, richText } from './ui';

export interface PageRangeOptions {
  /** How many pages the open document has; 0 when none is open. */
  pageCount?: number;
  /** The page on screen, zero-based, or null when there is none. */
  current?: number | null;
  /** The starting choice. */
  value?: Partial<PageRangeChoice>;
  /** Called after every change, with the pages the choice now means. */
  onChange?: (value: PageRangeValue) => void;
  /** The group's title. "Pages" unless a window says otherwise. */
  legend?: string;
  /** What the page on screen is called in this window. */
  currentLabel?: string;
  /** The line under the control; the default is "12 pages chosen." */
  summary?: (value: PageRangeValue) => string;
  /** A unique prefix for the radios' names and ids, so two controls on one page stay apart. */
  idPrefix?: string;
  /** An extra class on the range field, for a window's own tests and styling. */
  inputClass?: string;
  /** Leaves out the "Sample: 1,5-9,12" line. */
  noSample?: boolean;
  /** The pages picked in the document, zero-based. More than one offers "Selected pages". */
  selected?: number[];
}

export interface PageRangeControl {
  /** The group to put in the window. */
  el: HTMLFieldSetElement;
  /** The choice and the pages it means, resolved against the document as it is now. */
  value(): PageRangeValue;
  /** The document changed: pages added, removed, or another page on screen. */
  setState(state: { pageCount?: number; current?: number | null }): void;
  /** Set the choice from the window (a page clicked in a preview, a remembered setting). */
  setValue(value: Partial<PageRangeChoice>): void;
  /** Why the choice means no pages, in the interface language; empty when it is usable. */
  problems(): string[];
  /** Re-render after the document or the language changed. */
  refresh(): void;
  /** Take the field's text as it stands, in the app's digits, and say what it comes to. */
  commit(): PageRangeValue;
  focus(): void;
}

let counter = 0;

export function pageRange(options: PageRangeOptions = {}): PageRangeControl {
  const id = options.idPrefix ?? `page-range-${++counter}`;
  let pageCount = Math.max(0, options.pageCount ?? 0);
  let current = options.current ?? null;
  const choice: PageRangeChoice = { mode: 'all', text: '', subset: 'all', reverse: false, ...options.value };

  const radioName = `${id}-mode`;
  const fieldId = `${id}-text`;
  const hintId = `${id}-hint`;
  const summaryId = `${id}-summary`;
  const errorId = `${id}-error`;

  const radio = (mode: PageRangeMode) =>
    h('input', { type: 'radio', name: radioName, value: mode }) as HTMLInputElement;
  const currentRadio = radio('current');
  const rangeRadio = radio('range');
  const allRadio = radio('all');
  const selectedRadio = radio('selected');
  const selected = options.selected ?? [];

  const currentText = h('span', { class: 'page-range-label' });
  const allText = h('span', { class: 'page-range-label' });
  const selectedText = h('span', { class: 'page-range-label' });
  const currentWhy = h('span', { class: 'page-range-why', hidden: true });

  // The typed range: its own left-to-right run, so the digits and the dash keep
  // their order inside an Arabic window, and the caret behaves.
  const field = h('input', {
    id: fieldId,
    class: `field-input page-range-field${options.inputClass ? ` ${options.inputClass}` : ''}`,
    type: 'text',
    dir: 'ltr',
    spellcheck: 'false',
    autocomplete: 'off',
    inputmode: 'numeric',
    'aria-describedby': `${hintId} ${errorId}`,
  }) as HTMLInputElement;

  // each example is its own line, label first and numbers in one left-to-right
  // run: mixed into one RTL line, "5-" reads as "-5" and the examples swap ends
  const sample = h('div', { class: 'field-hint page-range-sample', id: hintId, hidden: options.noSample },
    h('p', {}, h('span', {}, t('Sample:')), ' ', h('span', { dir: 'ltr', class: 'ltr-run' }, '1,5-9,12')),
    h('p', {}, h('span', {}, t('open ends:')), ' ', h('span', { dir: 'ltr', class: 'ltr-run' }, '5-, -3')));

  const subset = h('select', { class: 'field-input page-range-subset', 'aria-label': t('Which pages') },
    new Option(t('All pages in the range'), 'all'),
    new Option(t('Odd pages only'), 'odd'),
    new Option(t('Even pages only'), 'even')) as HTMLSelectElement;

  const reverse = h('input', { type: 'checkbox', class: 'page-range-reverse' }) as HTMLInputElement;

  const summary = h('p', { class: 'page-range-summary', id: summaryId, role: 'status', 'aria-live': 'polite' });
  const error = h('p', { class: 'field-error page-range-error', id: errorId, role: 'alert' });

  const el = h('fieldset', { class: 'page-range', 'aria-describedby': summaryId },
    h('legend', { class: 'page-range-legend' }, options.legend ?? t('Pages')),
    h('label', { class: 'page-range-choice' }, currentRadio, currentText, currentWhy),
    h('label', { class: 'page-range-choice' }, allRadio, allText),
    // the pages picked in the document, offered only when there is more than one
    ...(selected.length > 1 ? [h('label', { class: 'page-range-choice' }, selectedRadio, selectedText)] : []),
    h('label', { class: 'page-range-choice' }, rangeRadio, h('span', { class: 'page-range-label' }, t('Pages:'))),
    h('div', { class: 'page-range-field-row' }, field),
    sample,
    h('label', { class: 'page-range-row' }, h('span', {}, t('Which pages')), subset),
    h('label', { class: 'page-range-check' }, reverse, h('span', {}, t('Reverse order'))),
    summary,
    error);

  /** The choice as the controls show it: the window's radios, field, select and box. */
  const read = () => {
    const picked = (el.querySelector<HTMLInputElement>(`input[name="${radioName}"]:checked`))?.value as PageRangeMode | undefined;
    if (picked) choice.mode = picked;
    choice.text = field.value;
    choice.subset = subset.value as PageRangeChoice['subset'];
    choice.reverse = reverse.checked;
  };

  /** The choice and the pages it means. */
  const resolved = (): PageRangeValue => {
    const r = resolvePageRange(choice, pageCount, current, selected);
    return { ...choice, pages: r.pages, count: r.pages.length, problem: r.problem };
  };

  const showProblem = (problem: PageRangeProblem | null) => {
    error.hidden = !problem;
    error.replaceChildren();
    if (!problem) return;
    const sentence = problemText(problem);
    const nodes = problem.kind === 'unreadable'
      ? richText(sentence, { part: h('span', { dir: 'ltr', class: 'ltr-run' }, problem.part) })
      : [sentence];
    error.append(...nodes);
    // an empty field or no document is not a mistake, just something to say
    const soft = problem.kind === 'empty' || problem.kind === 'no-document' || problem.kind === 'no-current';
    error.classList.toggle('page-range-note', soft);
    field.setAttribute('aria-invalid', problem.kind === 'unreadable' || problem.kind === 'past-end' || problem.kind === 'below-one' ? 'true' : 'false');
  };

  /** Draws the controls from the choice: which are on, which are disabled, and what it comes to. */
  const refresh = () => {
    const empty = pageCount < 1;
    const noCurrent = empty || current === null || current === undefined || current < 0 || current >= pageCount;

    currentText.textContent = current != null && !empty ? t('Current page ({n})', { n: current + 1 }) : t('Current page');
    allText.textContent = empty ? t('All pages') : t('All pages ({n})', { n: pageCount });
    selectedText.textContent = t('Selected pages ({count})', { count: selected.length });
    // a page on screen that isn't there any more cannot be chosen
    if (noCurrent && choice.mode === 'current') choice.mode = 'all';
    currentWhy.hidden = !noCurrent;
    currentWhy.textContent = empty || !noCurrent ? '' : t('No page is on screen.');
    (choice.mode === 'current' ? currentRadio
      : choice.mode === 'range' ? rangeRadio
        : choice.mode === 'selected' && selected.length > 1 ? selectedRadio : allRadio).checked = true;
    // a selection that is gone cannot stay chosen
    if (choice.mode === 'selected' && selected.length < 2) choice.mode = 'all';
    subset.value = choice.subset;
    reverse.checked = choice.reverse;

    for (const input of [currentRadio, rangeRadio, allRadio, selectedRadio]) input.disabled = empty;
    currentRadio.disabled = noCurrent;
    // The field is not taken out of reach while another choice is on: a person
    // who puts the cursor in it and types is choosing the pages, and a disabled
    // box cannot take that cursor. It is dimmed instead, and typing in it turns
    // the choice over.
    field.disabled = empty;
    field.setAttribute('aria-disabled', String(empty || choice.mode !== 'range'));
    field.classList.toggle('page-range-field-idle', !empty && choice.mode !== 'range');
    // the subset sorts a range of pages, so it means nothing for the page on screen
    subset.disabled = empty || choice.mode === 'current';
    reverse.disabled = empty;

    const value = resolved();
    summary.textContent = options.summary ? options.summary(value) : chosenSentence(value.count);
    summary.classList.toggle('is-empty', value.count === 0);
    // which pages those are, as their own left-to-right run; "all" needs no list
    if (value.count && value.count < pageCount) {
      summary.append(' ', h('span', { dir: 'ltr', class: 'ltr-run page-range-list' }, describePages(value.pages)));
    }
    showProblem(value.problem);
    return value;
  };

  const changed = () => {
    read();
    options.onChange?.(refresh());
  };

  for (const input of [currentRadio, rangeRadio, allRadio, selectedRadio]) input.addEventListener('change', changed);
  field.addEventListener('input', () => {
    // typing in the field is choosing the range
    rangeRadio.checked = true;
    changed();
  });
  // Typing in the field is choosing the range (see the input handler above);
  // merely arriving in it is not, so a window can put the cursor there without
  // turning "All pages" into an empty range.
  // what he typed is kept while he is in the field; when he leaves it the
  // digits become the app's own, so the field and the count agree on sight
  field.addEventListener('blur', () => {
    const tidy = tidyRangeText(field.value);
    if (tidy === field.value) return;
    field.value = tidy;
    changed();
  });
  subset.addEventListener('change', changed);
  reverse.addEventListener('change', changed);

  refresh();

  return {
    el,
    value: () => resolved(),
    setState(state) {
      if (state.pageCount !== undefined) pageCount = Math.max(0, state.pageCount);
      if (state.current !== undefined) current = state.current;
      refresh();
    },
    setValue(value) {
      Object.assign(choice, value);
      if (value.text !== undefined) field.value = value.text;
      options.onChange?.(refresh());
    },
    problems() {
      const { problem } = resolved();
      return problem ? [problemText(problem).replace('{part}', problem.kind === 'unreadable' ? problem.part : '')] : [];
    },
    refresh,
    commit() {
      const tidy = tidyRangeText(field.value);
      if (tidy !== field.value) {
        field.value = tidy;
        read();
        options.onChange?.(refresh());
      }
      return resolved();
    },
    focus: () => field.focus(),
  };
}
