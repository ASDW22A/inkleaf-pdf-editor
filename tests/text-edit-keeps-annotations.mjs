// SPDX-License-Identifier: GPL-3.0-or-later
// Editing a line of the page's own text must not delete what sits over it.
//
// A text edit is saved as a "replace": the old words come out of the file
// through a box round them. That box used to go to the core as a redaction
// box, and a redaction box takes out every comment, link and form field it
// touches - so editing one line silently deleted the link on it, the comment
// over it and the form field beside it, with no warning. What was left on
// screen stayed on screen; it was the saved file that had lost them.
//
// This drives the app on a page carrying a link, a comment and a form field
// over one line, edits that line, saves, and reads the saved file back to
// prove all three are still in it - and that the line really was edited.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-edit-keeps-annotations.mjs
//
// Screenshots land in INKLEAF_SHOTS when it is set, in a temporary folder
// otherwise. Nothing is ever written into /downloads.

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.INKLEAF_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-annots-shots-'));
fs.mkdirSync(shots, { recursive: true });
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-annots-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const OLD = 'Old line of the agreement';
const NEW = 'New line here';
const NOTE = 'Please check this clause';
const URI = 'https://example.com/terms';
const FIELD = 'Guest name';
const VALUE = 'Priya';

// --- the page: one line, with a link, a comment and a form field over it --------

const FIXTURE = `
import sys, os, pikepdf
from pikepdf import Pdf, Dictionary, Name, Array, String

pdf = Pdf.new()
page = pdf.add_blank_page(page_size=(595, 842))
font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica,
                                    Encoding=Name.WinAnsiEncoding))
page.obj['/Resources'] = pdf.make_indirect(Dictionary(Font=Dictionary(F1=font)))
# the line the test edits: x 60-320 at y 700
page.Contents = pdf.make_stream(b"BT /F1 20 Tf 1 0 0 1 60 700 Tm (Old line of the agreement) Tj ET\\n")

link = pdf.make_indirect(Dictionary(
    Type=Name.Annot, Subtype=Name.Link, Rect=[200, 692, 330, 722], Border=[0, 0, 1],
    A=Dictionary(S=Name.URI, URI=String('https://example.com/terms'))))
note = pdf.make_indirect(Dictionary(
    Type=Name.Annot, Subtype=Name.Text, Rect=[250, 698, 270, 718],
    Contents=String('Please check this clause'), T=String('Reviewer'),
    Name=Name.Comment, C=[1.0, 0.82, 0.4]))
widget = pdf.make_indirect(Dictionary(
    Type=Name.Annot, Subtype=Name.Widget, Rect=[230, 692, 330, 722], FT=Name.Tx,
    T=String('Guest name'), V=String('Priya'), F=4, P=page.obj,
    DA=String('/Helv 12 Tf 0 g')))
page.obj['/Annots'] = pdf.make_indirect(Array([link, note, widget]))
pdf.Root['/AcroForm'] = pdf.make_indirect(Dictionary(
    Fields=Array([widget]), DA=String('/Helv 12 Tf 0 g')))
pdf.save(os.path.join(sys.argv[1], 'line.pdf'))
`;

const fixtures = path.join(out, 'fixtures');
fs.mkdirSync(fixtures, { recursive: true });
fs.writeFileSync(path.join(out, 'fixture.py'), FIXTURE);
execFileSync('python3', [path.join(out, 'fixture.py'), fixtures]);
const source = path.join(fixtures, 'line.pdf');

/** The words pdftotext finds in a file. */
const words = (file) => execFileSync('pdftotext', [file, '-']).toString();

/** What a saved file's first page still carries: its annotations and its form fields. */
const carried = (file) => JSON.parse(execFileSync('python3', ['-c', `
import sys, json, pypdf
r = pypdf.PdfReader(sys.argv[1])
annots = []
for a in (r.pages[0].get('/Annots') or []):
    o = a.get_object()
    row = {'subtype': str(o.get('/Subtype', ''))}
    if o.get('/Contents') is not None: row['contents'] = str(o['/Contents'])
    if o.get('/T') is not None: row['name'] = str(o['/T'])
    if o.get('/V') is not None: row['value'] = str(o['/V'])
    action = o.get('/A')
    if action is not None and action.get('/URI') is not None: row['uri'] = str(action['/URI'])
    annots.append(row)
try:
    fields = sorted(str(k) for k in (r.get_fields() or {}))
except Exception:
    fields = []
print(json.dumps({'annots': annots, 'fields': fields}))
`, file]).toString());

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForFunction(() => {
    const doc = window.__inkleaf?.getDoc();
    const viewer = window.__inkleaf?.viewer;
    const first = doc && viewer.views.get(doc.pages[0].id);
    return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
  }, null, { timeout: 30000 });
  await win.waitForTimeout(600);
  return { app, win, errors };
}

/** The point on screen showing this spot of the page, in PDF user space. */
const pos = (win, x, y) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [x, y]);

async function save(win, file) {
  const got = await win.evaluate(async () => {
    const { exportPdf, getDoc } = window.__inkleaf;
    const { bytes, warnings } = await exportPdf(getDoc());
    return { data: Array.from(bytes), warnings };
  });
  fs.writeFileSync(file, Buffer.from(got.data));
  return got.warnings;
}

async function quit(app, win) {
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await win.waitForTimeout(300);
  await app.close();
}

/** Edits the line: double-click it, type the new words, Escape. */
async function editLine(win) {
  const at = await pos(win, 100, 708);
  await win.mouse.dblclick(at.x, at.y);
  await win.waitForSelector('.text-editor', { timeout: 8000 });
  await win.keyboard.press('Control+a');
  await win.keyboard.insertText(NEW);
  await win.waitForTimeout(400);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
}

console.log('A line edited over a link, a comment and a form field');

const before = carried(source);
check('the fixture carries a link', before.annots.some((a) => a.subtype === '/Link' && a.uri === URI), JSON.stringify(before));
check('the fixture carries a comment', before.annots.some((a) => a.subtype === '/Text' && a.contents === NOTE), JSON.stringify(before));
check('the fixture carries a form field', before.annots.some((a) => a.subtype === '/Widget' && a.name === FIELD), JSON.stringify(before));
check('the fixture has the line to edit', words(source).includes(OLD), JSON.stringify(words(source).trim()));

const saved = path.join(out, 'edited.pdf');
const { app, win, errors } = await launch(source);
await editLine(win);

const marks = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.annots(doc.pages[0].id).map((a) => ({ type: a.type, cover: a.cover ?? null, text: a.text ?? null }));
});
const edit = marks.find((m) => m.type === 'replace');
check('the edit is a replace mark over the line', !!edit && edit.text === NEW, JSON.stringify(marks));
const overlaps = (c, r) => !!c && c.x <= r[2] && c.x + c.w >= r[0] && c.y <= r[3] && c.y + c.h >= r[1];
const cover = edit?.cover;
check('its cover reaches the link', overlaps(cover, [200, 692, 330, 722]), JSON.stringify(cover));
check('its cover reaches the comment', overlaps(cover, [250, 698, 270, 718]), JSON.stringify(cover));
check('its cover reaches the form field', overlaps(cover, [230, 692, 330, 722]), JSON.stringify(cover));
await win.screenshot({ path: path.join(shots, 'edited.png') });

const warnings = await save(win, saved);
check('saved with no warnings', warnings.length === 0, warnings.join('; '));
check('no errors on the way', errors.length === 0, errors.join('\n      '));
await quit(app, win);

const after = carried(saved);
const text = words(saved);
check('the line really was edited', text.includes(NEW) && !text.includes(OLD), JSON.stringify(text.trim().slice(0, 120)));
check('the link is still in the saved file', after.annots.some((a) => a.subtype === '/Link' && a.uri === URI), JSON.stringify(after));
check('the comment is still in the saved file', after.annots.some((a) => a.subtype === '/Text' && a.contents === NOTE), JSON.stringify(after));
check('the form field is still in the saved file, with its value', after.annots.some((a) => a.subtype === '/Widget' && a.name === FIELD && a.value === VALUE), JSON.stringify(after));
check('the form still lists the field', after.fields.includes(FIELD), JSON.stringify(after.fields));

// --- and a redaction box still takes them with it -------------------------------
//
// The fix is only about an edit's cover. A redaction box is the opposite case:
// what sits under it must not be left anywhere in the file, so the comments,
// links and form fields it touches still go with it.
{
  const redacted = path.join(out, 'redacted.pdf');
  const { app, win, errors } = await launch(source);
  const got = await win.evaluate(async () => {
    const { getDoc, exportPdf } = window.__inkleaf;
    const doc = getDoc();
    doc.addAnnot(doc.pages[0].id, { id: 'secret-box', type: 'redact', color: '#000000', x: 60, y: 690, w: 300, h: 40 });
    try {
      const { bytes, warnings } = await exportPdf(doc, undefined, { requireCleanUp: true });
      return { data: Array.from(bytes), warnings };
    } catch (err) {
      return { error: String(err?.message ?? err) };
    }
  });
  check('redaction: saved', !!got.data, got.error ?? '');
  if (got.data) fs.writeFileSync(redacted, Buffer.from(got.data));
  check('redaction: no errors on the way', errors.length === 0, errors.join('\n      '));
  await quit(app, win);
  if (got.data) {
    const left = carried(redacted);
    check('redaction: the words under the box are gone', !words(redacted).includes(OLD), JSON.stringify(words(redacted).trim()));
    check('redaction: the link goes with the box', !left.annots.some((a) => a.subtype === '/Link'), JSON.stringify(left));
    check('redaction: the comment goes with the box', !left.annots.some((a) => a.subtype === '/Text'), JSON.stringify(left));
    check('redaction: the form field goes with the box', !left.annots.some((a) => a.subtype === '/Widget') && !left.fields.includes(FIELD), JSON.stringify(left));
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log(`screenshots: ${shots}`);
process.exit(failures ? 1 : 0);
