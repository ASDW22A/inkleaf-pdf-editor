// SPDX-License-Identifier: GPL-3.0-or-later
// Deleting a picture leaves the page, not a hole of some colour.
//
// The box a deleted picture carries takes the picture out of the file. What is
// under the picture is what the page showed there, so that is what the saved
// page has to show: the picture used to be blanked to black, which is a black
// rectangle on any page that is not black. Three pages, because a picture is
// not always the same thing: one opaque, one with a soft mask, and one on a
// coloured band. Each is deleted, saved, and read back in a reader that is not
// this app (poppler), at the middle of the picture and at a point of the page
// beside it: the two have to be the same colour.
//
//   node scripts/build.mjs && xvfb-run -a node tests/picture-removal-shows-page.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-hole-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- the pages ------------------------------------------------------------------
// 500 x 600, a picture at (100, 300) 200 x 200, and a point beside it that is
// the colour the page shows where the picture is not: (350, 400).

const PAGE = [500, 600];
const PICTURE = [100, 300, 200, 200];
const BESIDE = [350, 400];
const MIDDLE = [200, 400];

const FIXTURE = `
import sys, os, pikepdf
from pikepdf import Pdf, Dictionary, Name

def image(pdf, w, h, rgb, with_mask=False):
    mask = None
    if with_mask:
        mask = pdf.make_stream(bytes([255]) * (w * h), Width=w, Height=h,
            ColorSpace=Name.DeviceGray, BitsPerComponent=8, Type=Name.XObject, Subtype=Name.Image)
    d = dict(Width=w, Height=h, ColorSpace=Name.DeviceRGB, BitsPerComponent=8,
             Type=Name.XObject, Subtype=Name.Image)
    if mask is not None:
        d['SMask'] = pdf.make_indirect(mask)
    return pdf.make_stream(bytes(rgb) * (w * h), **d)

def page_with(where, band):
    pdf = Pdf.new()
    page = pdf.add_blank_page(page_size=(500, 600))
    font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding))
    pic = image(pdf, 200, 200, [220, 30, 30], with_mask=where == 'masked')
    page.obj['/Resources'] = pdf.make_indirect(Dictionary(XObject=Dictionary(Im0=pic), Font=Dictionary(F1=font)))
    content = b''
    if band == 'whole':
        content += b'0.9 0.89 0.96 rg 0 0 500 600 re f\\n'
    elif band == 'stripe':
        content += b'0.85 0.93 0.85 rg 0 200 500 250 re f\\n'
    content += b'BT /F1 24 Tf 1 0 0 1 30 520 Tm (WORDS UNDER THE PICTURE) Tj ET\\n'
    content += b'q 200 0 0 200 100 300 cm /Im0 Do Q\\n'
    page.Contents = pdf.make_stream(content)
    return pdf

for name, where, band in [('opaque.pdf', 'opaque', 'whole'), ('masked.pdf', 'masked', 'whole'), ('band.pdf', 'opaque', 'stripe')]:
    page_with(where, band).save(os.path.join(sys.argv[1], name))
`;

execFileSync('python3', ['-c', FIXTURE, out]);
const cases = [
  { name: 'opaque', file: path.join(out, 'opaque.pdf'), what: 'an opaque picture on a coloured page' },
  { name: 'masked', file: path.join(out, 'masked.pdf'), what: 'a picture with a soft mask on a coloured page' },
  { name: 'band', file: path.join(out, 'band.pdf'), what: 'a picture on a coloured band' },
];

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
  await win.setViewportSize({ width: 1100, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  // the tools live on the rail, which the ribbon covers on a wide window
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForFunction(() => {
    const doc = window.__inkleaf?.getDoc();
    const viewer = window.__inkleaf?.viewer;
    const first = doc && viewer.views.get(doc.pages[0].id);
    return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
  }, null, { timeout: 30000 });
  await win.waitForTimeout(500);
  return { app, win, errors };
}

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
    const { bytes } = await exportPdf(getDoc());
    return Array.from(bytes);
  });
  fs.writeFileSync(file, Buffer.from(got));
}

async function quit(app, win) {
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await win.waitForTimeout(200);
  await app.close();
}

/** One page of a file as grey bytes, read by poppler rather than by this app. */
function grey(file, page) {
  const prefix = path.join(out, `grey-${page}-${Math.random().toString(36).slice(2)}`);
  execFileSync('pdftoppm', ['-gray', '-r', '72', '-f', String(page), '-l', String(page), file, prefix]);
  const dir = path.dirname(prefix);
  const name = fs.readdirSync(dir).find((n) => n.startsWith(path.basename(prefix)) && n.endsWith('.pgm'));
  const raw = fs.readFileSync(path.join(dir, name));
  fs.unlinkSync(path.join(dir, name));
  // P5 <width> <height> <maxval> then one byte a pixel
  const fields = [];
  let i = 0;
  while (fields.length < 4) {
    while (i < raw.length && (raw[i] === 0x20 || raw[i] === 0x0a || raw[i] === 0x0d || raw[i] === 0x09)) i++;
    if (raw[i] === 0x23) { while (raw[i] !== 0x0a) i++; continue; }
    const start = i;
    while (i < raw.length && raw[i] > 0x20) i++;
    fields.push(raw.slice(start, i).toString());
  }
  i++;
  const w = Number(fields[1]);
  const h = Number(fields[2]);
  return (x, y) => raw[i + (h - 1 - y) * w + x];
}

/** Where the page keeps what is not the picture, and where the picture was. */
const colours = (file) => {
  const at = grey(file, 1);
  return { beside: at(BESIDE[0], BESIDE[1]), middle: at(MIDDLE[0], MIDDLE[1]) };
};

console.log('A deleted picture leaves the page');

for (const c of cases) {
  console.log(`\n${c.what}`);
  const before = colours(c.file);
  check('the picture is there before it is deleted', before.middle !== before.beside,
    `beside ${before.beside}, middle ${before.middle}`);

  const { app, win, errors } = await launch(c.file);
  await win.click('#rail [data-tool="object"]');
  await win.waitForTimeout(200);
  const at = await pos(win, MIDDLE[0], MIDDLE[1]);
  await win.mouse.click(at.x, at.y);
  await win.waitForFunction(() => !!window.__inkleaf.editor.objectSelection, null, { timeout: 8000 });
  const picked = await win.evaluate(() => window.__inkleaf.editor.objectSelection.kind);
  check('the picture is picked', picked === 'image', JSON.stringify(picked));
  const deleted = await win.evaluate(() => window.__inkleaf.editor.deleteObject());
  check('the picture is deleted', deleted === true);
  await win.waitForTimeout(500);

  // on screen, where the picture was, before anything is saved
  const shown = await win.evaluate(([x, y]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[0].id);
    const [lx, ly] = viewer.toLocal(view, x, y);
    const canvas = view.base;
    const ctx = canvas.getContext('2d');
    const dpr = canvas.width / view.el.getBoundingClientRect().width;
    const p = ctx.getImageData(Math.round(lx * dpr), Math.round(ly * dpr), 1, 1).data;
    return [p[0], p[1], p[2]];
  }, MIDDLE);

  const saved = path.join(out, `${c.name}-saved.pdf`);
  await save(win, saved);
  check('saved', fs.existsSync(saved) && fs.statSync(saved).size > 500);
  check('no errors', errors.length === 0, errors.join('\n      '));
  await quit(app, win);

  // the saved file, in a reader that is not this app
  const after = colours(saved);
  check('the saved page shows the page where the picture was', after.middle === after.beside,
    `beside ${after.beside}, middle ${after.middle} (screen showed ${shown.join(',')})`);
  check('and it is not a black box', after.middle > 30, String(after.middle));
  check('and it is not a white box where the page is coloured', after.beside < 250 || after.middle < 250,
    `beside ${after.beside}, middle ${after.middle}`);

  // opened again, the page still shows the page
  const again = await launch(saved);
  await again.win.screenshot({ path: path.join(out, `${c.name}-reopened.png`) });
  check('opened again, no errors', again.errors.length === 0, again.errors.join('\n      '));
  await quit(again.app, again.win);
  const reopened = colours(saved);
  check('and it is still the page', reopened.middle === reopened.beside,
    `beside ${reopened.beside}, middle ${reopened.middle}`);
}

console.log(failures ? `\n${failures} check(s) failed. Files kept in ${out}` : '\nAll good.');
process.exit(failures ? 1 : 0);
