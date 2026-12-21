// SPDX-License-Identifier: GPL-3.0-or-later
// The comments panel: a fixture with six annotations of three types across
// three pages lists all six in page order, and clicking the fourth row puts
// the viewer on that row's page with that annotation selected.
//
//   esbuild tests/comments-panel.mjs --bundle --platform=node --format=esm \
//     --log-level=error --outfile=.test-build/comments-panel.mjs \
//     && node .test-build/comments-panel.mjs

import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { openCommentsPanel } from '../src/renderer/comments-panel.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// A document with no window: just enough DOM for the panel to draw into, so
// the test clicks the same button a person would.
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.className = '';
    this.ownText = '';
    this.ownerDocument = fakeDocument;
  }
  set textContent(value) { this.ownText = value; this.children = []; }
  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  append(...kids) { this.children.push(...kids); }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
  click() { for (const fn of this.listeners.click ?? []) fn(); }
  remove() { this.removed = true; }
  findAll(className, out = []) {
    if (this.className.split(' ').includes(className)) out.push(this);
    for (const kid of this.children) kid.findAll(className, out);
    return out;
  }
}
const fakeDocument = { createElement: (tag) => new El(tag) };

// Six annotations, three types (highlight, note, link), three pages, one of
// them Arabic, plus a form widget and a popup that must not be listed.
async function fixture() {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pages = [doc.addPage([400, 400]), doc.addPage([400, 400]), doc.addPage([400, 400])];
  const annot = (page, fields) => {
    const ref = ctx.register(ctx.obj({ Type: 'Annot', Rect: [10, 10, 110, 30], ...fields }));
    const existing = page.node.lookup(PDFName.of('Annots'));
    if (existing) existing.push(ref);
    else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
    return ref;
  };
  const text = (s) => PDFHexString.fromText(s);
  annot(pages[0], { Subtype: 'Highlight', T: text('Mezo'), Contents: text('first highlight'), QuadPoints: [10, 30, 110, 30, 10, 10, 110, 10] });
  annot(pages[0], { Subtype: 'Text', T: text('رضا'), Contents: text('ملحوظة على الصفحة الأولى') });
  annot(pages[1], { Subtype: 'Link', A: ctx.obj({ S: 'URI', URI: text('https://example.com/inkleaf') }) });
  annot(pages[1], { Subtype: 'Highlight', T: text('Mezo'), Contents: text('fourth row, page two'), QuadPoints: [10, 30, 110, 30, 10, 10, 110, 10] });
  annot(pages[2], { Subtype: 'Text', Contents: text('no author here') });
  annot(pages[2], { Subtype: 'Link', T: text('Mezo'), Contents: text('see the appendix'), A: ctx.obj({ S: 'URI', URI: text('https://example.com/appendix') }) });
  annot(pages[2], { Subtype: 'Widget', FT: 'Tx', T: text('a form field, not a comment') });
  annot(pages[2], { Subtype: 'Popup' });
  return doc.save();
}

const bytes = await fixture();
const container = new El('div');
const jumps = [];
const panel = await openCommentsPanel({
  bytes,
  container,
  onJump: (pageIndex, row) => jumps.push({ pageIndex, id: row.id, type: row.type }),
});

console.log(`rows: ${panel.rows.map((r) => `p${r.pageIndex + 1} ${r.type} ${JSON.stringify(r.text)} by ${JSON.stringify(r.author)}`).join(' | ')}`);
check('six annotations listed (widget and popup left out)', panel.rows.length === 6, `got ${panel.rows.length}`);
check('three types among them', new Set(panel.rows.map((r) => r.type)).size === 3,
  [...new Set(panel.rows.map((r) => r.type))].join(','));
check('in page order', JSON.stringify(panel.rows.map((r) => r.pageIndex)) === '[0,0,1,1,2,2]',
  JSON.stringify(panel.rows.map((r) => r.pageIndex)));
check('types in order', JSON.stringify(panel.rows.map((r) => r.type)) ===
  JSON.stringify(['highlight', 'note', 'link', 'highlight', 'note', 'link']));
check('Arabic author and text read back', panel.rows[1].author === 'رضا' && panel.rows[1].text === 'ملحوظة على الصفحة الأولى',
  `${panel.rows[1].author} / ${panel.rows[1].text}`);
check("a link with no contents shows its address", panel.rows[2].text === 'https://example.com/inkleaf', panel.rows[2].text);
check('a missing author stays empty in the data', panel.rows[4].author === '');

const rowButtons = container.findAll('comments-panel-row');
check('six rows drawn', rowButtons.length === 6, `got ${rowButtons.length}`);
check('fourth row says page 2', rowButtons[3].textContent.includes('Page 2'), rowButtons[3].textContent);
rowButtons[3].click();
check('clicking row four jumps to page 2 (index 1)', jumps.length === 1 && jumps[0].pageIndex === 1,
  JSON.stringify(jumps));
check('and selects that annotation', jumps[0]?.id === panel.rows[3].id && jumps[0]?.type === 'highlight',
  JSON.stringify(jumps));

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
