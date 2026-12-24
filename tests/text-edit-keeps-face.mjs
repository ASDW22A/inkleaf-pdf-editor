// SPDX-License-Identifier: GPL-3.0-or-later
// Editing one word of a line set in an embedded subset font must not change
// the face of the rest of the line.
//
// The file's own font is a subset: it carries only the glyphs the line was set
// in. Type a letter it does not have and the save used to put the whole line
// into a standard font - the screen kept the file's face (a CSS stack falls
// back letter by letter), so the file came out looking nothing like what was
// on screen. Now the letters the subset has stay in it and only the edited run
// is written in the fallback.
//
// The fixture is a real subset: pyftsubset cuts DejaVuSans down to the glyphs
// of one line and the PDF embeds that with an Identity-H Type0 font, a cmap
// and a ToUnicode map, so the line is text and the missing letters are really
// missing from the file.
//
//   node scripts/build.mjs && xvfb-run -a node tests/text-edit-keeps-face.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-face-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const OLD = 'Total due: 18,450 rupees';
// '9' and 'z' are not in the subset; the words either side of them are
const NEW = 'Total due: 99 zzq rupees';

const FIXTURE = `
import sys, os, subprocess
import pikepdf
from pikepdf import Pdf, Dictionary, Name, Array, String
from fontTools.ttLib import TTFont

SRC = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
LINE = "Total due: 18,450 rupees"
out = sys.argv[1]
subset = os.path.join(out, "subset.ttf")
subprocess.run(["pyftsubset", SRC, "--text=" + LINE, "--output-file=" + subset, "--layout-features=*"], check=True)
f = TTFont(subset); cmap = f.getBestCmap(); order = f.getGlyphOrder(); hmtx = f["hmtx"]
upem = f["head"].unitsPerEm
gids = [order.index(cmap[ord(ch)]) for ch in LINE]

pdf = Pdf.new()
page = pdf.add_blank_page(page_size=(595, 842))
raw = open(subset, "rb").read()
ff = pdf.make_stream(raw)
ff.Length1 = len(raw); ff.Length2 = 0; ff.Length3 = 0
desc = pdf.make_indirect(Dictionary(Type=Name.FontDescriptor, FontName=Name("/AAAAAA+DejaVuSans"), Flags=4,
    FontBBox=Array([-1021, -463, 1793, 1232]), ItalicAngle=0, Ascent=928, Descent=-236, CapHeight=729, StemV=80, FontFile2=ff))
w = []
for gid in sorted(set(gids)):
    w.extend([gid, [round(hmtx[order[gid]][0] * 1000 / upem)]])
cid = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.CIDFontType2, BaseFont=Name("/AAAAAA+DejaVuSans"),
    CIDSystemInfo=Dictionary(Registry=String("Adobe"), Ordering=String("Identity"), Supplement=0),
    FontDescriptor=desc, DW=600, W=Array(w), CIDToGIDMap=Name.Identity))
lines = ["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap",
         "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
         "/CMapName /Adobe-Identity-UCS def", "/CMapType 2 def", "1 begincodespacerange", "<0000> <FFFF>", "endcodespacerange"]
pairs = ["<%04X> <%04X>" % (gid, ord(ch)) for ch, gid in zip(LINE, gids)]
lines.append("%d beginbfchar" % len(pairs)); lines.extend(pairs); lines.append("endbfchar")
lines += ["endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end"]
font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type0, BaseFont=Name("/AAAAAA+DejaVuSans"),
    Encoding=Name("/Identity-H"), DescendantFonts=Array([cid]), ToUnicode=pdf.make_stream("\\n".join(lines).encode())))
page.obj["/Resources"] = pdf.make_indirect(Dictionary(Font=Dictionary(F1=font)))
page.Contents = pdf.make_stream(("BT /F1 20 Tf 1 0 0 1 60 700 Tm <%s> Tj ET\\n" % "".join("%04X" % g for g in gids)).encode())
pdf.save(os.path.join(out, "subset-line.pdf"))
`;

fs.writeFileSync(path.join(out, 'fixture.py'), FIXTURE);
execFileSync('python3', [path.join(out, 'fixture.py'), out]);
const source = path.join(out, 'subset-line.pdf');

/** Which font each piece of the page's text is drawn in, read from the file. */
const facesIn = (file) => JSON.parse(execFileSync('python3', ['-c', `
import sys, json, re, pypdf
r = pypdf.PdfReader(sys.argv[1])
page = r.pages[0]
fonts = {str(k): str(v.get_object().get('/BaseFont')) for k, v in (page['/Resources'].get('/Font') or {}).items()}
data = page.get_contents().get_data().decode('latin-1')
used = {}
for m in re.finditer(r'/(\\w+)\\s+[\\d.]+\\s+Tf', data):
    used.setdefault(m.group(1), 0)
    used[m.group(1)] += 1
print(json.dumps({'fonts': fonts, 'drawn': used, 'text': data}))
`, file]).toString());

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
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

const pos = (win, x, y) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [x, y]);

console.log('A line in a subset font, edited and saved');
const saved = path.join(out, 'edited.pdf');
const { app, win, errors } = await launch(source);
const at = await pos(win, 100, 708);
await win.mouse.dblclick(at.x, at.y);
await win.waitForSelector('.text-editor', { timeout: 8000 });
await win.waitForTimeout(1200);
const mark = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const a = doc.annots(doc.pages[0].id).find((x) => x.type === 'replace');
  return a ? { text: a.text, family: a.family ?? null, unkept: a.unkeptFont ?? null } : null;
});
check('the edit took the file’s own font for the line', !!mark && !!mark.family && !mark.unkept, JSON.stringify(mark));

await win.keyboard.press('Control+a');
await win.keyboard.insertText(NEW);
await win.waitForTimeout(600);
await win.keyboard.press('Escape');
await win.waitForTimeout(600);
const warnings = await win.evaluate(async () => {
  const { exportPdf, getDoc } = window.__inkleaf;
  const { bytes, warnings } = await exportPdf(getDoc());
  window.__saved = Array.from(bytes);
  return warnings;
});
fs.writeFileSync(saved, Buffer.from(await win.evaluate(() => window.__saved)));
check('saved', fs.statSync(saved).size > 0);
check('no errors', errors.length === 0, errors.join('\n      '));

const reopened = await win.evaluate(async () => {
  const pdf = await window.__inkleaf.openPdf(new Uint8Array(window.__saved));
  const page = await pdf.getPage(1);
  const runs = await window.__inkleaf.pageRuns(page);
  return runs.map((r) => ({ str: r.str, font: r.fontName }));
});
await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
await app.close();

const faces = facesIn(saved);
const byBase = (needle) => Object.entries(faces.fonts).filter(([, base]) => base.includes(needle)).map(([name]) => name);
const dejavu = byBase('DejaVu');
check('the file still carries the line’s own face', dejavu.length > 0, JSON.stringify(faces.fonts));
check('and the page carries two faces, not one', Object.keys(faces.fonts).length >= 2, JSON.stringify(faces.fonts));
const drawnFaces = Object.keys(faces.fonts).filter((name) => faces.text.includes(`/${name.replace(/^\//, '')} `)).map((name) => faces.fonts[name]);
check('the untouched words are drawn in the file’s own face (DejaVu)', drawnFaces.some((base) => base.includes('DejaVu')), JSON.stringify(drawnFaces));
check('the edited letters are drawn in a face that has them', drawnFaces.some((base) => base.includes('Helvetica')), JSON.stringify(drawnFaces));

const runFont = (needle) => reopened.filter((r) => r.font.includes(needle));
const kept = runFont('DejaVu');
check('reopened: the words either side of the edit are still in the file’s face',
  kept.some((r) => r.str.includes('Total due')), JSON.stringify(reopened));
check('reopened: the edited letters are not', !kept.some((r) => r.str.includes('zzq')), JSON.stringify(kept));
check('reopened: the whole line is still there', reopened.map((r) => r.str).join('').includes('zzq'), JSON.stringify(reopened));
check('the save said nothing about a font switch it did not make', warnings.length === 0, JSON.stringify(warnings));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
