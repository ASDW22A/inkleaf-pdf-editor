// SPDX-License-Identifier: GPL-3.0-or-later
// Replacing a picture the page itself drew must put the new picture in the
// file: the old picture leaves it, what the app shows after the replace is
// what the saved page draws, and the page is not black where the picture was.
//
// Both ways in are driven here, because they are one promise:
//   - the Edit object tool's panel: Actions > Replace image
//   - the image inspector: a Select click on the picture, then Replace picture…
//
//   node scripts/build.mjs && xvfb-run -a node tests/replace-picture.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-replace-'));
const shots = process.env.INKLEAF_SHOTS ? path.resolve(process.env.INKLEAF_SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });

// photo.pdf draws its picture at 72,300, 450 x 305.36
const box = { x: 72, y: 300, w: 450, h: 305.3571 };

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

/** A plain 300 x 300 red PNG, the replacement picture. */
function redPng() {
  const w = 300, h = 300;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      raw[row + 1 + x * 3] = 220;
      raw[row + 2 + x * 3] = 20;
      raw[row + 3 + x * 3] = 20;
    }
  }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([len, typed, crc]);
  };
  function crc32(buf) {
    let c, crc = 0xffffffff;
    for (let n = 0; n < buf.length; n++) {
      c = (crc ^ buf[n]) & 0xff;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const redPath = path.join(dir, 'red.png');
fs.writeFileSync(redPath, redPng());

/** What the file has, read back: its pictures, and the page as it draws them. */
function readBack(file, spot = box) {
  const script = path.join(dir, 'readback.py');
  fs.writeFileSync(script, `
import sys, json, subprocess, os, hashlib
import pikepdf
from PIL import Image
import numpy as np
file = sys.argv[1]
box = [float(v) for v in sys.argv[2:6]]
pdf = pikepdf.open(file)
images = []
pages = []
def walk(res, prefix='', sink=None):
    xo = res.get('/XObject') if res is not None else None
    if xo is None: return
    for name, obj in xo.items():
        st = obj.get('/Subtype')
        if st == '/Image':
            raw = obj.read_raw_bytes()
            try:
                fv = obj.get('/Filter')
                filt = '/'.join(str(x) for x in fv) if isinstance(fv, pikepdf.Array) else str(fv)
            except Exception:
                filt = '?'
            entry = {'name': prefix + str(name), 'w': int(obj.Width), 'h': int(obj.Height),
                     'filter': filt, 'bytes': len(raw),
                     'md5': hashlib.md5(raw).hexdigest()}
            try:
                im = pikepdf.PdfImage(obj).as_pil_image().convert('RGB')
                a = np.array(im)
                entry['mean'] = [int(v) for v in a.reshape(-1, 3).mean(0)]
                entry['centre'] = [int(v) for v in a[a.shape[0]//2, a.shape[1]//2]]
            except Exception as e:
                entry['decode'] = f'{type(e).__name__}'
            images.append(entry)
            if sink is not None: sink.append(entry)
        elif st == '/Form':
            walk(obj.get('/Resources'), prefix + str(name) + '/', sink)
for p in pdf.pages:
    here = []
    walk(p.Resources, '', here)
    pages.append(here)
page = pdf.pages[0]
W = float(page.MediaBox[2]); H = float(page.MediaBox[3])
out = {'bytes': os.path.getsize(file), 'pages': len(pdf.pages), 'page': [W, H], 'images': images, 'by_page': pages}
subprocess.run(['pdftoppm', '-r', '72', '-f', '1', '-l', '1', '-png', file, '/tmp/rb'], check=True)
im = Image.open('/tmp/rb-1.png').convert('RGB')
def at(ux, uy):
    return list(im.getpixel((int(ux), int(im.size[1] - uy))))
x, y, w, h = box
out['render'] = {
    'size': list(im.size),
    'centre': at(x + w/2, y + h/2),
    'quarter': at(x + w*0.25, y + h*0.25),
    'near_tl': at(x + 4, y + h - 4),
    'near_br': at(x + w - 4, y + 4),
    'left_of': at(x - 4, y + h/2),
    'above': at(x + w/2, y + h + 4),
    'below': at(x + w/2, y - 4),
    'right_of': at(x + w + 4, y + h/2),
}
print(json.dumps(out))
`);
  const out = execFileSync('python3', [script, file, String(spot.x), String(spot.y), String(spot.w), String(spot.h)]).toString();
  return JSON.parse(out);
}

const reddish = (rgb) => rgb[0] > 150 && rgb[1] < 90 && rgb[2] < 90;
const dark = (rgb) => rgb[0] < 40 && rgb[1] < 40 && rgb[2] < 40;
const pale = (rgb) => rgb[0] > 200 && rgb[1] > 200 && rgb[2] > 200;

/** One run of the app on its own copy of the fixture. */
async function open(name) {
  const file = path.join(dir, `${name}.pdf`);
  fs.copyFileSync(path.join(root, 'tests/fixtures/photo.pdf'), file);
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), `inkleaf-replace-${name}-`)) },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForTimeout(1200);
  return { app, win, file, errors };
}

const aim = (win, ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, ux, uy);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [ux, uy]);

const marks = (win) => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.annots(doc.pages[0].id).map((a) => ({
    type: a.type, x: Math.round(a.x), y: Math.round(a.y), w: Math.round(a.w ?? 0), h: Math.round(a.h ?? 0),
    native: !!a.native, cover: a.cover ? [Math.round(a.cover.x), Math.round(a.cover.y), Math.round(a.cover.w), Math.round(a.cover.h)] : null,
  }));
});

/** What the page shows at the middle of where the picture is. */
const onScreen = (win, spot = box) => win.evaluate(([x, y, w, h]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x + w / 2, y + h / 2);
  const el = view.el.getBoundingClientRect();
  const out = [];
  for (const c of [...view.el.querySelectorAll('canvas')]) {
    const cx = Math.round(lx * c.width / el.width), cy = Math.round(ly * c.height / el.height);
    const ctx = c.getContext('2d');
    if (!ctx || cx < 0 || cy < 0 || cx >= c.width || cy >= c.height) continue;
    const d = ctx.getImageData(cx, cy, 1, 1).data;
    out.push([d[0], d[1], d[2]]);
  }
  return out;
}, [spot.x, spot.y, spot.w, spot.h]);

const shot = async (win, name) => {
  const el = await win.$('.page');
  const target = shots ? path.join(shots, `${name}.png`) : path.join(dir, `${name}.png`);
  if (el) await el.screenshot({ path: target });
  return target;
};

/** The panel button whose words are one of these, clicked, with the file picked. */
async function replaceThroughPanel(win, words, picture) {
  const [chooser] = await Promise.all([
    win.waitForEvent('filechooser', { timeout: 8000 }),
    win.evaluate((wanted) => {
      const buttons = [...document.querySelectorAll('.insp-actions button')];
      const button = buttons.find((b) => wanted.some((w) => (b.textContent ?? '').includes(w)));
      if (!button) throw new Error(`no replace button among: ${buttons.map((b) => b.textContent).join(' | ')}`);
      button.click();
    }, words),
  ]);
  await chooser.setFiles(picture);
  await win.waitForTimeout(1500);
}

/** The checks both ways in have to pass, on the saved file. */
function checkSaved(label, before, after, screen, spot = box) {
  console.log(`\n  ${label}: the saved file, read back`);
  console.log(`      before: ${before.bytes} bytes, images ${JSON.stringify(before.images.map((i) => `${i.w}x${i.h} ${i.filter} ${i.bytes}b`))}`);
  console.log(`      after:  ${after.bytes} bytes, images ${JSON.stringify(after.images.map((i) => `${i.w}x${i.h} ${i.filter} ${i.bytes}b`))}`);
  console.log(`      render: ${JSON.stringify(after.render)}`);
  const old = before.by_page[0].find((i) => i.w === 2800 && i.h === 1900);
  const page1 = after.by_page[0] ?? [];
  check('the old photo\'s pixels are gone from the page', !!old && !page1.some((i) => i.md5 === old.md5),
    JSON.stringify(page1.map((i) => `${i.w}x${i.h} ${i.md5}`)));
  const drawn = page1.find((i) => i.w === 300 && i.h === 300);
  check('the page draws the replacement picture', !!drawn, JSON.stringify(page1));
  check('and the picture that was there is not drawn as the photo any more',
    !page1.some((i) => i.w === 2800 && i.h === 1900 && i.mean.some((v) => v > 0)), JSON.stringify(page1.map((i) => [i.w, i.h, i.mean])));
  check('and it is the replacement: 300 x 300', drawn?.w === 300 && drawn?.h === 300, JSON.stringify(drawn));
  check('and its pixels are the red square', drawn && reddish(drawn.centre) && drawn.mean[0] > 150, JSON.stringify(drawn?.mean ?? drawn));
  check('the saved page is not black where the picture was', reddish(after.render.centre) && reddish(after.render.quarter),
    JSON.stringify({ centre: after.render.centre, quarter: after.render.quarter }));
  check('the whole box is the new picture', reddish(after.render.near_tl) && reddish(after.render.near_br),
    JSON.stringify({ near_tl: after.render.near_tl, near_br: after.render.near_br }));
  check('nothing black shows round it', pale(after.render.left_of) && pale(after.render.above) && pale(after.render.below) && pale(after.render.right_of),
    JSON.stringify({ left: after.render.left_of, above: after.render.above, below: after.render.below, right: after.render.right_of }));
  check('what the app showed is the red square', screen.some(reddish), JSON.stringify(screen));
  check('and the app showed no black there', !screen.some(dark), JSON.stringify(screen));
}

const savedBy = async (win) => {
  await win.evaluate(() => { void window.__inkleaf.run('save'); });
  await win.waitForTimeout(2500);
};

const before = readBack(path.join(root, 'tests/fixtures/photo.pdf'));
console.log(`photo.pdf: ${before.bytes} bytes, page ${before.page.join(' x ')}, images ${JSON.stringify(before.images.map((i) => `${i.w}x${i.h} ${i.filter} ${i.bytes}b`))}`);

// --- the Edit object tool's panel ------------------------------------------
console.log('\nEdit object tool: Actions > Replace image');
{
  const { app, win, file, errors } = await open('object');
  await shot(win, '1-before-object');
  await win.evaluate(() => window.__inkleaf.editor.setTool('object'));
  await win.waitForTimeout(400);
  const middle = await aim(win, box.x + box.w / 2, box.y + box.h / 2);
  await win.mouse.move(middle.x, middle.y);
  await win.mouse.down();
  await win.waitForTimeout(150);
  const picked = await win.evaluate(() => {
    const sel = window.__inkleaf.editor.objectSelection;
    return sel ? { kind: sel.kind, w: Math.round(sel.box.w), h: Math.round(sel.box.h) } : null;
  });
  await win.mouse.up();
  await win.waitForTimeout(300);
  check('the press picks the picture', picked?.kind === 'image', JSON.stringify(picked));
  await replaceThroughPanel(win, ['Replace image'], redPath);
  const after = await marks(win);
  console.log(`      marks: ${JSON.stringify(after)}`);
  check('one picture mark stands in its place, with the box that removes the old one',
    after.filter((a) => a.type === 'image').length === 1 && !!after.find((a) => a.type === 'image')?.cover,
    JSON.stringify(after));
  const screen = await onScreen(win);
  await shot(win, '2-after-object');
  await savedBy(win);
  checkSaved('Edit object', before, readBack(file), screen);
  check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
  await closeApp(app);
}

// --- the image inspector ---------------------------------------------------
console.log('\nSelect tool: one click on the picture, then the inspector\'s Replace picture…');
{
  const { app, win, file, errors } = await open('select');
  await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
  await win.waitForTimeout(300);
  const middle = await aim(win, box.x + box.w / 2, box.y + box.h / 2);
  await win.mouse.move(middle.x, middle.y);
  await win.mouse.down();
  await win.mouse.up();
  await win.waitForTimeout(800);
  const clicked = await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    const sel = window.__inkleaf.editor.selection;
    const a = sel && doc.annots(sel.pageId).find((x) => x.id === sel.id);
    return a ? { type: a.type, native: !!a.native } : null;
  });
  check('the click selects the page\'s own picture', clicked?.type === 'image' && clicked.native === true, JSON.stringify(clicked));
  await shot(win, '3-before-select');
  await replaceThroughPanel(win, ['Replace picture'], redPath);
  const after = await marks(win);
  console.log(`      marks: ${JSON.stringify(after)}`);
  const replaced = after.find((a) => a.type === 'image');
  check('the mark stops standing for the page\'s own picture', replaced && replaced.native === false, JSON.stringify(replaced));
  check('and carries the box that takes the old one out', !!replaced?.cover, JSON.stringify(replaced));
  const screen = await onScreen(win);
  await shot(win, '4-after-select');
  await savedBy(win);
  checkSaved('Inspector', before, readBack(file), screen);
  check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
  await closeApp(app);
}


// --- a picture moved first, then replaced ---------------------------------
console.log('\nEdit object: the picture dragged first, then Replace picture…');
{
  const { app, win, file, errors } = await open('moved');
  await win.evaluate(() => window.__inkleaf.editor.setTool('object'));
  await win.waitForTimeout(400);
  const middle = await aim(win, box.x + box.w / 2, box.y + box.h / 2);
  const away = await aim(win, box.x + box.w / 2 + 60, box.y + box.h / 2 - 80);
  await win.mouse.move(middle.x, middle.y);
  await win.mouse.down();
  await win.mouse.move(away.x, away.y, { steps: 8 });
  await win.mouse.up();
  await win.waitForTimeout(900);
  const dragged = (await marks(win)).find((a) => a.type === 'image');
  console.log(`      after the drag: ${JSON.stringify(dragged)}`);
  check('the drag moves the page\'s own picture', dragged?.native === true && Math.abs(dragged.x - (box.x + 60)) < 3, JSON.stringify(dragged));
  await replaceThroughPanel(win, ['Replace picture'], redPath);
  const after = await marks(win);
  console.log(`      after the replace: ${JSON.stringify(after)}`);
  const replaced = after.find((a) => a.type === 'image');
  check('the replacement stays where the picture was dragged to',
    replaced && Math.abs(replaced.x - (box.x + 60)) < 3 && Math.abs(replaced.y - (box.y - 80)) < 3, JSON.stringify(replaced));
  check('and the box that removes the old picture is where the file has it',
    replaced && replaced.cover && Math.abs(replaced.cover[0] - box.x) < 2 && Math.abs(replaced.cover[1] - box.y) < 2, JSON.stringify(replaced?.cover));
  const moved = { x: box.x + 60, y: box.y - 80, w: box.w, h: box.h };
  const screen = await onScreen(win, moved);
  await shot(win, '5-after-moved-replace');
  await savedBy(win);
  checkSaved('Moved then replaced', before, readBack(file, moved), screen, moved);
  // the old box and the new one overlap, so the corner of the old place the
  // new picture does not reach is the one that has to be plain page again
  const left = readBack(file, box);
  check('the part of the old place the new picture does not cover is page again', pale(left.render.near_tl), JSON.stringify(left.render));
  check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
  await closeApp(app);
}

// --- a click that picks a picture up is not an undo step of its own --------
console.log('\nA Select click on a picture, then one Ctrl+Z');
{
  const { app, win, errors } = await open('undo');
  // a stroke of his own, one step
  await win.evaluate(() => window.__inkleaf.editor.setTool('pen'));
  await win.waitForTimeout(300);
  const from = await aim(win, 90, 760), to = await aim(win, 300, 720);
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  await win.mouse.move(to.x, to.y, { steps: 8 });
  await win.mouse.up();
  await win.waitForTimeout(500);
  const drawn = await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.annots(doc.pages[0].id).filter((a) => a.type === 'ink').length;
  });
  check('the stroke is drawn', drawn === 1, `${drawn}`);
  // one click on the picture with Select
  await win.evaluate(() => window.__inkleaf.editor.setTool('select'));
  await win.waitForTimeout(300);
  const middle = await aim(win, box.x + box.w / 2, box.y + box.h / 2);
  await win.mouse.move(middle.x, middle.y);
  await win.mouse.down();
  await win.mouse.up();
  await win.waitForTimeout(800);
  const lifted = await marks(win);
  check('the click picks the picture up', lifted.some((a) => a.type === 'image'), JSON.stringify(lifted));
  // one undo
  await win.evaluate(() => { void window.__inkleaf.run('undo'); });
  await win.waitForTimeout(600);
  const left = await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.annots(doc.pages[0].id).map((a) => a.type);
  });
  check('one Ctrl+Z takes the stroke back', !left.includes('ink'), JSON.stringify(left));
  check('and the click left nothing behind to undo', !left.includes('image'), JSON.stringify(left));
  check('no errors in the renderer', errors.length === 0, errors.join('\n      '));
  await closeApp(app);
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log(`files: ${dir}`);
process.exit(failures ? 1 : 0);
