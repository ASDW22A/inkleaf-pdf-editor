// SPDX-License-Identifier: GPL-3.0-or-later
// The real book, not a fixture: MegaGoal 1, the Flip-Flops page he dragged a
// picture on (page 106 of 220). The page draws a 277 x 278 pt photo at
// (313.3, 523.7); the test drags it, saves, and reads the saved file back.
//
//   INKLEAF_MEGAGOAL=<the book.pdf> npm run test:megagoal
//
// The book is his own document and is not in the repository, so without the
// variable the test says what it needs and passes over.
//
// What the saved page must say: the photo drawn once, at the place it was
// dropped, and nothing of it at the place it came from.

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-megagoal-'));
const book = process.env.INKLEAF_MEGAGOAL ?? '/downloads/MegaGoal-1-Student-Book-pages-1-220-65ceee82.pdf';
const PAGE = 106;
/** The photo the page draws, as the file itself has it. */
const PHOTO = { w: 277.5, h: 277.8, x: 313.3 };

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

if (!fs.existsSync(book)) {
  console.log(`The book is not here: ${book}`);
  console.log('Set INKLEAF_MEGAGOAL to the PDF to run this one.');
  process.exit(0);
}

/** Every picture the page draws, with the matrix it is drawn through. */
const PROBE = `
import sys, json, pikepdf, re
pdf = pikepdf.open(sys.argv[1]); page_no = int(sys.argv[2])
page = pdf.pages[page_no - 1]
contents = page.Contents
raw = b''.join(s.read_bytes() for s in contents) if isinstance(contents, pikepdf.Array) else contents.read_bytes()
text = raw.decode('latin-1')
draws = []
for m in re.finditer(r'([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s+cm\\s*/([^\\s/]+)\\s+Do', text):
    a, b, c, d, e, f = [float(x) for x in m.groups()[:6]]
    draws.append({'name': m.group(7), 'x': round(e, 1), 'y': round(f, 1), 'w': round(abs(a), 1), 'h': round(abs(d), 1)})
json.dump({'draws': draws, 'tail': text.strip()[-90:]}, sys.stdout)
`;
const probeScript = path.join(out, 'probe.py');
fs.writeFileSync(probeScript, PROBE);
const drawsIn = (file) => JSON.parse(execFileSync('python3', [probeScript, file, String(PAGE)]).toString()).draws;
/** The page's own photo: the drawing of that size. */
const photos = (draws) => draws.filter((d) => Math.abs(d.w - PHOTO.w) < 3 && Math.abs(d.h - PHOTO.h) < 3);

const launch = async (file) => {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1400, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.getDoc?.(), null, { timeout: 120000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  return { app, win, errors };
};

console.log('MegaGoal 1, page 106: the picture the page draws');
const before = photos(drawsIn(book));
check('the page draws the photo once, where the file has it', before.length === 1 && Math.abs(before[0].x - PHOTO.x) < 2,
  JSON.stringify(before));

const { app, win, errors } = await launch(book);
await win.evaluate((n) => { const { getDoc, viewer } = window.__inkleaf; viewer.scrollToPage(getDoc().pages[n - 1].id, false); }, PAGE);
await win.waitForTimeout(2500);
const box = await win.evaluate((n) => {
  const { getDoc, viewer } = window.__inkleaf;
  const v = viewer.views.get(getDoc().pages[n - 1].id);
  const r = v.el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, PAGE);
const at = (fx, fy) => ({ x: Math.round(box.x + box.w * fx), y: Math.round(box.y + box.h * fy) });

// Edit object, pick the photo, drag it left, the way he did
await win.evaluate(() => window.__inkleaf.editor.setTool('object'));
const from = at(0.78, 0.33);
const to = at(0.62, 0.33);
await win.mouse.move(from.x, from.y);
await win.mouse.down();
await win.mouse.move(to.x, to.y, { steps: 14 });
await win.mouse.up();
await win.waitForTimeout(1200);
await win.screenshot({ path: path.join(out, '1-dragged.png') });

const mark = await win.evaluate((n) => {
  const { getDoc } = window.__inkleaf;
  const p = getDoc().pages[n - 1];
  const a = getDoc().annots(p.id).find((x) => x.type === 'image' && x.native);
  return a ? { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(a.w), h: Math.round(a.h) } : null;
}, PAGE);
check('the photo is picked up as a mark of the page’s own', !!mark, JSON.stringify(mark));
check('and it moved left, not somewhere else', !!mark && mark.x < PHOTO.x - 50, JSON.stringify(mark));

// the save: it has to finish, and it has to finish here, not at a refusal
const saved = path.join(out, 'saved.pdf');
let size = 0;
try {
  // the bytes come back as base64: the app will not write outside the places
  // it was allowed to, and a 14 MB book read back as an array of numbers runs
  // this process out of memory
  const b64 = await win.evaluate(async () => {
    const { getDoc, exportPdf } = window.__inkleaf;
    const out = await exportPdf(getDoc());
    let text = '';
    for (let i = 0; i < out.bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, out.bytes.subarray(i, i + 0x8000));
    return btoa(text);
  });
  fs.writeFileSync(saved, Buffer.from(b64, 'base64'));
  size = fs.statSync(saved).size;
} catch (err) {
  check('the save finishes', false, String(err.message).slice(0, 300));
}
check('the save finishes', size > 1000, size ? `${size} bytes` : 'no bytes');
check('no page errors', errors.length === 0, errors.join(' | '));
await closeApp(app);

if (size > 1000) {
  console.log('the saved file, page 106 read back');
  const after = photos(drawsIn(saved));
  check('the photo is drawn once, not twice', after.length === 1, JSON.stringify(after));
  check('at the place it was dropped', after.length === 1 && Math.abs(after[0].x - mark.x) < 3,
    `drawn at ${after[0]?.x}, dropped at ${mark?.x}`);
  check('and nothing of it is left where it came from', after.every((d) => Math.abs(d.x - PHOTO.x) > 3), JSON.stringify(after));
  check('the page still draws its other pictures', drawsIn(saved).length >= 4, JSON.stringify(drawsIn(saved).map((d) => d.name)));
}

console.log(`\nscreenshots in ${out}`);
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
