// SPDX-License-Identifier: GPL-3.0-or-later
// The builder: a folder, a name, a list of steps, and Save or Run.
//
// Each step is captured by opening the window the single-file command opens
// today, against a scratch page rather than the open document, and keeping what
// that window set. So there is one set of defaults and one code path, and a
// step behaves the same in a run as it does by hand. The builder reopens after
// each step is captured, because the app has one modal at a time.

import type { EditorDoc } from './document';
import type { Macro, MacroStep, StepKind } from './macros';
import { addStep, canAddStep, DOCUMENT_STEPS, FINISH_STEPS, OUTPUT_STEPS, parseMacro } from './macros';
import { h, modal } from './ui';
import { t } from '../shared/i18n';
import { logCaught } from './debug-log';

export interface BuilderResult {
  macro: Macro;
  folder: string;
  run: boolean;
}

const LABELS: Record<StepKind, string> = {
  numbers: 'Page numbers…',
  hf: 'Header and footer…',
  watermark: 'Watermark…',
  background: 'Background…',
  crop: 'Crop margins…',
  rotate: 'Rotate…',
  compress: 'Compress…',
  prepare: 'Prepare to send…',
  word: 'Convert to Word',
  html: 'Convert to HTML',
  markdown: 'Convert to Markdown',
};

const SHORT: Record<StepKind, string> = {
  numbers: 'Page numbers',
  hf: 'Header and footer',
  watermark: 'Watermark',
  background: 'Background',
  crop: 'Crop margins',
  rotate: 'Rotate',
  compress: 'Compress',
  prepare: 'Prepare to send',
  word: 'Convert to Word',
  html: 'Convert to HTML',
  markdown: 'Convert to Markdown',
};

/**
 * Opens the window a step's settings are captured in, and returns the step, or
 * null when the person cancelled it. The scratch page is blank A4, so the
 * window shows the same preview it would with no document open.
 */
async function captureStep(kind: StepKind, scratch: () => Promise<EditorDoc>, host: Parameters<typeof import('./tools').compressDialog>[1]): Promise<MacroStep | null> {
  const doc = await scratch();
  const settings: Record<string, unknown> = {};
  if (kind === 'numbers' || kind === 'hf' || kind === 'watermark' || kind === 'background') {
    if (kind === 'numbers') {
      // the window the page-numbers command opens, run against a scratch page
      const { decorDialog } = await import('./tools');
      const before = doc.decor.numbers;
      await decorDialog(doc);
      if (doc.decor.numbers === before) return null;
      settings.numbers = doc.decor.numbers;
    } else if (kind === 'hf') {
      const { headerFooterDialog } = await import('./header-footer');
      const before = doc.decor.hf;
      await headerFooterDialog(doc);
      if (doc.decor.hf === before) return null;
      settings.hf = doc.decor.hf;
      settings.header = doc.decor.header;
      settings.footer = doc.decor.footer;
    } else {
      const { watermarkDialog } = await import('./watermark');
      const before = kind === 'watermark' ? doc.decor.watermark : doc.decor.background;
      await watermarkDialog(doc, kind === 'watermark' ? 'watermark' : 'background');
      const after = kind === 'watermark' ? doc.decor.watermark : doc.decor.background;
      if (after === before) return null;
      settings[kind] = after;
    }
    return { kind, settings };
  }
  if (kind === 'crop') {
    const input = h('input', { type: 'number', value: '0', min: '0', max: '200', class: 'field' }) as HTMLInputElement;
    const go = await modal({
      title: t('Crop margins'),
      body: h('div', {}, h('p', { class: 'modal-text' }, t('The same margin off each edge of every page.')), input),
      buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Use it'), value: 'ok', primary: true }],
    });
    if (go !== 'ok') return null;
    return { kind, settings: { margin: Number(input.value) || 0 } };
  }
  if (kind === 'rotate') {
    const select = h('select', { class: 'field' },
      h('option', { value: '90' }, t('90° right')),
      h('option', { value: '180' }, t('180°')),
      h('option', { value: '270' }, t('90° left'))) as HTMLSelectElement;
    const go = await modal({
      title: t('Rotate'),
      body: h('div', {}, h('p', { class: 'modal-text' }, t('Every page of every file.')), select),
      buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Use it'), value: 'ok', primary: true }],
    });
    if (go !== 'ok') return null;
    return { kind, settings: { angle: Number(select.value) } };
  }
  if (kind === 'compress') {
    const { compressDialog } = await import('./tools');
    const level = await compressDialog(doc, host, { capture: true });
    if (!level) return null;
    return { kind, settings: { level } };
  }
  if (kind === 'prepare') {
    const { prepareToSendDialog } = await import('./prepare-to-send');
    const choice = await prepareToSendDialog(doc, host, { capture: true });
    if (!choice) return null;
    return { kind, settings: { keepFormFillable: choice } };
  }
  // a conversion carries no settings: it is the last step, and it changes the file's type
  return { kind, settings: {} };
}

/**
 * The builder. Returns the macro to run or save, or null when the person
 * closed it. `scratch` hands out a fresh blank document for a step window.
 */
export async function macroBuilderDialog(
  scratch: () => Promise<EditorDoc>,
  host: Parameters<typeof import('./tools').compressDialog>[1],
  existing?: { macro: Macro; folder: string },
): Promise<BuilderResult | null> {
  // A macro that was saved is a macro that can be opened again: the list is
  // read once, and the window offers it above the fields.
  const saved = await window.inkleaf.listMacros().catch((err) => { logCaught('macros-dialog.ts macroBuilderDialog', err); return []; });
  let macro: Macro = existing?.macro ?? { id: `macro-${Date.now().toString(36)}`, name: '', steps: [] };
  let folder = existing?.folder ?? '';
  let fileCount = 0;
  let complaint = '';

  for (;;) {
    const nameInput = h('input', { type: 'text', class: 'field', value: macro.name, placeholder: t('Compress and number') }) as HTMLInputElement;
    const folderLine = h('p', { class: 'field-hint' }, folder ? t('{count} files', { count: fileCount }) : t('No folder chosen'));

    let savedPick: HTMLSelectElement | null = null;
    const stepRow = (step: MacroStep, index: number) => h('div', { class: 'macro-step' },
      h('span', { class: 'macro-step-name' }, t(SHORT[step.kind])),
      h('button', {
        class: 'btn btn-small',
        onclick: (e: Event) => {
          e.preventDefault();
          macro = { ...macro, steps: macro.steps.filter((_, i) => i !== index) };
          (e.target as HTMLElement).closest('.modal')?.dispatchEvent(new CustomEvent('rebuild'));
        },
      }, '×'));

    const addButtons = (kinds: StepKind[]) => kinds.map((kind) => h('button', {
      class: 'btn btn-small',
      onclick: (e: Event) => {
        e.preventDefault();
        (e.target as HTMLElement).closest('.modal')?.dispatchEvent(new CustomEvent('add', { detail: kind }));
      },
    }, t(LABELS[kind])));

    const body = h('div', { class: 'macro-builder' },
      saved.length ? h('div', { class: 'macro-saved' },
        h('label', { class: 'field-label' }, t('Saved macros')),
        h('div', { class: 'macro-folder' },
          (() => {
            const pick = h('select', { class: 'field-input macro-saved-pick', 'aria-label': t('Saved macros') },
              ...saved.map((one) => new Option(one.name, one.file))) as HTMLSelectElement;
            savedPick = pick;
            return pick;
          })(),
          h('button', {
            class: 'btn btn-small',
            onclick: (e: Event) => {
              e.preventDefault();
              (e.target as HTMLElement).closest('.modal')?.dispatchEvent(new CustomEvent('open'));
            },
          }, t('Open')))) : null,
      h('label', { class: 'field-label' }, t('Name')),
      nameInput,
      h('label', { class: 'field-label' }, t('Folder')),
      h('div', { class: 'macro-folder' },
        h('button', {
          class: 'btn btn-small',
          onclick: async (e: Event) => {
            e.preventDefault();
            const picked = await window.inkleaf.pickMacroFolder();
            if (picked) {
              folder = picked.folder;
              fileCount = picked.files.length;
              (e.target as HTMLElement).closest('.modal')?.dispatchEvent(new CustomEvent('rebuild'));
            }
          },
        }, folder ? t('Choose another folder…') : t('Choose a folder…')),
        folderLine),
      folder ? h('p', { class: 'field-hint' }, folder) : null,
      h('div', { class: 'field-label' }, t('Change the document')),
      h('div', { class: 'macro-add' }, ...addButtons(DOCUMENT_STEPS)),
      h('div', { class: 'field-label' }, t('Finish the file')),
      h('div', { class: 'macro-add' }, ...addButtons([...FINISH_STEPS, ...OUTPUT_STEPS])),
      macro.steps.length
        ? h('div', { class: 'macro-steps' }, ...macro.steps.map(stepRow))
        : h('p', { class: 'field-hint' }, t('No steps yet.')),
      complaint ? h('p', { class: 'field-hint warn' }, complaint) : null,
    );

    const answer = await new Promise<string>((resolve) => {
      const close = (value: string) => resolve(value);
      void modal({
        title: t('Run a macro'),
        body,
        buttons: [
          { label: t('Cancel'), value: 'cancel' },
          { label: t('Save'), value: 'save' },
          { label: t('Run'), value: 'run', primary: true },
        ],
        onOpen: (closeModal) => {
          const root = body.closest('.modal') as HTMLElement | null;
          root?.addEventListener('rebuild', () => closeModal('rebuild'));
          root?.addEventListener('add', ((e: CustomEvent) => closeModal(`add:${e.detail}`)) as EventListener);
          root?.addEventListener('open', () => closeModal('open'));
        },
        validate: (value) => {
          // whatever the person typed is kept before anything else happens: the
          // window is rebuilt after every step, and a name that lived only in
          // the field would be gone by the time Save was pressed
          macro = { ...macro, name: nameInput.value.trim() };
          // only Save and Run need a name and a step: adding one is how the
          // person gets there, so it must never be refused by the check
          if (value !== 'save' && value !== 'run') return true;
          if (!macro.name) { complaint = t('Give the macro a name.'); return false; }
          if (!macro.steps.length) { complaint = t('Add at least one step.'); return false; }
          return true;
        },
      }).then(close);
    });

    if (answer === 'cancel') return null;
    if (answer === 'rebuild') continue;
    if (answer === 'open') {
      const file = savedPick?.value;
      if (file) {
        const text = await window.inkleaf.readMacro(file).catch((err) => { logCaught('macros-dialog.ts macroBuilderDialog', err); return null; });
        const read = text ? parseMacro(text) : { error: t('That macro could not be read.') };
        if ('error' in read) complaint = t(read.error);
        else { macro = read.macro; complaint = ''; }
      }
      continue;
    }
    if (answer.startsWith('add:')) {
      const kind = answer.slice(4) as StepKind;
      const allowed = canAddStep(macro, { kind, settings: {} });
      if (!allowed.ok) { complaint = t(allowed.why); continue; }
      const step = await captureStep(kind, scratch, host);
      if (step) {
        const added = addStep(macro, step);
        if (added.refused) complaint = t(added.refused.why);
        else { macro = added.macro; complaint = ''; }
      }
      continue;
    }
    if (answer === 'save' || answer === 'run') {
      if (!folder) { complaint = t('Choose a folder first.'); continue; }
      return { macro, folder, run: answer === 'run' };
    }
  }
}
