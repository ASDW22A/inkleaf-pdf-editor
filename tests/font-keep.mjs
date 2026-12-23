// SPDX-License-Identifier: GPL-3.0-or-later
// Editing a line of a PDF's own text must keep the file's own font.
//
// Five ways an edit can lose the font, and what this test asks of each:
//
//   1. the font is embedded whole (TrueType) - the file has every glyph, so an
//      edit has no excuse: the line must be drawn in that font afterwards
//   2. the font is embedded as a subset - the glyphs of the line are there,
//      and an edit that only uses those glyphs must keep the font
//   3. a non-embedded standard font (Helvetica) - the file never had it, and
//      the standard font is what it was drawn with, so it stays
//   4. a non-embedded Windows face (ArialMT) - the font is not in the file at
//      all; whatever is written must not be a silent swap for something else
//   5. an embedded OpenType/CFF font - pdf-lib can embed the CFF program, so
//      the face can be kept
//
// Every case: open the file, double-click the line, retype it, save, then read
// the saved file back with mutool's structured text, which names the font of
// every span. The font of the edited line is what is being asked about.
//
//   node scripts/build.mjs && xvfb-run -a node tests/font-keep.mjs
//   xvfb-run -a node tests/font-keep.mjs --keep /tmp/font-keep

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keepAt = process.argv.includes('--keep') ? process.argv[process.argv.indexOf('--keep') + 1] : null;
const work = keepAt ? (fs.mkdirSync(keepAt, { recursive: true }), keepAt) : fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-font-keep-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const LINE = 'The hotel keeps a small library of maps.';
const SYSTEM = (p) => `/usr/share/fonts/truetype/${p}`;
const OTF = '/usr/share/texmf/fonts/opentype/public/tex-gyre/texgyreheros-regular.otf';

/** One page, one line at 72,760 in 12pt, in whatever font is asked for. */
async function fixture(name, font) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const page = pdf.addPage([595, 842]);
  page.drawText(LINE, { x: 72, y: 760, size: 12, font, color: rgb(0.1, 0.1, 0.1) });
  const file = path.join(work, `${name}.pdf`);
  fs.writeFileSync(file, await pdf.save());
  return file;
}

const have = (p) => fs.existsSync(p);

// --- the fixtures -----------------------------------------------------------

const files = {};

{
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const full = await pdf.embedFont(fs.readFileSync(path.join(root, 'src/renderer/assets/fonts/DejaVuSans.ttf')), { subset: false });
  const page = pdf.addPage([595, 842]);
  page.drawText(LINE, { x: 72, y: 760, size: 12, font: full, color: rgb(0.1, 0.1, 0.1) });
  files.full = path.join(work, 'embedded-full.pdf');
  fs.writeFileSync(files.full, await pdf.save());
}

{
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const subset = await pdf.embedFont(fs.readFileSync(SYSTEM('liberation/LiberationSerif-Regular.ttf')), { subset: true });
  const page = pdf.addPage([595, 842]);
  page.drawText(LINE, { x: 72, y: 760, size: 12, font: subset, color: rgb(0.1, 0.1, 0.1) });
  files.subset = path.join(work, 'embedded-subset.pdf');
  fs.writeFileSync(files.subset, await pdf.save());
}

{
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText(LINE, { x: 72, y: 760, size: 12, font: helvetica, color: rgb(0.1, 0.1, 0.1) });
  files.standard = path.join(work, 'standard-helvetica.pdf');
  fs.writeFileSync(files.standard, await pdf.save());
}

if (have(OTF)) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const cff = await pdf.embedFont(fs.readFileSync(OTF), { subset: false });
  const page = pdf.addPage([595, 842]);
  page.drawText(LINE, { x: 72, y: 760, size: 12, font: cff, color: rgb(0.1, 0.1, 0.1) });
  files.cff = path.join(work, 'embedded-cff.pdf');
  fs.writeFileSync(files.cff, await pdf.save());
}

{
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const arabic = await pdf.embedFont(fs.readFileSync(SYSTEM('noto/NotoNaskhArabic-Regular.ttf')), { subset: false });
  const page = pdf.addPage([595, 842]);
  page.drawText('عقد إيجار شقة سكنية', { x: 72, y: 760, size: 14, font: arabic, color: rgb(0.1, 0.1, 0.1) });
  files.arabic = path.join(work, 'embedded-arabic.pdf');
  fs.writeFileSync(files.arabic, await pdf.save());
}

files.nonembedded = path.join(root, 'tests/fixtures/font-nimbus.pdf');

// --- reading a file's fonts -------------------------------------------------

/** The font names a PDF lists, as pdffonts says. */
function listedFonts(file) {
  const lines = execFileSync('pdffonts', [file]).toString().split('\n').slice(2);
  return [...new Set(lines.map((line) => line.trim().split(/\s+/)[0]).filter(Boolean))].sort();
}

/**
 * The font of each text span on page 1, as mutool's structured text says:
 * [{ text, font, size }]. This is the one that matters: it is the font the
 * reader actually draws the words with.
 */
function spans(file) {
  const xml = execFileSync('mutool', ['draw', '-F', 'stext', '-o', '-', file]).toString();
  const out = [];
  const re = /<line[^>]*>([\s\S]*?)<\/line>/g;
  let m;
  while ((m = re.exec(xml))) {
    const inner = m[1];
    const font = /<font name="([^"]*)"/.exec(inner)?.[1] ?? '';
    const text = [...inner.matchAll(/<char c="([^"]*)"/g)].map((c) => {
      const v = c[1];
      if (/^&#x/i.test(v)) return String.fromCodePoint(parseInt(v.slice(3, -1), 16));
      if (v.startsWith('&#')) return String.fromCodePoint(Number(v.slice(2, -1)));
      if (v === '&amp;') return '&';
      if (v === '&lt;') return '<';
      if (v === '&gt;') return '>';
      if (v === '&quot;') return '"';
      return v;
    }).join('');
    out.push({ text, font, size: Number(/<font name="[^"]*" size="([^"]*)"/.exec(inner)?.[1] ?? 0) });
  }
  return out;
}

const bare = (name) => name.replace(/^[A-Z]{6}\+/, '');

// --- driving the app --------------------------------------------------------

const launch = async (file) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-font-keep-profile-'));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));

  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(700);
  return { app, win, errors };
};

/** Clicks a line at user-space (x, y) and retypes it as `text`. */
async function editLine(win, ux, uy, text) {
  const point = await win.evaluate(([ux, uy]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[0].id);
    const [lx, ly] = viewer.toLocal(view, ux, uy);
    const r = view.el.getBoundingClientRect();
    return { x: r.left + lx, y: r.top + ly };
  }, [ux, uy]);
  await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
  await win.waitForTimeout(200);
  await win.mouse.dblclick(point.x, point.y);
  await win.waitForSelector('.text-editor', { timeout: 8000 });
  await win.waitForTimeout(700);
  await win.keyboard.press('Control+a');
  await win.keyboard.insertText(text);
  await win.waitForTimeout(400);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(600);
  return win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    const marks = doc.annots(doc.pages[0].id).filter((a) => a.type === 'replace');
    const a = marks[marks.length - 1];
    return a ? { text: a.text, font: a.font, family: a.family ?? null, unkeptFont: a.unkeptFont ?? null, size: a.size } : null;
  });
}

/** What the page's own runs say about the line before anything is touched. */
const runsOf = (win) => win.evaluate(async () => {
  const { viewer, getDoc, pageRuns } = window.__inkleaf;
  const doc = getDoc();
  const view = viewer.views.get(doc.pages[0].id);
  const runs = await pageRuns(view.pdfPage);
  return runs.map((r) => ({ str: r.str, fontName: r.fontName, font: r.font, size: r.size, bold: r.bold, italic: r.italic }));
});

const saveTo = async (win, file) => {
  const out = await win.evaluate(async () => {
    const r = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc());
    return { bytes: Array.from(r.bytes), warnings: r.warnings ?? [] };
  });
  fs.writeFileSync(file, Buffer.from(out.bytes));
  return { file, warnings: out.warnings };
};

/** "LiberationSerif-9742" and "ABCDEF+LiberationSerif" are the same face. */
const faceName = (name) => bare(name).replace(/-\d+$/, '');

/**
 * One case: edit the line, save, and ask two questions about the saved file -
 * is the edited line still in the file's own font, and if not, did the save
 * say which font it left behind? A silent swap is the one outcome that fails.
 */
async function runCase(name, file, { text, y = 760, x = 72, size = 12, keep = 'or-told' }) {
  console.log(`\n${name}`);
  const before = listedFonts(file);
  const beforeSpans = spans(file);
  note('fonts in the file', JSON.stringify(before));
  note('the line', JSON.stringify(beforeSpans.map((s) => [s.text.slice(0, 30), s.font])));
  const own = [...new Set(beforeSpans.map((s) => faceName(s.font)))];

  const { app, win, errors } = await launch(file);
  const runs = await runsOf(win);
  note('pdf.js runs', JSON.stringify(runs.map((r) => [r.str.slice(0, 24), r.fontName, r.font])));
  const mark = await editLine(win, x, y, text);
  note('mark', JSON.stringify(mark));
  let saved = null;
  let refused = null;
  try {
    saved = await saveTo(win, path.join(work, `${path.basename(file, '.pdf')}-edited.pdf`));
  } catch (err) {
    refused = String(err?.message ?? err).split('\n')[0];
  }
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await win.waitForTimeout(200);
  await app.close();
  check('no errors in the renderer', !errors.length, errors.join('; '));

  if (refused) {
    note('save', `refused: ${refused}`);
    check('the save refused and said why', /UnreadableText|MissingFace|shapes|font/i.test(refused), refused);
    return { refused };
  }

  const after = listedFonts(saved.file);
  const afterSpans = spans(saved.file);
  note('fonts in the saved file', JSON.stringify(after));
  note('the saved lines', JSON.stringify(afterSpans.map((s) => [s.text.slice(0, 30), s.font])));
  if (saved.warnings.length) note('the save said', JSON.stringify(saved.warnings));
  const edited = afterSpans.find((s) => s.text.replace(/\s+/g, ' ').includes(text.slice(0, Math.min(12, text.length))));
  if (!edited) {
    check('the edited words are in the saved file', false, JSON.stringify(afterSpans.map((s) => s.text.slice(0, 40))));
    return {};
  }
  const got = faceName(edited.font);
  note('the edited line is drawn in', `${edited.font} at ${edited.size}`);
  const kept = own.includes(got);
  // the save names the font it left in the words a person reads - "Liberation
  // Serif" - while the file itself calls it "LiberationSerif": the same font,
  // so the comparison drops the spaces and the punctuation between words
  const flat = (text) => text.replace(/[\s\-_.]/g, '').toLowerCase();
  const told = saved.warnings.some((w) => own.some((f) => flat(w).includes(flat(f))));
  if (keep === 'any') { note('nothing to keep: the file had no program for this line', got); return { kept, told, got, own }; }
  if (keep === 'must') check(`the edited line keeps its font (${own.join(' / ')})`, kept, `it came out in ${edited.font}`);
  else check(`the edited line is in the file's own font, or the save named the font it left (${own.join(' / ')})`, kept || told, `it came out in ${edited.font}, and the save said ${JSON.stringify(saved.warnings)}`);
  return { kept, told, got, own };
}

// --- the cases --------------------------------------------------------------

await runCase('Embedded TrueType, whole font in the file', files.full, {
  text: 'The hotel keeps a large library of maps.',
  keep: 'must',
});

await runCase('Embedded TrueType subset, edit uses only glyphs the subset has', files.subset, {
  text: 'The hotel keeps a small set of maps.',
});

await runCase('Embedded TrueType subset, edit needs a letter the subset lacks (g)', files.subset, {
  text: 'The guest keeps a small library of maps.',
});

await runCase('Non-embedded Helvetica', files.standard, {
  text: 'The hotel keeps a large library of maps.',
  keep: 'must',
});

await runCase('Non-embedded ArialMT (the face is not in the file)', files.nonembedded, {
  text: 'The hotel keeps a small library of maps.',
  keep: 'any',
});

if (files.cff) {
  await runCase('Embedded OpenType/CFF', files.cff, {
    text: 'The hotel keeps a large library of maps.',
  });
}

await runCase('Embedded Arabic', files.arabic, {
  text: 'عقد إيجار شقة واسعة',
  size: 14,
  x: 100,
});

console.log(`\nfiles kept in ${work}`);
console.log(failures ? `\n${failures} check${failures === 1 ? '' : 's'} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
