// SPDX-License-Identifier: GPL-3.0-or-later
// The Tools menu: compress, password-protect, watermark and page numbers,
// and converting between PDFs, pictures and Word.

import { msg, t } from '../shared/i18n';
import { core, CompressLevel, type CompressReport } from './core';
import { NO_DECOR, type EditorDoc } from './document';
import { baseName } from './page-tools';
import { loadPdf } from './pdf';
import type { Band, Decor, NumberStyle, PageNumbers, TextAlign } from './types';
import { h, icon, modal, toast } from './ui';

/** What the tools need from the app around them. */
export interface ToolHost {
  withBusy<T>(message: string, work: () => Promise<T>): Promise<T>;
  /** Shows progress in the busy indicator while it's up. */
  progress(message: string): void;
  /** Opens bytes as a new, unsaved tab. */
  openBytes(bytes: Uint8Array, name: string): Promise<void>;
  currentPageId(): string | null;
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function exported(doc: EditorDoc): Promise<Uint8Array> {
  const { exportPdf } = await import('./exporter');
  return (await exportPdf(doc, undefined, { requireCleanUp: true })).bytes;
}

/** A list of radio "cards", each with a title and a line of explanation. */
export function choices<T extends string>(
  name: string,
  options: { value: T; title: string; detail: string; trailing?: HTMLElement }[],
  initial: T,
) {
  let value = initial;
  const el = h('div', { class: 'choice-list', role: 'radiogroup' }, ...options.map((o) => {
    const input = h('input', { type: 'radio', name, value: o.value, checked: o.value === initial });
    input.addEventListener('change', () => (value = o.value));
    // `trailing` is where a row puts something it works out later - the size a
    // level really comes to, while the window is still open
    return h('label', { class: 'choice' }, input, h('span', {}, h('strong', {}, o.title), h('span', {}, o.detail), o.trailing ?? null));
  }));
  return { el, get value() { return value; } };
}

// --- compress -------------------------------------------------------------------

export async function compressDialog(doc: EditorDoc, host: ToolHost, options: { capture?: boolean } = {}): Promise<CompressLevel | void> {
  // What each one actually does, in the order it does it: the file is repacked
  // in all three, pictures are what differs, and no font is touched by any of
  // them (core/src/compress.rs). No line claims the result cannot look worse,
  // because two of the three re-encode pictures and that is what it costs.
  // every level says what it comes to, while he is choosing: each row gets its
  // own line, a spinner until its own measurement lands and then the real size
  const sizes = new Map<CompressLevel, HTMLElement>();
  const rowFor = (which: CompressLevel) => {
    const line = h('span', { class: 'compress-size' }, h('span', { class: 'compress-spinner', 'aria-hidden': 'true' }), t('Measuring…'));
    sizes.set(which, line);
    return line;
  };
  const level = choices<CompressLevel>('level', [
    { value: 'light', title: t('Light'), detail: t('Repacks the file and removes what repeats. Photos are left exactly as they are, however they were stored. A scanned page is cut back to 300 dpi and stored as a JPEG. Text and fonts are not touched.'), trailing: rowFor('light') },
    { value: 'balanced', title: t('Balanced'), detail: t('Repacks, then caps photos at 200 dpi across the page, at JPEG quality 80. Photos lose some detail; text and fonts are not touched.'), trailing: rowFor('balanced') },
    { value: 'strong', title: t('Smallest file'), detail: t('Repacks, then caps photos at 150 dpi across the page, at JPEG quality 70. Photos look soft; text and fonts are not touched.'), trailing: rowFor('strong') },
  ], 'balanced');

  // the size is what the person came for, so it is worked out before the window
  // asks anything: the compression runs, and what it would give is shown as an
  // estimate. Nothing is written and the document is not touched - the copy is
  // only made when the person accepts.
  const estimates = new Map<CompressLevel, { pdf: Uint8Array; report: CompressReport }>();
  // One export for the whole window. The document is read once, and every
  // level compresses the same bytes, so the three lines are comparable: an
  // export per level made them three different documents, and a gentler level
  // could come out smaller than a stronger one because of it.
  let sourceBytes: Uint8Array | null = null;
  const source = async () => {
    sourceBytes ??= await exported(doc);
    return sourceBytes;
  };
  const estimateFor = async (which: CompressLevel) => {
    const cached = estimates.get(which);
    if (cached) return cached;
    const out = await host.withBusy(t('Working out the size…'), async () => core.compress(await source(), which));
    estimates.set(which, out);
    return out;
  };

  const estimateLine = h('p', { class: 'field-hint estimate' }, t('Working out the size…'));
  // set when none of the three settings can take anything out: the window then
  // says so once, in one sentence, instead of printing the same number three
  // times with no explanation
  let nothingToTakeOut = false;
  const showEstimate = async () => {
    if (nothingToTakeOut) return;
    try {
      // the number is the real one: the compression is run on a copy of the
      // export and the result is measured, so the window never promises a size
      // the output does not then have
      const { report } = await estimateFor(level.value);
      const saved = report.before - report.after;
      estimateLine.textContent = saved < 1024
        ? t('At this setting the copy comes out at {size}, about the same as now: there is nothing left to take out.', { size: formatBytes(report.after) })
        : t('The copy would be {size}, {percent}% smaller than {before}. Measured by compressing it now; nothing is written until you press Compress.', {
          size: formatBytes(report.after),
          percent: Math.round((saved / report.before) * 100),
          before: formatBytes(report.before),
        });
    } catch {
      estimateLine.textContent = t('The size could not be worked out.');
    }
  };

  /** Each row's own measurement, as it lands. */
  const fillRow = (which: CompressLevel, report: CompressReport) => {
    const line = sizes.get(which);
    if (!line) return;
    const saved = report.before - report.after;
    line.replaceChildren(saved < 1024
      ? t('{size}, about the same as now', { size: formatBytes(report.after) })
      : t('{size}, {percent}% smaller', { size: formatBytes(report.after), percent: Math.round((saved / report.before) * 100) }));
  };
  const failRow = (which: CompressLevel) => {
    const line = sizes.get(which);
    if (line) line.replaceChildren(t('Could not measure this one.'));
  };
  // measured one after another so the three compressions do not fight for the
  // same core while the window is open; each row fills in as its own lands
  const measureAll = async () => {
    let helps = false;
    for (const which of ['light', 'balanced', 'strong'] as CompressLevel[]) {
      try {
        const { report } = await estimateFor(which);
        fillRow(which, report);
        if (report.before - report.after >= 1024) helps = true;
      } catch {
        failRow(which);
        helps = true;
      }
    }
    if (!helps) {
      nothingToTakeOut = true;
      estimateLine.textContent = t('This file is already as small as it can be: none of the three settings makes it smaller.');
    }
  };

  const body = h('div', {},
    h('p', { class: 'modal-text' }, t('Makes a smaller copy. Your document stays as it is.')),
    level.el,
    estimateLine);
  // a different level is a different size, so the line follows the choice
  level.el.addEventListener('change', () => { void showEstimate(); });
  void showEstimate();
  void measureAll();

  const go = await modal({
    title: t('Compress PDF'),
    body,
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Compress'), value: 'ok', primary: true }],
  });
  if (go !== 'ok') return;
  // a macro keeps the level and compresses at run time; nothing is written here
  if (options.capture) return level.value;

  const done = await estimateFor(level.value);
  const pdf = done.pdf;
  const report = done.report;
  const saved = report.before - report.after;
  if (saved < 1024) {
    await modal({
      title: t('Already compact'),
      body: t('At this setting the copy comes out at {after}, about the same as the {before} it is now. Another setting may take more, and its line in the window says what it does to photos.', {
        after: formatBytes(report.after), before: formatBytes(report.before),
      }),
    });
    return;
  }
  // pressing Compress asks where the copy goes, and that is the whole of it:
  // the document on screen is never touched
  const path = await window.inkleaf.saveCopy(pdf, `${baseName(doc.name)} (compressed).pdf`, 'pdf');
  if (!path) return;
  const details = [
    report.imagesShrunk ? t('{count, plural, one {# picture resized} other {# pictures resized}}', { count: report.imagesShrunk }) : '',
    report.duplicatesMerged ? t('{count, plural, one {# duplicate removed} other {# duplicates removed}}', { count: report.duplicatesMerged }) : '',
  ].filter(Boolean).join(', ');
  toast(details
    ? t('Saved {size}, {percent}% smaller: {details}.', { size: formatBytes(report.after), percent: Math.round((saved / report.before) * 100), details })
    : t('Saved {size}, {percent}% smaller.', { size: formatBytes(report.after), percent: Math.round((saved / report.before) * 100) }), 'success');
}

// --- password protection ------------------------------------------------------------

export async function protectDialog(doc: EditorDoc, host: ToolHost) {
  const needPassword = h('input', { type: 'checkbox', checked: true });
  const password = h('input', { class: 'field-input', type: 'password', autocomplete: 'new-password', placeholder: t('At least 6 characters') });
  const confirm = h('input', { class: 'field-input', type: 'password', autocomplete: 'new-password' });
  const restrict = h('input', { type: 'checkbox' });
  const allowPrint = h('input', { type: 'checkbox', checked: true });
  const allowCopy = h('input', { type: 'checkbox', checked: true });
  const allowEdit = h('input', { type: 'checkbox' });
  const ownerPassword = h('input', { class: 'field-input', type: 'password', autocomplete: 'new-password', placeholder: t('Needed to lift the restrictions later') });
  const error = h('p', { class: 'field-error' });

  const openSection = h('div', { class: 'indent' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Password')), password),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Type it again')), confirm));
  const restrictSection = h('div', { class: 'indent' },
    h('label', { class: 'check' }, allowPrint, t(' Allow printing')),
    h('label', { class: 'check' }, allowCopy, t(' Allow copying text')),
    h('label', { class: 'check' }, allowEdit, t(' Allow changes, comments and form filling')),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Permissions password')), ownerPassword));
  const sync = () => {
    openSection.hidden = !needPassword.checked;
    restrictSection.hidden = !restrict.checked;
  };
  needPassword.addEventListener('change', sync);
  restrict.addEventListener('change', sync);
  sync();

  const go = await modal({
    title: t('Password protect'),
    size: 'md',
    body: h('div', { class: 'protect' },
      h('label', { class: 'check strong' }, needPassword, t(' Require a password to open')),
      openSection,
      h('label', { class: 'check strong' }, restrict, t(' Restrict what people can do')),
      restrictSection,
      h('p', { class: 'field-hint warn' }, icon('info'), t('InkLeaf PDF can’t recover a forgotten password. Keep it somewhere safe.')),
      error),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Save protected copy…'), value: 'ok', primary: true }],
    validate: () => {
      let message = '';
      if (!needPassword.checked && !restrict.checked) message = t('Choose a password, restrictions, or both.');
      else if (needPassword.checked && password.value.length < 6) message = t('Use a password of at least 6 characters.');
      else if (needPassword.checked && password.value !== confirm.value) message = t('The two passwords don’t match.');
      else if (restrict.checked && ownerPassword.value.length < 6) message = t('Choose a permissions password of at least 6 characters.');
      else if (restrict.checked && needPassword.checked && ownerPassword.value === password.value) message = t('Use a different permissions password, or the restrictions won’t hold.');
      error.textContent = message;
      return !message;
    },
  });
  if (go !== 'ok') return;

  const options = {
    userPassword: needPassword.checked ? password.value : '',
    // without restrictions, the owner password unlocks nothing extra; a
    // random one keeps it from being guessed
    ownerPassword: restrict.checked ? ownerPassword.value : '',
    allowPrint: !restrict.checked || allowPrint.checked,
    allowCopy: !restrict.checked || allowCopy.checked,
    allowEdit: !restrict.checked || allowEdit.checked,
  };
  const bytes = await host.withBusy(t('Encrypting…'), async () => core.protect(await exported(doc), options));
  const path = await window.inkleaf.saveCopy(bytes, `${baseName(doc.name)} (protected).pdf`, 'pdf');
  if (path) toast(t('Saved the protected copy. Your open document isn’t locked.'), 'success', 5000);
}

// --- watermark, page numbers, header and footer ---------------------------------------


export async function decorDialog(doc: EditorDoc) {
  const d = doc.decor;
  const field = (label: string, input: HTMLElement, hint?: string) =>
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, t(label)), input, hint ? h('span', { class: 'field-hint' }, t(hint)) : null);
  const select = <T extends string>(options: [T, string][], value: T) => {
    const el = h('select', { class: 'field-input' }, ...options.map(([v, label]) => new Option(t(label), v)));
    el.value = value;
    return el;
  };
  const number = (value: number, min: number, max: number) => h('input', { class: 'field-input', type: 'number', min: String(min), max: String(max), value: String(value) });
  const toggle = (on: boolean, label: string, section: HTMLElement) => {
    const box = h('input', { type: 'checkbox', checked: on });
    const sync = () => (section.hidden = !box.checked);
    box.addEventListener('change', sync);
    sync();
    return { box, row: h('label', { class: 'check strong' }, box, ` ${t(label)}`) };
  };

  // The watermark and the background have a window of their own (watermark.ts),
  // as they do in Foxit, so this one leaves them exactly as they are.
  // page numbers
  const pn: PageNumbers = d.numbers ?? { style: 'page-n-of-total', vertical: 'bottom', align: 'center', size: 10, start: 1, skipFirst: false };
  const pnStyle = select<NumberStyle>([['n', '3'], ['n-of-total', '3 of 10'], ['page-n', 'Page 3'], ['page-n-of-total', 'Page 3 of 10']], pn.style);
  const pnWhere = select<string>([
    ['bottom-center', msg('Bottom centre')], ['bottom-right', msg('Bottom right')], ['bottom-left', msg('Bottom left')],
    ['top-center', msg('Top centre')], ['top-right', msg('Top right')], ['top-left', msg('Top left')],
  ], `${pn.vertical}-${pn.align}`);
  const pnStart = number(pn.start, 0, 9999);
  const pnSize = number(pn.size, 6, 36);
  const pnSkip = h('input', { type: 'checkbox', checked: pn.skipFirst });
  const pnSection = h('div', { class: 'indent grid-2' },
    field(msg('Style'), pnStyle), field(msg('Position'), pnWhere), field(msg('Start at'), pnStart), field(msg('Size (pt)'), pnSize),
    h('label', { class: 'check' }, pnSkip, t(' Don’t number the first page (a cover)')));
  const pnToggle = toggle(!!d.numbers, msg('Page numbers'), pnSection);

  // header and footer
  const bandInputs = (b: Band | null, fallback: Band) => {
    const v = b ?? fallback;
    return {
      left: h('input', { class: 'field-input', value: v.left, placeholder: t('Left') }),
      center: h('input', { class: 'field-input', value: v.center, placeholder: t('Centre') }),
      right: h('input', { class: 'field-input', value: v.right, placeholder: t('Right') }),
      size: number(v.size, 6, 24),
    };
  };
  const head = bandInputs(d.header, { left: '{file}', center: '', right: '{date}', size: 9 });
  const foot = bandInputs(d.footer, { left: '', center: '', right: '', size: 9 });
  const bandSection = (b: ReturnType<typeof bandInputs>) =>
    h('div', { class: 'indent' }, h('div', { class: 'band-row' }, b.left, b.center, b.right), field(msg('Size (pt)'), b.size));
  const headSection = bandSection(head);
  const footSection = bandSection(foot);
  const headToggle = toggle(!!d.header, msg('Header'), headSection);
  const footToggle = toggle(!!d.footer, msg('Footer'), footSection);
  // a header and footer set in the Header and Footer window owns the six slots;
  // showing these older toggles here would quietly ignore whatever was set there
  if (d.hf) {
    for (const row of [headToggle.row, headSection, footToggle.row, footSection]) row.hidden = true;
  }

  const choice = await modal({
    title: t('Page numbers, headers & footers'),
    size: 'md',
    body: h('div', { class: 'decor-dialog' },
      d.hf ? h('p', { class: 'field-hint' }, t('The header and footer are set in the Header and Footer window. Everything here leaves them alone.')) : null,
      pnToggle.row, pnSection,
      headToggle.row, headSection,
      footToggle.row, footSection,
      h('p', { class: 'field-hint' }, t('In headers and footers, {page}, {total}, {date} and {file} are filled in for each page. Everything here is applied to every page and saved into the file.')),
      h('p', { class: 'field-hint' }, t('A watermark or a background has a window of its own: Tools, then Add Watermark or Add Background.'))),
    buttons: [
      { label: t('Remove all'), value: 'clear', danger: true },
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Apply'), value: 'ok', primary: true },
    ],
  });
  if (choice === 'clear') {
    doc.setDecor(NO_DECOR);
    return;
  }
  if (choice !== 'ok') return;

  const num = (el: HTMLInputElement, fallback: number, min: number, max: number) => Math.max(min, Math.min(max, Number(el.value) || fallback));
  const band = (b: ReturnType<typeof bandInputs>): Band | null => {
    const out = { left: b.left.value, center: b.center.value, right: b.right.value, size: num(b.size, 9, 6, 24) };
    return out.left.trim() || out.center.trim() || out.right.trim() ? out : null;
  };
  const [vertical, align] = pnWhere.value.split('-') as ['top' | 'bottom', TextAlign];
  const next: Decor = {
    watermark: d.watermark,
    background: d.background,
    numbers: pnToggle.box.checked
      ? { style: pnStyle.value as NumberStyle, vertical, align, size: num(pnSize, 10, 6, 36), start: num(pnStart, 1, 0, 9999), skipFirst: pnSkip.checked }
      : null,
    header: headToggle.box.checked ? band(head) : null,
    footer: footToggle.box.checked ? band(foot) : null,
    // the six slots belong to the Header and Footer window: this dialog never
    // writes them, and never takes them away
    hf: d.hf ?? null,
  };
  doc.setDecor(next);
}

// --- converting --------------------------------------------------------------------------

/** Turns a picture file into bytes pdf-lib can embed (PNG or JPEG). */
export async function embeddable(file: { name: string; data: Uint8Array }): Promise<{ bytes: Uint8Array; jpeg: boolean; width: number; height: number }> {
  const isJpeg = file.data[0] === 0xff && file.data[1] === 0xd8;
  const isPng = file.data[0] === 0x89 && file.data[1] === 0x50;
  const bitmap = await createImageBitmap(new Blob([file.data as BlobPart]));
  const { width, height } = bitmap;
  if (isJpeg || isPng) {
    bitmap.close();
    return { bytes: file.data, jpeg: isJpeg, width, height };
  }
  // WebP, GIF and BMP are redrawn as PNG, the closest lossless format a PDF can hold
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), jpeg: false, width, height };
}

export async function imagesToPdf(host: ToolHost) {
  const files = await window.inkleaf.pickImages();
  if (!files.length) return;
  const fit = choices<'a4' | 'natural'>('fit', [
    { value: 'a4', title: t('A4 pages'), detail: t('Each picture centred on an A4 page, turned to suit its shape.') },
    { value: 'natural', title: t('Same size as the picture'), detail: t('Each page is exactly the picture, with no margins.') },
  ], 'a4');
  const go = await modal({
    title: t('{count, plural, one {Make a PDF from # picture} other {Make a PDF from # pictures}}', { count: files.length }),
    body: h('div', {}, h('p', { class: 'modal-text' }, t('Pages follow the order the pictures were chosen in. You can reorder them afterwards.')), fit.el),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Make PDF'), value: 'ok', primary: true }],
  });
  if (go !== 'ok') return;

  const bytes = await host.withBusy(t('Making PDF…'), async () => {
    const { PDFDocument } = await import('pdf-lib');
    const out = await PDFDocument.create();
    for (let i = 0; i < files.length; i++) {
      host.progress(t('Adding picture {n} of {total}…', { n: i + 1, total: files.length }));
      const img = await embeddable(files[i]);
      const embedded = img.jpeg ? await out.embedJpg(img.bytes) : await out.embedPng(img.bytes);
      // pictures are taken as 96 dpi when they set the page size
      const w = (img.width * 72) / 96, hgt = (img.height * 72) / 96;
      if (fit.value === 'natural') {
        out.addPage([w, hgt]).drawImage(embedded, { x: 0, y: 0, width: w, height: hgt });
      } else {
        const landscape = img.width > img.height;
        const [pw, ph] = landscape ? [841.89, 595.28] : [595.28, 841.89];
        const margin = 28;
        const scale = Math.min((pw - margin * 2) / w, (ph - margin * 2) / hgt, 1.5);
        const dw = w * scale, dh = hgt * scale;
        out.addPage([pw, ph]).drawImage(embedded, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
      }
    }
    out.setProducer('InkLeaf PDF');
    return out.save();
  });
  await host.openBytes(bytes, files.length === 1 ? `${files[0].name.replace(/\.[^.]+$/, '')}.pdf` : 'Pictures.pdf');
}

export async function pdfToImages(doc: EditorDoc, host: ToolHost) {
  const format = choices<'png' | 'jpeg'>('format', [
    { value: 'png', title: t('PNG'), detail: t('Sharpest. Best for text, diagrams and screenshots.') },
    { value: 'jpeg', title: t('JPEG'), detail: t('Smaller files. Best for photos.') },
  ], 'png');
  const dpi = h('select', { class: 'field-input' }, new Option(t('Screen (96 dpi)'), '96'), new Option(t('Standard (150 dpi)'), '150'), new Option(t('Print quality (300 dpi)'), '300'));
  dpi.value = '150';
  const which = h('select', { class: 'field-input' }, new Option(t('Every page'), 'all'), new Option(t('Only the current page'), 'current'));
  const go = await modal({
    title: t('Export pages as pictures'),
    body: h('div', {}, format.el,
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Resolution')), dpi),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Pages')), which)),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Export…'), value: 'ok', primary: true }],
  });
  if (go !== 'ok') return;

  const files = await host.withBusy(t('Drawing pages…'), async () => {
    const { exportPdf } = await import('./exporter');
    const current = host.currentPageId();
    const { bytes } = await exportPdf(doc, which.value === 'current' && current ? [current] : undefined);
    const pdf = await loadPdf(bytes);
    const out: { name: string; data: Uint8Array }[] = [];
    const scale = Number(dpi.value) / 72;
    const ext = format.value === 'png' ? 'png' : 'jpg';
    const firstNumber = which.value === 'current' && current ? doc.pageIndex(current) + 1 : 1;
    try {
      for (let i = 1; i <= pdf.numPages; i++) {
        host.progress(t('Drawing page {n} of {total}…', { n: i, total: pdf.numPages }));
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale });
        const canvas = new OffscreenCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
        const ctx = canvas.getContext('2d', { alpha: false })!;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
        const blob = await canvas.convertToBlob({ type: `image/${format.value}`, quality: 0.9 });
        out.push({ name: `${baseName(doc.name)} - page ${firstNumber + i - 1}.${ext}`, data: new Uint8Array(await blob.arrayBuffer()) });
      }
    } finally {
      void pdf.loadingTask.destroy();
    }
    return out;
  });
  const folder = await window.inkleaf.saveMany(files);
  if (folder) toast(t('{count, plural, one {Saved # picture.} other {Saved # pictures.}}', { count: files.length }), 'success');
}
