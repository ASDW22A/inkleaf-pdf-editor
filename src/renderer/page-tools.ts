// SPDX-License-Identifier: GPL-3.0-or-later
import { t } from '../shared/i18n';
import { core } from './core';
import { mightBeEncrypted } from './pdf';
import type { EditorDoc, Protection } from './document';
import type { PageRef } from './types';
import type { ExportOptions, ExportResult } from './exporter';
import { h, icon, modal, promptDialog, toast } from './ui';
import { exportBatchWithOverride, exportWithOverride } from './export-anyway';
import { asShareCode, isDeviceLocked, openDeviceLocked } from './secure-share';
import { qrFromPicture, scanQr } from './qr';

// The PDF writer is loaded the first time it's needed, not at start-up.
async function exportPdf(doc: EditorDoc, pageIds?: string[], options?: ExportOptions): Promise<ExportResult> {
  const { exportPdf } = await import('./exporter');
  return exportPdf(doc, pageIds, options);
}

/**
 * Parses "1-3, 5, 8-" into zero-based page indices (in the order written).
 * Returns an error message instead when the text doesn't make sense.
 */
export function parseRanges(text: string, pageCount: number): number[][] | string {
  const groups: number[][] = [];
  for (const raw of text.split(/[,;]/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = part.match(/^(\d+)?\s*(?:(-|–|to)\s*(\d+)?)?$/i);
    if (!m || (!m[1] && !m[3])) return t('“{part}” isn’t a page or range.', { part });
    const start = m[1] ? Number(m[1]) : 1;
    const end = m[2] ? (m[3] ? Number(m[3]) : pageCount) : start;
    if (start < 1 || end < 1 || start > pageCount || end > pageCount) {
      return t('{count, plural, one {This document has # page.} other {This document has # pages.}}', { count: pageCount });
    }
    const step = start <= end ? 1 : -1;
    const group: number[] = [];
    for (let p = start; p !== end + step; p += step) group.push(p - 1);
    groups.push(group);
  }
  return groups.length ? groups : t('Enter at least one page.');
}

/**
 * Turns [0,1,2,4] into "1-3, 5". With `pad`, each page number is written to
 * that many digits: "001-003, 005".
 */
export function describePages(indices: number[], pad = 0): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const num = (n: number) => String(n).padStart(pad, '0');
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? num(sorted[i] + 1) : `${num(sorted[i] + 1)}-${num(sorted[j] + 1)}`);
    i = j;
  }
  return parts.join(', ');
}

export function baseName(name: string) {
  return name.replace(/\.pdf$/i, '');
}

/** Builds a one-page blank PDF at the given size (points). */
export async function blankPdf(width: number, height: number, pages = 1): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([width, height]);
  return doc.save();
}

/**
 * The restrictions a protected PDF was saved with, read out of its own bytes:
 * the /P bits of its encryption dictionary. That dictionary is gone once the
 * file is decrypted, and the core reads the raw bytes the same way to tell a
 * protected file apart (looks_encrypted), so this does too. When it can't be
 * found the copy keeps what Protect offers by default - printing and copying
 * allowed, changes not - which is the usual "you may look, not change" file.
 */
function permissionsOf(bytes: Uint8Array): Omit<Protection, 'userPassword'> {
  const fallback = { allowPrint: true, allowCopy: true, allowEdit: false };
  const p = permissionBits(bytes);
  if (p === null) return fallback;
  // PDF 32000-1, table 22: bit 3 printing, bit 4 changing the contents,
  // bit 5 copying text and pictures
  return { allowPrint: (p & 4) !== 0, allowCopy: (p & 16) !== 0, allowEdit: (p & 8) !== 0 };
}

/** The /P integer of a PDF's encryption dictionary, or null when it can't be read. */
function permissionBits(bytes: Uint8Array): number | null {
  // the trailer, or an xref stream's own dictionary, is the last thing in the
  // file, so the reference to the encryption dictionary is looked for there
  const at = findBytes(bytes, '/Encrypt', Math.max(0, bytes.length - 65536));
  if (at < 0) return null;
  const head = ascii(bytes, at + 8, 120);
  // an encryption dictionary written in place, rather than as its own object
  if (/^\s*<</.test(head)) {
    const inline = /\/P\s+(-?\d+)/.exec(head);
    return inline ? Number(inline[1]) : null;
  }
  const ref = /^\s*(\d+)\s+(\d+)\s+R/.exec(head);
  if (!ref) return null;
  const obj = findBytes(bytes, `${ref[1]} ${ref[2]} obj`, 0);
  if (obj < 0) return null;
  const dict = /\/P\s+(-?\d+)/.exec(ascii(bytes, obj, 8192));
  return dict ? Number(dict[1]) : null;
}

/** Where `needle` (plain ASCII) first appears in `bytes`, or -1. */
function findBytes(bytes: Uint8Array, needle: string, from: number): number {
  const first = needle.charCodeAt(0);
  for (let i = Math.max(0, from); i <= bytes.length - needle.length; i++) {
    if (bytes[i] !== first) continue;
    let j = 1;
    while (j < needle.length && bytes[i + j] === needle.charCodeAt(j)) j++;
    if (j === needle.length) return i;
  }
  return -1;
}

/** `length` bytes from `at`, read as plain ASCII. */
function ascii(bytes: Uint8Array, at: number, length: number): string {
  let text = '';
  for (let i = at; i < Math.min(bytes.length, at + length); i++) text += String.fromCharCode(bytes[i]);
  return text;
}

/**
 * Makes a PDF safe to edit: unlocks owner-protected files silently and asks
 * for the password when one is needed. Resolves to null if the user gives up.
 * `protection` says how the file was locked, for a save that keeps it.
 */
export async function unlock(bytes: Uint8Array, name: string, force = false): Promise<{ bytes: Uint8Array; wasProtected: boolean; protection: Protection | null } | null> {
  // locked to one person's device (Share securely): what's inside, if it's this one
  let deviceLocked = false;
  if (isDeviceLocked(bytes)) {
    bytes = await openDeviceLocked(bytes, name);
    deviceLocked = true;
  }
  // most PDFs aren't encrypted: skip the full parse for those
  if (!force && !mightBeEncrypted(bytes)) return { bytes, wasProtected: deviceLocked, protection: null };
  let info;
  try {
    info = await core.inspect(bytes);
  } catch (err) {
    throw new Error(t('“{name}” doesn’t look like a PDF InkLeaf PDF can read. {message}', { name, message: (err as Error).message }), { cause: err });
  }
  if (!info.encrypted) return { bytes, wasProtected: deviceLocked, protection: null };

  if (info.opensWithoutPassword) {
    return { bytes: await core.decrypt(bytes, ''), wasProtected: true, protection: { userPassword: '', ...permissionsOf(bytes) } };
  }

  let wrong = false;
  for (;;) {
    const password = await passwordPrompt(name, wrong);
    if (password === null) return null;
    // a code from Share securely, typed with different spacing or case
    const code = asShareCode(password);
    for (const attempt of code && code !== password ? [password, code] : [password]) {
      try {
        return { bytes: await core.decrypt(bytes, attempt), wasProtected: true, protection: { userPassword: attempt, ...permissionsOf(bytes) } };
      } catch {
        // try the next spelling, then ask again
      }
    }
    wrong = true;
  }
}

/** Asks for a password or code; a code can also come from its QR code. */
async function passwordPrompt(name: string, wrong: boolean): Promise<string | null> {
  const input = h('input', { class: 'field-input', type: 'password', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const note = h('span', { class: 'field-hint' }, wrong ? t('That password didn’t work. Try again.') : t('Saved copies won’t be password-protected.'));
  let closeModal: (value: string) => void = () => {};
  const fill = (text: string | null) => {
    const code = text ? asShareCode(text) : null;
    if (code) {
      input.value = code;
      closeModal('ok');
    } else if (text !== null) {
      note.textContent = t('That QR code doesn’t hold an InkLeaf PDF code.');
    }
  };
  const scan = h('button', { class: 'btn btn-ghost small', type: 'button' }, icon('camera'), t('Scan QR code'));
  scan.addEventListener('click', async () => fill(await scanQr(t('Scan the code'), t('Point the camera at the QR code you were sent.'), (text) => !!asShareCode(text))));
  const picture = h('button', { class: 'btn btn-ghost small', type: 'button' }, icon('image-up'), t('Use a picture of it'));
  picture.addEventListener('click', async () => fill(await qrFromPicture()));
  const choice = await modal({
    title: t('Password required'),
    body: h('div', {},
      h('label', { class: 'field' },
        h('span', { class: 'field-label' }, t('“{name}” is protected. Enter its password or code to open it.', { name })),
        input, note),
      h('div', { class: 'share-code-actions' }, scan, picture)),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('OK'), value: 'ok', primary: true }],
    onOpen: (close) => { closeModal = close; },
  });
  return choice === 'ok' ? input.value : null;
}

/**
 * Unlocks a PDF if it needs it and hands the readable bytes to `use`. If the
 * quick encryption check missed and pdf.js asks for a password after all, it
 * goes round again the thorough way.
 */
export async function withUnlocked<T>(
  bytes: Uint8Array,
  name: string,
  use: (bytes: Uint8Array, wasProtected: boolean, protection: Protection | null) => Promise<T>,
): Promise<T | null> {
  const first = await unlock(bytes, name);
  if (!first) return null;
  try {
    return await use(first.bytes, first.wasProtected, first.protection);
  } catch (err) {
    if ((err as Error)?.name !== 'PasswordException' || first.wasProtected) throw err;
    const second = await unlock(bytes, name, true);
    return second ? use(second.bytes, second.wasProtected, second.protection) : null;
  }
}

/**
 * Puts the pages of a file this document already holds in at `at`, and picks up
 * what they carry on the way: their comments as editable notes (insertPages),
 * and their own marks, other apps' marks and their links (adoptPasted), so a
 * page that comes in this way is as editable as the page it came from.
 */
export async function insertSourcePages(
  doc: EditorDoc,
  srcId: string,
  at: number,
  options: { links?: boolean; then?: (created: PageRef[]) => void } = {},
): Promise<PageRef[]> {
  const source = doc.sources.get(srcId);
  if (!source) return [];
  const notes = await doc.notesIn(srcId);
  const created = doc.insertPages(at, source.pages.map((_, i) => ({ src: srcId, index: i, rotation: 0 })), notes, { commit: false });
  await doc.adoptPasted(srcId, created, { links: options.links });
  // whatever the caller still has to do with these pages, before the one step
  // that undo takes them back with
  options.then?.(created);
  doc.commit();
  return created;
}

export async function insertPdfFiles(doc: EditorDoc, files: { name: string; data: Uint8Array }[], at: number) {
  let index = at;
  let added = 0;
  for (const file of files) {
    try {
      const source = await withUnlocked(file.data, file.name, (bytes) => doc.addSource(bytes, file.name));
      if (!source) continue;
      const created = await insertSourcePages(doc, source.id, index);
      index += created.length;
      added += created.length;
    } catch (err) {
      toast(t('Couldn’t insert “{name}”: {message}', { name: file.name, message: (err as Error).message }), 'error', 7000);
    }
  }
  if (added) toast(t('{count, plural, one {Inserted # page.} other {Inserted # pages.}}', { count: added }), 'success');
}

export async function insertBlankPage(doc: EditorDoc, afterPageId: string | null) {
  const ref = afterPageId ? doc.page(afterPageId) : doc.pages[doc.pages.length - 1];
  const size = ref ? doc.displaySize(ref) : { width: 595.28, height: 841.89 };
  const source = await doc.addSource(await blankPdf(size.width, size.height), 'Blank page');
  const at = ref ? doc.pageIndex(ref.id) + 1 : doc.pages.length;
  const [created] = doc.insertPages(at, [{ src: source.id, index: 0, rotation: 0 }]);
  return created;
}

async function showWarnings(warnings: string[]) {
  if (!warnings.length) return;
  await modal({
    title: t('Saved, with a few notes'),
    body: h('ul', { class: 'warning-list' }, ...[...new Set(warnings)].map((w) => h('li', {}, w))),
  });
}

export async function extractPages(doc: EditorDoc, chosen: string[]) {
  const total = doc.pages.length;
  const suggestion = describePages(chosen.map((id) => doc.pageIndex(id)));
  const text = await promptDialog(t('Extract pages'), t('Pages to copy into a new PDF'), {
    value: suggestion,
    placeholder: t('e.g. 1-3, 6'),
    hint: t('Your edits on those pages come along. This document has {total} pages.', { total }),
    validate: (v) => {
      const r = parseRanges(v, total);
      return typeof r === 'string' ? r : null;
    },
  });
  if (text === null) return;
  const groups = parseRanges(text, total) as number[][];
  const indices = [...new Set(groups.flat())].sort((a, b) => a - b);
  const ids = indices.map((i) => doc.pages[i].id);
  // a page set with words no reader could find is asked about first, the same
  // way a save asks
  const made = await exportWithOverride(doc, ids, { requireCleanUp: true });
  if (!made) return;
  const { bytes, warnings } = made;
  const saved = await window.inkleaf.saveAs(bytes, `${baseName(doc.name)} (pages ${describePages(indices)}).pdf`);
  if (saved) {
    toast(t('{count, plural, one {Saved # page to a new file.} other {Saved # pages to a new file.}}', { count: indices.length }), 'success');
    await showWarnings(warnings);
  }
}

export async function splitDocument(doc: EditorDoc) {
  const total = doc.pages.length;
  if (total < 2) {
    toast(t('There’s only one page, so there’s nothing to split.'));
    return;
  }

  const mode = h('select', { class: 'select field-input' },
    new Option(t('Every page into its own file'), 'each'),
    new Option(t('Every few pages'), 'chunks'),
    new Option(t('Custom ranges'), 'ranges'),
  );
  const chunk = h('input', { class: 'field-input', type: 'number', min: '1', max: String(total), value: '2' });
  const ranges = h('input', { class: 'field-input', placeholder: `e.g. 1-3, 4-${total}` });
  const chunkRow = h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Pages per file')), chunk);
  const rangeRow = h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('One file per range')), ranges,
    h('span', { class: 'field-hint' }, t('Separate ranges with commas.')));
  const error = h('p', { class: 'field-error' });
  const update = () => {
    chunkRow.hidden = mode.value !== 'chunks';
    rangeRow.hidden = mode.value !== 'ranges';
  };
  mode.addEventListener('change', update);
  update();

  let groups: number[][] = [];
  const result = await modal({
    title: t('Split into several PDFs'),
    body: h('div', { class: 'form-stack' }, h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('How to split')), mode), chunkRow, rangeRow, error),
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Choose folder…'), value: 'ok', primary: true },
    ],
    validate: () => {
      if (mode.value === 'each') groups = doc.pages.map((_, i) => [i]);
      else if (mode.value === 'chunks') {
        const n = Math.max(1, Math.floor(Number(chunk.value) || 1));
        groups = [];
        for (let i = 0; i < total; i += n) groups.push(Array.from({ length: Math.min(n, total - i) }, (_, k) => i + k));
      } else {
        const parsed = parseRanges(ranges.value, total);
        if (typeof parsed === 'string') {
          error.textContent = parsed;
          return false;
        }
        groups = parsed;
      }
      return true;
    },
  });
  if (result !== 'ok') return;

  const outputs = await exportBatchWithOverride(doc, groups.map((group) => group.map((i) => doc.pages[i].id)), { requireCleanUp: true });
  // the person chose to wait: no file is written
  if (!outputs) return;
  // Several files out of one document: the page numbers are written to the
  // width of the highest page in the split, so a file manager sorting by name
  // reads 001, 002, 003 … 010 … 240 instead of 1, 10, 100, 2. One file needs
  // no padding, and neither does a single page.
  const highest = Math.max(...groups.flat().map((i) => i + 1));
  const pad = groups.length > 1 ? String(highest).length : 0;
  const files = outputs.map((out, i) => ({ name: `${baseName(doc.name)} - ${describePages(groups[i], pad)}`, data: out.bytes }));
  const warnings = outputs.flatMap((out) => out.warnings);
  const folder = await window.inkleaf.saveMany(files);
  if (folder) {
    toast(t('{count, plural, one {Saved # file.} other {Saved # files.}}', { count: files.length }), 'success');
    await showWarnings(warnings);
  }
}

export { showWarnings };
