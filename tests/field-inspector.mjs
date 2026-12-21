// SPDX-License-Identifier: GPL-3.0-or-later
// The form field inspector: a fixture with five fields of four types lists
// them with the right values and flags, and a signature field reads as
// signed or not. Nothing is edited: the bytes come back unchanged because
// the panel never writes.
//
//   esbuild tests/field-inspector.mjs --bundle --platform=node --format=esm \
//     --log-level=error --outfile=.test-build/field-inspector.mjs \
//     && node .test-build/field-inspector.mjs

import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { openFieldInspector } from '../src/renderer/field-inspector.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
const same = (label, actual, expected) =>
  check(label, JSON.stringify(sortKeys(actual)) === JSON.stringify(sortKeys(expected)),
    `got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`);

class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.ownText = '';
    this.ownerDocument = fakeDocument;
  }
  set textContent(value) { this.ownText = value; this.children = []; }
  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  append(...kids) { this.children.push(...kids); }
  setAttribute(name, value) { this.attributes[name] = value; }
  remove() { this.removed = true; }
  findAll(className, out = []) {
    if (this.className.split(' ').includes(className)) out.push(this);
    for (const kid of this.children) kid.findAll(className, out);
    return out;
  }
}
const fakeDocument = { createElement: (tag) => new El(tag) };

// Five fields, four types: two text, a checkbox, a radio group, a choice.
async function fixture() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([500, 500]);
  const form = doc.getForm();

  const name = form.createTextField('applicant.name');
  name.enableRequired();
  name.addToPage(page, { x: 50, y: 430, width: 200, height: 20 });
  // written straight into /V: pdf-lib draws the value with a standard font,
  // which cannot encode Arabic, and the appearance is not what is tested
  name.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('ميزو'));

  const code = form.createTextField('applicant.code');
  code.setText('INK-42');
  code.enableReadOnly();
  code.addToPage(page, { x: 50, y: 390, width: 200, height: 20 });

  const agree = form.createCheckBox('applicant.agree');
  agree.check();
  agree.addToPage(page, { x: 50, y: 350, width: 20, height: 20 });

  const size = form.createRadioGroup('applicant.size');
  size.addOptionToPage('small', page, { x: 50, y: 310, width: 20, height: 20 });
  size.addOptionToPage('large', page, { x: 90, y: 310, width: 20, height: 20 });
  size.select('large');

  const city = form.createDropdown('applicant.city');
  city.addOptions(['Cairo', 'الجيزة', 'Alexandria']);
  city.addToPage(page, { x: 50, y: 260, width: 200, height: 20 });
  city.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('الجيزة'));

  return doc.save({ updateFieldAppearances: false });
}

const container = new El('div');
const panel = await openFieldInspector({ bytes: await fixture(), container });

console.log(`rows: ${panel.rows.map((r) => `${r.name} ${r.type}=${JSON.stringify(r.value)} ro=${r.readOnly} req=${r.required}`).join(' | ')}`);
check('five fields listed', panel.rows.length === 5, `got ${panel.rows.length}`);
check('four types among them', new Set(panel.rows.map((r) => r.type)).size === 4,
  [...new Set(panel.rows.map((r) => r.type))].join(','));
const byName = Object.fromEntries(panel.rows.map((r) => [r.name, r]));
same('Arabic text value, required, editable', byName['applicant.name'],
  { name: 'applicant.name', type: 'text', value: 'ميزو', readOnly: false, required: true });
same('read-only text value', byName['applicant.code'],
  { name: 'applicant.code', type: 'text', value: 'INK-42', readOnly: true, required: false });
same('ticked checkbox', byName['applicant.agree'],
  { name: 'applicant.agree', type: 'checkbox', value: true, readOnly: false, required: false });
same('radio picks large', byName['applicant.size'],
  { name: 'applicant.size', type: 'radio', value: 'large', readOnly: false, required: false });
same('choice picks الجيزة', byName['applicant.city'],
  { name: 'applicant.city', type: 'choice', value: ['الجيزة'], readOnly: false, required: false });

const drawn = container.findAll('field-inspector-row');
check('five rows drawn', drawn.length === 5, `got ${drawn.length}`);
check('drawn row names the flags', drawn.some((r) => r.textContent.includes('applicant.code') && r.textContent.includes('Read-only')),
  drawn.map((r) => r.textContent).join(' | '));

// A signature field, built by hand because pdf-lib cannot create one: with a
// /V it is signed, without one it is not.
async function signatureFixture(signed) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const field = ctx.obj({
    FT: 'Sig', T: PDFHexString.fromText('applicant.signature'), Rect: [50, 50, 250, 90], Subtype: 'Widget', F: 4,
    ...(signed ? { V: ctx.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 0, 0, 0], Contents: '' }) } : {}),
  });
  const ref = ctx.register(field);
  page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
  doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [ref], SigFlags: 3 }));
  return doc.save();
}
for (const signed of [true, false]) {
  const sig = await openFieldInspector({ bytes: await signatureFixture(signed) });
  same(`signature field reads ${signed ? 'signed' : 'not signed'}`, sig.rows,
    [{ name: 'applicant.signature', type: 'signature', value: signed, readOnly: false, required: false }]);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
