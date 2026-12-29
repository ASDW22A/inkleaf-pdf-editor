// SPDX-License-Identifier: GPL-3.0-or-later
// Writing a file when the writer refuses.
//
// Some text cannot be written as letters: a script whose font is not on this
// computer, or text the standard PDF fonts cannot encode. The writer stops
// rather than put words on the page that no other program can find, and the
// person is asked what to do. That question has to be asked on every road that
// makes a file - save, share, send to a phone, copy pages, PDF/A, flatten,
// sign, extract, combine - because a road that asks nothing writes nothing and
// says nothing, which is the worst of the three.
//
// Every caller here gets the same words and the same two answers, so the
// question reads the same wherever it comes from.

import { t } from '../shared/i18n';
import type { EditorDoc } from './document';
import type { ExportOptions, ExportResult } from './exporter';
import { modal } from './ui';

/**
 * Asks whether to write text that would land as shapes. True means write it
 * anyway; false means wait and keep everything as it is.
 */
async function askToWriteShapes(): Promise<boolean> {
  const choice = await modal({
    title: t('Some text will not be searchable'),
    body: t('Part of this text would be saved as shapes, so no other program could read or search its words. That happens when the font it needs is not on this computer, or when the text cannot be written as letters. Save anyway, or wait and save again.'),
    buttons: [
      { label: t('Save Anyway'), value: 'anyway' },
      { label: t('Wait and Save Later'), value: 'cancel', primary: true },
    ],
  });
  return choice === 'anyway';
}

/**
 * One file from a document, asking the way forward when the writer refuses.
 * Null means the person chose to wait: the caller stops where it is, and
 * nothing has been written.
 */
export async function exportWithOverride(doc: EditorDoc, pageIds?: string[], options: ExportOptions = {}): Promise<ExportResult | null> {
  const { exportPdf, MissingFaceError, UnreadableTextError } = await import('./exporter');
  let opts = options;
  for (;;) {
    try {
      return await exportPdf(doc, pageIds, opts);
    } catch (err) {
      if (!(err instanceof MissingFaceError) && !(err instanceof UnreadableTextError)) throw err;
      if (!(await askToWriteShapes())) return null;
      opts = { ...opts, allowUnsearchableText: true };
    }
  }
}

/**
 * Several files from one document (Split), with the same question. Null means
 * the person chose to wait.
 */
export async function exportBatchWithOverride(doc: EditorDoc, groups: (string[] | null)[], options: ExportOptions = {}): Promise<ExportResult[] | null> {
  const { exportBatch, MissingFaceError, UnreadableTextError } = await import('./exporter');
  let opts = options;
  for (;;) {
    try {
      return await exportBatch(doc, groups, opts);
    } catch (err) {
      if (!(err instanceof MissingFaceError) && !(err instanceof UnreadableTextError)) throw err;
      if (!(await askToWriteShapes())) return null;
      opts = { ...opts, allowUnsearchableText: true };
    }
  }
}
