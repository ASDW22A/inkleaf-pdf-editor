// SPDX-License-Identifier: GPL-3.0-or-later
// Form field inspector: every AcroForm field in the document, read-only.
// It does not edit values, flatten the form, or wire itself into the ribbon
// or menus: the caller hands it the document's bytes and a place to draw.
// XFA forms are not read here; their fields are not AcroForm fields.

import {
  PDFButton, PDFCheckBox, PDFDocument, PDFDropdown, PDFName, PDFOptionList,
  PDFRadioGroup, PDFSignature, PDFTextField, type PDFField,
} from 'pdf-lib';
import { t } from '../shared/i18n';

/** One form field, as the list shows it. */
export interface FieldRow {
  name: string;
  /** text, checkbox, radio, choice, signature, or button for a push button. */
  type: 'text' | 'checkbox' | 'radio' | 'choice' | 'signature' | 'button';
  /** The current value: text, the picked option, the picked options, or whether a box is ticked or a signature present. */
  value: string | string[] | boolean | null;
  readOnly: boolean;
  required: boolean;
}

export interface FieldInspectorOptions {
  /** The open document's bytes, as last saved or serialised by the caller. */
  bytes: Uint8Array;
  /** Where to draw the panel. Without one the rows are still read and returned. */
  container?: HTMLElement;
}

export interface FieldInspector {
  element: HTMLElement | null;
  rows: FieldRow[];
  close(): void;
}

const TYPE_LABELS: Record<FieldRow['type'], () => string> = {
  text: () => t('Text'),
  checkbox: () => t('Checkbox'),
  radio: () => t('Radio'),
  choice: () => t('Choice'),
  signature: () => t('Signature'),
  button: () => t('Button'),
};

function rowOf(field: PDFField): FieldRow {
  const base = {
    name: field.getName(),
    readOnly: field.isReadOnly(),
    required: field.isRequired(),
  };
  if (field instanceof PDFTextField) return { ...base, type: 'text', value: field.getText() ?? null };
  if (field instanceof PDFCheckBox) return { ...base, type: 'checkbox', value: field.isChecked() };
  if (field instanceof PDFRadioGroup) return { ...base, type: 'radio', value: field.getSelected() ?? null };
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    return { ...base, type: 'choice', value: field.getSelected() };
  }
  if (field instanceof PDFSignature) {
    // pdf-lib has no "is it signed"; a signature value dictionary in /V is.
    const signed = field.acroField.dict.lookup(PDFName.of('V')) !== undefined;
    return { ...base, type: 'signature', value: signed };
  }
  if (field instanceof PDFButton) return { ...base, type: 'button', value: null };
  return { ...base, type: 'text', value: null };
}

function valueText(row: FieldRow): string {
  if (row.value === null || (Array.isArray(row.value) && !row.value.length)) return t('Empty');
  if (typeof row.value === 'boolean') {
    if (row.type === 'signature') return row.value ? t('Signed') : t('Not signed');
    return row.value ? t('Yes') : t('No');
  }
  return Array.isArray(row.value) ? row.value.join(', ') : row.value;
}

/** Opens the form field inspector. The one entry point; nothing else here is wired up. */
export async function openFieldInspector(options: FieldInspectorOptions): Promise<FieldInspector> {
  const doc = await PDFDocument.load(options.bytes, { ignoreEncryption: true, updateMetadata: false });
  const rows = doc.getForm().getFields().map(rowOf);

  let element: HTMLElement | null = null;
  if (options.container) {
    const owner = options.container.ownerDocument;
    const make = (tag: string, className: string, text?: string) => {
      const el = owner.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    element = make('section', 'field-inspector');
    element.setAttribute('aria-label', t('Form fields'));
    const head = make('div', 'field-inspector-head');
    head.append(make('h2', 'field-inspector-title', t('Form fields')));
    head.append(make('span', 'field-inspector-count',
      t('{count, plural, one {# field} other {# fields}}', { count: rows.length })));
    element.append(head);

    const list = make('div', 'field-inspector-list');
    if (!rows.length) {
      list.append(make('p', 'field-inspector-empty', t('No form fields in this document.')));
    }
    for (const row of rows) {
      const item = make('div', 'field-inspector-row');
      const name = make('span', 'field-inspector-name', row.name);
      name.setAttribute('dir', 'auto');
      const meta = make('span', 'field-inspector-meta', [
        TYPE_LABELS[row.type](),
        ...(row.readOnly ? [t('Read-only')] : []),
        ...(row.required ? [t('Required')] : []),
      ].join(' · '));
      const value = make('span', 'field-inspector-value', valueText(row));
      value.setAttribute('dir', 'auto');
      item.append(name, meta, value);
      list.append(item);
    }
    element.append(list);
    options.container.append(element);
  }

  return {
    element,
    rows,
    close() {
      element?.remove();
      element = null;
    },
  };
}
