// SPDX-License-Identifier: GPL-3.0-or-later
// A picture he placed is resized with the Select tool: eight handles, a corner
// keeps the picture's shape unless Shift is held, a side stretches the one axis
// it runs across, and the saved file keeps the rectangle the screen showed.
// The same picture still resizes with the Edit object tool in the same build,
// so giving Select the handles took nothing away from the main path.
//
//   node scripts/build.mjs && xvfb-run -a node tests/picture-select-resize.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.INKLEAF_SHOTS ?? '/downloads';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-select-resize-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** A blank page with nothing drawn on it: the only picture in the file will be ours. */
async function blankPage(file) {
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 595]);
  fs.writeFileSync(file, await pdf.save());
  return file;
}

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
  }, null, { timeout: 20000 });
  await win.waitForTimeout(600);
  return { app, win, errors };
}

/** Client coordinates of a point in PDF user space on the first page. */
const pos = (win, x, y) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [x, y]);

/** Where the one picture on the page sits, as the app holds it. */
const picture = (win) => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  const a = d.annots(d.pages[0].id).find((x) => x.type === 'image');
  return a ? { id: a.id, x: a.x, y: a.y, w: a.w, h: a.h, native: !!a.native, asset: a.asset } : null;
});

const hoverState = (win) => win.evaluate(() => document.querySelector('.viewport').dataset.hover ?? '');
/** The pointer the page would actually show: the hover state is only half of it. */
const cursorNow = (win) => win.evaluate(() => getComputedStyle(document.querySelector('.viewport')).cursor);

const zoom = (win) => win.evaluate(() => window.__inkleaf.viewer.scale);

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

/**
 * The rectangle the saved file draws its picture at: the `cm` just before the
 * picture's `Do`, read straight out of the page's content stream.
 */
function placement(file) {
  const script = path.join(out, 'read-placement.py');
  fs.writeFileSync(script, `
import re, sys, pikepdf

def mul(m, n):
    a, b, c, d, e, f = m
    A, B, C, D, E, F = n
    return (a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F)

pdf = pikepdf.open(sys.argv[1])
page = pdf.pages[0]
xo = page.get('/Resources', {}).get('/XObject', {})
images = {str(k).lstrip('/') for k, v in dict(xo).items() if str(v.get('/Subtype', '')) == '/Image'}
parts = page.Contents
data = (b''.join(p.read_bytes() for p in parts) if isinstance(parts, pikepdf.Array) else parts.read_bytes()).decode('latin-1')
toks = data.split()
ctm = (1, 0, 0, 1, 0, 0)
stack = []
drawn = []
for i, t in enumerate(toks):
    if t == 'q':
        stack.append(ctm)
    elif t == 'Q':
        ctm = stack.pop() if stack else ctm
    elif t == 'cm':
        # cm puts the new matrix in front of the one already in force
        ctm = mul(tuple(float(v) for v in toks[i - 6:i]), ctm)
    elif t == 'Do':
        name = toks[i - 1].lstrip('/')
        if name in images:
            drawn.append((name, ctm))
if not drawn:
    print('')
else:
    name, m = drawn[-1]
    print(name, ' '.join(repr(v) for v in m))
`);
  const line = execFileSync('python3', [script, file]).toString().trim();
  if (!line) return null;
  const [, ...nums] = line.split(/\s+/);
  const [a, b, c, d, e, f] = nums.map(Number);
  // the picture's place in the page, with every `cm` before its `Do` composed:
  // an unturned picture comes out as [w 0 0 h x y]
  return { w: Math.hypot(a, b), h: Math.hypot(c, d), x: e, y: f };
}

const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const rectText = (r) => `x ${r.x.toFixed(1)} y ${r.y.toFixed(1)} w ${r.w.toFixed(1)} h ${r.h.toFixed(1)}`;

// --- placing the picture, with Select -------------------------------------------

console.log('Select resizing a picture he placed');
const base = await blankPage(path.join(out, 'blank.pdf'));
const screenBox = path.join(out, 'screen-box.json');
let saved1 = path.join(out, 'select-resized.pdf');
{
  const { app, win, errors } = await launch(base);

  // a picture placed through the app itself: paste one onto the page
  await app.evaluate(async ({ clipboard, nativeImage }) => {
    const bitmap = Buffer.alloc(192 * 96 * 4);
    for (let i = 0; i < bitmap.length; i += 4) { bitmap[i] = 30; bitmap[i + 1] = 120; bitmap[i + 2] = 220; bitmap[i + 3] = 255; }
    const png = nativeImage.createFromBitmap(bitmap, { width: 192, height: 96 }).toPNG();
    await clipboard.write([new (process.mainModule.require('electron').ClipboardItem)({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  });
  await win.locator('.page').first().click({ position: { x: 40, y: 40 } });
  await win.keyboard.press('Control+v');
  await win.waitForFunction(() => {
    const d = window.__inkleaf.getDoc();
    return d.annots(d.pages[0].id).some((a) => a.type === 'image');
  }, null, { timeout: 8000 });
  await win.waitForTimeout(500);
  const placed = await picture(win);
  check('a picture is placed on the page', !!placed && !placed.native, JSON.stringify(placed));

  // Select, and a click on the picture picks it
  await win.click('#rail [data-tool="select"]');
  const centre = await pos(win, placed.x + placed.w / 2, placed.y + placed.h / 2);
  await win.mouse.click(centre.x, centre.y);
  await win.waitForTimeout(300);
  check('Select picks the picture up', await win.evaluate((id) => window.__inkleaf.editor.selectedId() === id, placed.id));

  // the box round the picture, with its handles: a picture 144 by 72 points is
  // 206 by 103 pixels at 100%
  await win.screenshot({ path: path.join(shots, 'select-handles.png') });
  // a close-up of the picture, so the eight handles are easy to count
  const topLeft = await pos(win, placed.x, placed.y + placed.h);
  const bottomRight = await pos(win, placed.x + placed.w, placed.y);
  await win.screenshot({ path: path.join(shots, 'select-handles-close.png'), clip: {
    x: Math.max(0, Math.min(topLeft.x, bottomRight.x) - 40),
    y: Math.max(0, Math.min(topLeft.y, bottomRight.y) - 40),
    width: Math.abs(bottomRight.x - topLeft.x) + 80,
    height: Math.abs(bottomRight.y - topLeft.y) + 80,
  } });

  // --- the eight handles, and what each one says it does
  const corners = [
    ['top-left', 0, placed.x, placed.y + placed.h, 'handle-nwse'],
    ['top-right', 1, placed.x + placed.w, placed.y + placed.h, 'handle-nesw'],
    ['bottom-left', 2, placed.x, placed.y, 'handle-nesw'],
    ['bottom-right', 3, placed.x + placed.w, placed.y, 'handle-nwse'],
  ];
  const sides = [
    ['bottom side', 4, placed.x + placed.w / 2, placed.y, 'handle-ns'],
    ['right side', 5, placed.x + placed.w, placed.y + placed.h / 2, 'handle-ew'],
    ['top side', 6, placed.x + placed.w / 2, placed.y + placed.h, 'handle-ns'],
    ['left side', 7, placed.x, placed.y + placed.h / 2, 'handle-ew'],
  ];
  const cursorFor = { 'handle-nwse': 'nwse-resize', 'handle-nesw': 'nesw-resize', 'handle-ns': 'ns-resize', 'handle-ew': 'ew-resize' };
  const gripReport = [];
  for (const [name, , ux, uy, want] of [...corners, ...sides]) {
    const p = await pos(win, ux, uy);
    await win.mouse.move(p.x, p.y);
    await win.waitForTimeout(90);
    const got = await hoverState(win);
    const cursor = await cursorNow(win);
    gripReport.push(`${name}: ${got} (${cursor})`);
    check(`the ${name} handle says ${want}`, got === want, `${name}: ${got}`);
    check(`and the pointer over it is ${cursorFor[want]}`, cursor === cursorFor[want], `${name}: ${cursor}`);
  }

  // no turning knob in Select: above the top edge, where Edit object's knob is
  const above = await pos(win, placed.x + placed.w / 2, placed.y + placed.h + 26 / (await zoom(win)));
  await win.mouse.move(above.x, above.y);
  await win.waitForTimeout(150);
  check('Select offers no turning handle', (await hoverState(win)) !== 'turn', await hoverState(win));

  // --- a corner keeps the picture's shape
  const scale = await zoom(win);
  const ratio = placed.w / placed.h;
  const br = await pos(win, placed.x + placed.w, placed.y);
  await win.mouse.move(br.x, br.y);
  await win.mouse.down();
  await win.mouse.move(br.x + 80, br.y - 20, { steps: 10 });
  await win.mouse.up();
  await win.waitForTimeout(400);
  const grown = await picture(win);
  check('a corner drag resizes the picture', grown.w > placed.w + 10 && grown.h > placed.h + 5, `${rectText(placed)} -> ${rectText(grown)}`);
  check('and keeps its shape', near(grown.w / grown.h, ratio, 0.02), `ratio ${ratio.toFixed(3)} -> ${(grown.w / grown.h).toFixed(3)}`);
  // the handle held is the bottom-right one, so the corner that must not move
  // is the one across from it: the left side, and the top of the box
  const farHeld = (now, was) => near(now.x, was.x, 1.5) && near(now.y + now.h, was.y + was.h, 1.5);
  check('with the corner across from it held still', farHeld(grown, placed), `${rectText(placed)} -> ${rectText(grown)}`);
  await win.screenshot({ path: path.join(shots, 'select-corner-aspect.png') });

  // --- Shift frees it
  const br2 = await pos(win, grown.x + grown.w, grown.y);
  await win.keyboard.down('Shift');
  await win.mouse.move(br2.x, br2.y);
  await win.mouse.down();
  await win.mouse.move(br2.x + 20, br2.y - 90, { steps: 10 });
  await win.mouse.up();
  await win.keyboard.up('Shift');
  await win.waitForTimeout(400);
  const freed = await picture(win);
  check('Shift and a corner drag frees the shape', Math.abs(freed.w / freed.h - grown.w / grown.h) > 0.1,
    `ratio ${(grown.w / grown.h).toFixed(3)} -> ${(freed.w / freed.h).toFixed(3)}`);
  check('and the corner across from it still holds', farHeld(freed, grown), `${rectText(grown)} -> ${rectText(freed)}`);
  await win.screenshot({ path: path.join(shots, 'select-corner-shift.png') });

  // --- a side stretches one axis only
  const before = await picture(win);
  const right = await pos(win, before.x + before.w, before.y + before.h / 2);
  await win.mouse.move(right.x, right.y);
  await win.mouse.down();
  await win.mouse.move(right.x + 60, right.y + 30, { steps: 10 });
  await win.mouse.up();
  await win.waitForTimeout(400);
  const stretched = await picture(win);
  check('the right side stretches the picture across', near(stretched.w, before.w + 60 / scale, 2), `${rectText(before)} -> ${rectText(stretched)}`);
  check('and leaves its height exactly as it was', near(stretched.h, before.h, 0.5), `${before.h.toFixed(2)} -> ${stretched.h.toFixed(2)}`);
  check('the side opposite stays put', near(stretched.x, before.x, 0.5) && near(stretched.y, before.y, 0.5), rectText(stretched));
  await win.screenshot({ path: path.join(shots, 'select-side-stretch.png') });

  // --- moved with Select, it stays where it was put
  const body = await pos(win, stretched.x + stretched.w / 2, stretched.y + stretched.h / 2);
  await win.mouse.move(body.x, body.y);
  await win.mouse.down();
  await win.mouse.move(body.x - 40, body.y - 30, { steps: 10 });
  await win.mouse.up();
  await win.waitForTimeout(600);
  const moved = await picture(win);
  check('Select still moves the picture', near(moved.x, stretched.x - 40 / scale, 2) && near(moved.y, stretched.y + 30 / scale, 2),
    `${rectText(stretched)} -> ${rectText(moved)}`);
  check('and it keeps the size it was given', near(moved.w, stretched.w, 0.5) && near(moved.h, stretched.h, 0.5), rectText(moved));
  await win.waitForTimeout(500);
  const settled = await picture(win);
  check('and it is still there a moment later', rectText(settled) === rectText(moved), `${rectText(moved)} then ${rectText(settled)}`);
  await win.screenshot({ path: path.join(shots, 'select-moved.png') });

  fs.writeFileSync(screenBox, JSON.stringify({ select: moved }));
  check('saved', (await save(win, saved1)).length === 0);
  check('no errors', errors.length === 0, errors.join('\n      '));
  await quit(app, win);
}

// --- the file keeps the rectangle the screen showed ------------------------------

{
  const onScreen = JSON.parse(fs.readFileSync(screenBox, 'utf8')).select;
  const rect = placement(saved1);
  check('the saved file draws the picture where the screen showed it', !!rect
    && near(rect.x, onScreen.x, 1) && near(rect.y, onScreen.y, 1)
    && near(rect.w, onScreen.w, 1) && near(rect.h, onScreen.h, 1),
    `screen ${rectText(onScreen)} file ${rect ? rectText(rect) : 'nothing drawn'}`);
  const reopened = await launch(saved1);
  await reopened.win.waitForTimeout(800);
  const back = await picture(reopened.win);
  check('reopened, the picture comes back where it was saved', !!back
    && near(back.x, onScreen.x, 1) && near(back.y, onScreen.y, 1)
    && near(back.w, onScreen.w, 1) && near(back.h, onScreen.h, 1),
    `saved ${rectText(onScreen)} reopened ${back ? rectText(back) : 'gone'}`);
  check('no errors on reopening', reopened.errors.length === 0, reopened.errors.join('\n      '));
  await quit(reopened.app, reopened.win);
}

// --- and the Edit object tool still resizes the same picture ---------------------

console.log('\nEdit object resizing the same picture, same build');
const saved2 = path.join(out, 'object-resized.pdf');
{
  const { app, win, errors } = await launch(saved1);
  await win.waitForTimeout(600);
  const start = await picture(win);
  await win.click('#rail [data-tool="object"]');
  const centre = await pos(win, start.x + start.w / 2, start.y + start.h / 2);
  await win.mouse.click(centre.x, centre.y);
  await win.waitForTimeout(300);
  check('Edit object picks the picture up', await win.evaluate((id) => window.__inkleaf.editor.selectedId() === id, start.id));

  // its four corners, and the turning knob above the top edge
  const cornerState = [];
  for (const [ux, uy] of [[start.x, start.y], [start.x + start.w, start.y], [start.x, start.y + start.h], [start.x + start.w, start.y + start.h]]) {
    const p = await pos(win, ux, uy);
    await win.mouse.move(p.x, p.y);
    await win.waitForTimeout(90);
    cornerState.push(await hoverState(win));
  }
  // Edit object's corners say their own diagonal now, the way Select's do
  check('its four corners still resize', cornerState.every((s) => s.startsWith('handle')), JSON.stringify(cornerState));
  const knob = await pos(win, start.x + start.w / 2, start.y + start.h + 26 / (await zoom(win)));
  await win.mouse.move(knob.x, knob.y);
  await win.waitForTimeout(150);
  check('and its turning knob is still there', (await hoverState(win)) === 'turn', await hoverState(win));
  await win.screenshot({ path: path.join(shots, 'edit-object-handles.png') });

  const br = await pos(win, start.x + start.w, start.y);
  await win.mouse.move(br.x, br.y);
  await win.mouse.down();
  await win.mouse.move(br.x + 70, br.y - 30, { steps: 10 });
  await win.mouse.up();
  await win.waitForTimeout(400);
  const resized = await picture(win);
  check('a corner drag resizes it, keeping its shape', resized.w > start.w + 10 && near(resized.w / resized.h, start.w / start.h, 0.02),
    `${rectText(start)} -> ${rectText(resized)}`);
  check('with the corner across from it held still', near(resized.x, start.x, 1.5) && near(resized.y + resized.h, start.y + start.h, 1.5),
    `${rectText(start)} -> ${rectText(resized)}`);

  const onScreen = resized;
  check('saved', (await save(win, saved2)).length === 0);
  check('no errors', errors.length === 0, errors.join('\n      '));
  await quit(app, win);

  const rect = placement(saved2);
  check('the file keeps the rectangle Edit object showed', !!rect
    && near(rect.x, onScreen.x, 1) && near(rect.y, onScreen.y, 1)
    && near(rect.w, onScreen.w, 1) && near(rect.h, onScreen.h, 1),
    `screen ${rectText(onScreen)} file ${rect ? rectText(rect) : 'nothing drawn'}`);

  const reopened = await launch(saved2);
  await reopened.win.waitForTimeout(800);
  const back = await picture(reopened.win);
  check('reopened, Edit object’s rectangle is the one on screen', !!back
    && near(back.x, onScreen.x, 1) && near(back.y, onScreen.y, 1)
    && near(back.w, onScreen.w, 1) && near(back.h, onScreen.h, 1),
    `saved ${rectText(onScreen)} reopened ${back ? rectText(back) : 'gone'}`);
  check('no errors on reopening', reopened.errors.length === 0, reopened.errors.join('\n      '));
  await quit(reopened.app, reopened.win);
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
