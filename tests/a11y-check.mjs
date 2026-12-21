// SPDX-License-Identifier: GPL-3.0-or-later
// The accessibility check: a tagged fixture with two images missing alt
// text (a third has Arabic alt text and is not counted), a skipped heading
// level and an empty link produces exactly those findings, and an untagged
// document is reported as not tagged with its image counted.
//
//   esbuild tests/a11y-check.mjs --bundle --platform=node --format=esm \
//     --log-level=error --outfile=.test-build/a11y-check.mjs \
//     && node .test-build/a11y-check.mjs

import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { openA11yCheck } from '../src/renderer/a11y-check.ts';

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

// A one-pixel PNG, so the pages really hold images.
const PIXEL = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
), (c) => c.charCodeAt(0));

async function taggedFixture() {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pages = [doc.addPage([400, 400]), doc.addPage([400, 400])];
  const image = await doc.embedPng(PIXEL);
  pages[0].drawImage(image, { x: 50, y: 300, width: 40, height: 40 });
  pages[0].drawImage(image, { x: 150, y: 300, width: 40, height: 40 });
  pages[1].drawImage(image, { x: 50, y: 300, width: 40, height: 40 });

  const elem = (role, page, alt) => ctx.register(ctx.obj({
    Type: 'StructElem', S: role, Pg: pages[page].ref, K: 0,
    ...(alt ? { Alt: PDFHexString.fromText(alt) } : {}),
  }));
  const kids = [
    elem('H1', 0),
    elem('Figure', 0),                       // no alt text, page 1
    elem('Figure', 0, 'صورة الغلاف'),        // Arabic alt text: not counted
    elem('H3', 0),                           // skips level 2
    elem('Figure', 1),                       // no alt text, page 2
  ];
  const root = ctx.register(ctx.obj({
    Type: 'StructTreeRoot', K: kids, ParentTree: ctx.obj({ Nums: [] }),
  }));
  doc.catalog.set(PDFName.of('StructTreeRoot'), root);
  doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));
  doc.catalog.set(PDFName.of('Lang'), PDFHexString.fromText('ar'));

  // One link that goes nowhere, one that goes somewhere.
  const annot = (fields) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 50, 200, 70], ...fields }));
  pages[0].node.set(PDFName.of('Annots'), ctx.obj([
    annot({}),
    annot({ A: ctx.obj({ S: 'URI', URI: PDFHexString.fromText('https://example.com') }) }),
  ]));
  return doc.save();
}

async function untaggedFixture() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const image = await doc.embedPng(PIXEL);
  page.drawImage(image, { x: 50, y: 300, width: 40, height: 40 });
  return doc.save();
}

const kinds = (report) => report.findings.map((f) => [f.kind, f.pageIndex]);

const container = new El('div');
const tagged = await openA11yCheck({ bytes: await taggedFixture(), container });
console.log(`tagged: tagged=${tagged.tagged} imagesWithoutAlt=${tagged.imagesWithoutAlt} ` +
  tagged.findings.map((f) => `${f.kind}@${f.pageIndex === null ? '-' : f.pageIndex + 1}`).join(' '));
check('tagged document reads as tagged', tagged.tagged === true);
check('two images missing alt text', tagged.imagesWithoutAlt === 2, `got ${tagged.imagesWithoutAlt}`);
same('findings are the two images, the skipped heading and the empty link', kinds(tagged), [
  ['image-no-alt', 0],
  ['heading-order', 0],
  ['empty-link', 0],
  ['image-no-alt', 1],
]);
check('every finding carries a message with its page',
  tagged.findings.every((f) => f.message.includes(`page ${f.pageIndex + 1}`) || f.kind === 'heading-order'),
  tagged.findings.map((f) => f.message).join(' | '));
check('four rows drawn', container.findAll('a11y-check-row').length === 4,
  `got ${container.findAll('a11y-check-row').length}`);

const untagged = await openA11yCheck({ bytes: await untaggedFixture() });
console.log(`untagged: tagged=${untagged.tagged} imagesWithoutAlt=${untagged.imagesWithoutAlt} ` +
  untagged.findings.map((f) => `${f.kind}@${f.pageIndex === null ? '-' : f.pageIndex + 1}`).join(' '));
check('untagged document reads as not tagged', untagged.tagged === false);
check('its image has no alt text', untagged.imagesWithoutAlt === 1, `got ${untagged.imagesWithoutAlt}`);
same('findings are not-tagged, then the image', kinds(untagged), [
  ['not-tagged', null],
  ['image-no-alt', 0],
]);

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
