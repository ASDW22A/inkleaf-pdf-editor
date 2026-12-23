// SPDX-License-Identifier: GPL-3.0-or-later
// Attachments: the files a PDF carries inside itself, in its catalog's own
// name tree. The window lists what the file already has, takes more, saves a
// copy of one out, and takes one away. What it changes is the document's own
// attachment list, so it is one undo step and the file only really carries the
// change once the PDF is saved.
//
// Nothing here is read from the window: the list is what pdf.js read out of the
// file when it was opened (document.ts, attachmentsIn), and the exporter writes
// it back into the name tree. A file that is only listed in this window and not
// written into the PDF would be an attachment that disappears on save.

import { t } from '../shared/i18n';
import { h, icon, modal, toast } from './ui';
import type { EditorDoc } from './document';
import type { Attachment } from './types';

function sizeOf(bytes: number): string {
  if (bytes < 1024) return t('{count} bytes', { count: bytes });
  if (bytes < 1024 * 1024) return t('{count} KB', { count: Math.max(1, Math.round(bytes / 1024)) });
  return t('{count} MB', { count: (bytes / 1024 / 1024).toFixed(1) });
}

/**
 * The Attachments window. The list is a copy that only becomes the document's
 * when its own button is pressed, so Cancel leaves the PDF as it was - and so
 * the whole visit is one undo step.
 */
export async function attachmentsDialog(doc: EditorDoc): Promise<void> {
  let list: Attachment[] = [...doc.attachments];
  const rows = h('ul', { class: 'attach-list', role: 'list' });
  const empty = h('p', { class: 'attach-empty' }, t('Nothing is attached to this PDF yet. A file attached here is carried inside the PDF, so it goes wherever the PDF goes.'));
  const count = h('p', { class: 'field-hint' });
  const add = h('button', { class: 'file-choose', type: 'button' }, icon('paperclip'), h('span', {}, t('Attach a file…')));

  const row = (file: Attachment, at: number): HTMLElement => {
    const save = h('button', { class: 'attach-act', type: 'button', title: t('Save a copy…'), 'aria-label': t('Save a copy of {name}', { name: file.name }) },
      icon('download'), h('span', {}, t('Save a copy…')));
    save.addEventListener('click', async () => {
      const saved = await window.inkleaf.saveAs(file.data, file.name);
      if (saved) toast(t('Saved a copy of “{name}”.', { name: file.name }), 'success');
    });
    const remove = h('button', { class: 'attach-act', type: 'button', title: t('Remove'), 'aria-label': t('Remove {name}', { name: file.name }) },
      icon('trash-2'), h('span', {}, t('Remove')));
    remove.addEventListener('click', () => {
      list = list.filter((_, i) => i !== at);
      draw();
    });
    return h('li', { class: 'attach-row' },
      h('span', { class: 'attach-icon' }, icon('file-text')),
      h('span', { class: 'attach-what' },
        h('strong', { class: 'attach-name' }, file.name),
        h('span', { class: 'attach-size' }, sizeOf(file.data.length))),
      h('span', { class: 'attach-actions' }, save, remove));
  };

  const draw = () => {
    rows.replaceChildren(...list.map((file, i) => row(file, i)));
    empty.hidden = list.length > 0;
    count.textContent = list.length
      ? t('{count, plural, one {# file is attached.} other {# files are attached.}}', { count: list.length })
      : '';
  };
  draw();

  const addFiles = (files: { name: string; data: Uint8Array }[]) => {
    let refused = 0;
    for (const file of files) {
      // one name, one file: the name is the key a reader finds it by
      if (list.some((f) => f.name === file.name)) {
        refused++;
        continue;
      }
      list = [...list, { name: file.name, data: file.data }];
    }
    if (refused) toast(t('{count, plural, one {# file was already attached under that name, so it was not added.} other {# files were already attached under those names, so they were not added.}}', { count: refused }), 'error', 7000);
    draw();
  };

  add.addEventListener('click', async () => {
    addFiles(await window.inkleaf.pickFiles(t('Choose a file to attach')));
  });

  const body = h('div', { class: 'attach-body' },
    h('div', { class: 'attach-head' }, count, add),
    empty,
    rows);
  // a file dropped on the window is attached the way a picked one is
  body.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    body.classList.add('dropping');
  });
  body.addEventListener('dragleave', () => body.classList.remove('dropping'));
  body.addEventListener('drop', (e) => {
    e.preventDefault();
    // the file is this window's, not the page's: the page would insert it
    e.stopPropagation();
    body.classList.remove('dropping');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    void Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))).then(addFiles);
  });

  const before = doc.attachments.map((f) => f.name).join('\n');
  const answer = await modal({
    title: t('Attachments'),
    body,
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('OK'), value: 'go', primary: true },
    ],
    dismissValue: 'cancel',
    size: 'md',
  });
  if (answer !== 'go') return;
  doc.setAttachments(list);
  // the list is what the document has now, unless it already had exactly this
  if (doc.attachments.map((f) => f.name).join('\n') === before) return;
  toast(list.length
    ? t('This PDF now carries {count, plural, one {# attached file} other {# attached files}}. Save it to keep them.', { count: list.length })
    : t('No files are attached to this PDF now. Save it to keep it that way.'), 'success', 6000);
}
