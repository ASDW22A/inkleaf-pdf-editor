// SPDX-License-Identifier: GPL-3.0-or-later
// The outline editor: a fixture with a three-level outline opens as a tree,
// and a rename and a delete (plus an add and a reorder) survive save and
// reopen, asserted on the saved file by reading its outline back with
// pdf-lib directly, not through the panel.
//
//   esbuild tests/outline-editor.mjs --bundle --platform=node --format=esm \
//     --log-level=error --outfile=.test-build/outline-editor.mjs \
//     && node .test-build/outline-editor.mjs

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef } from 'pdf-lib';
import { openOutlineEditor } from '../src/renderer/outline-editor.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const same = (label, actual, expected) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected),
    `got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`);

class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.className = '';
    this.ownText = '';
    this.value = '';
    this.disabled = false;
    this.ownerDocument = fakeDocument;
  }
  set textContent(value) { this.ownText = value; this.children = []; }
  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  append(...kids) { this.children.push(...kids); }
  replaceChildren(...kids) { this.children = [...kids]; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
  async click() { for (const fn of this.listeners.click ?? []) await fn(); }
  remove() { this.removed = true; }
  findAll(className, out = []) {
    if (this.className.split(' ').includes(className)) out.push(this);
    for (const kid of this.children) kid.findAll(className, out);
    return out;
  }
}
const fakeDocument = { createElement: (tag) => new El(tag), activeElement: null };

// Chapter 1 (p1) > Section 1.1 (p2) > Deep (p2), Section 1.2 (p3);
// Chapter 2 in Arabic (p4). Written by hand, not by the panel.
async function fixture() {
  const doc = await PDFDocument.create();
  const pages = [0, 1, 2, 3].map(() => doc.addPage([400, 400]));
  const ctx = doc.context;
  const node = (title, page) => ctx.register(ctx.obj({
    Title: PDFHexString.fromText(title),
    Dest: [pages[page].ref, 'XYZ', 0, 400, null],
  }));
  const ch1 = node('Chapter 1', 0);
  const s11 = node('Section 1.1', 1);
  const deep = node('Deep', 1);
  const s12 = node('Section 1.2', 2);
  const ch2 = node('الفصل الثاني', 3);
  const root = ctx.register(ctx.obj({ Type: 'Outlines', First: ch1, Last: ch2, Count: 5 }));
  const set = (ref, fields) => {
    const dict = ctx.lookup(ref);
    for (const [k, v] of Object.entries(fields)) dict.set(PDFName.of(k), ctx.obj(v));
  };
  set(ch1, { Parent: root, Next: ch2, First: s11, Last: s12, Count: 3 });
  set(s11, { Parent: ch1, Next: s12, First: deep, Last: deep, Count: 1 });
  set(deep, { Parent: s11 });
  set(s12, { Parent: ch1, Prev: s11 });
  set(ch2, { Parent: root, Prev: ch1 });
  doc.catalog.set(PDFName.of('Outlines'), root);
  return doc.save();
}

/** The saved file's outline, read straight from its dictionaries. */
async function readSaved(bytes) {
  const doc = await PDFDocument.load(bytes);
  const pageOf = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));
  const level = (ref) => {
    const out = [];
    while (ref instanceof PDFRef) {
      const dict = doc.context.lookup(ref, PDFDict);
      const dest = dict.lookup(PDFName.of('Dest'), PDFArray);
      out.push({
        title: dict.lookup(PDFName.of('Title'), PDFHexString).decodeText(),
        page: dest ? pageOf.get(dest.get(0).toString()) : null,
        children: level(dict.get(PDFName.of('First'))),
      });
      ref = dict.get(PDFName.of('Next'));
    }
    return out;
  };
  const outlines = doc.catalog.lookup(PDFName.of('Outlines'), PDFDict);
  return level(outlines.get(PDFName.of('First')));
}

const titles = (list) => list.map((n) => ({ title: n.title, page: n.pageIndex ?? n.page, children: titles(n.children) }));

const container = new El('div');
let saved = null;
const editor = await openOutlineEditor({
  bytes: await fixture(),
  container,
  currentPageIndex: 2,
  onSave: (bytes) => { saved = bytes; },
});

console.log(`tree: ${JSON.stringify(titles(editor.tree()))}`);
same('three-level outline opens as a tree', titles(editor.tree()), [
  { title: 'Chapter 1', page: 0, children: [
    { title: 'Section 1.1', page: 1, children: [{ title: 'Deep', page: 1, children: [] }] },
    { title: 'Section 1.2', page: 2, children: [] },
  ] },
  { title: 'الفصل الثاني', page: 3, children: [] },
]);
check('five rows drawn', container.findAll('outline-editor-row').length === 5,
  `got ${container.findAll('outline-editor-row').length}`);

const rowFor = (title) => container.findAll('outline-editor-row')
  .find((r) => r.findAll('outline-editor-name')[0]?.textContent === title);
const buttonFor = (action) => container.findAll('outline-editor-button')
  .find((b) => b.attributes['data-action'] === action);
const input = container.findAll('outline-editor-input')[0];

// Rename Section 1.1, the way a person does: pick the row, type, press Rename.
await rowFor('Section 1.1').click();
check('picking a row fills the title box', input.value === 'Section 1.1', input.value);
input.value = 'القسم الأول';
await buttonFor('rename').click();

// Delete Deep.
await rowFor('Deep').click();
await buttonFor('delete').click();

// Add a bookmark at the current page (page 3, index 2).
input.value = 'Added here';
await buttonFor('add').click();

// Reorder siblings: Section 1.2 above the renamed section.
await rowFor('Section 1.2').click();
await buttonFor('up').click();

console.log(`edited: ${JSON.stringify(titles(editor.tree()))}`);
await buttonFor('save').click();
check('save handed back bytes', saved instanceof Uint8Array && saved.length > 0);

const onDisk = await readSaved(saved);
console.log(`saved file: ${JSON.stringify(onDisk)}`);
same('rename, delete, add and reorder are in the saved file', onDisk, [
  { title: 'Chapter 1', page: 0, children: [
    { title: 'Section 1.2', page: 2, children: [] },
    { title: 'القسم الأول', page: 1, children: [] },
  ] },
  { title: 'الفصل الثاني', page: 3, children: [] },
  { title: 'Added here', page: 2, children: [] },
]);

const reopened = await openOutlineEditor({ bytes: saved });
same('reopening the saved file shows the same tree', titles(reopened.tree()),
  titles(onDisk.map((n) => ({ ...n, pageIndex: n.page }))));

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
