// SPDX-License-Identifier: GPL-3.0-or-later
// Redaction and the comments on the page:
//
//   * a drag that starts on a sticky note's icon draws the redaction box like
//     a drag anywhere else (the note doesn't take the drag), and
//   * a reply that no box covers is still in the saved file, even when the
//     comment it replies to was covered and is gone.
//
//   node scripts/build.mjs && xvfb-run -a node tests/redact-notes.mjs
//
// tests/fixtures/redact-hidden.pdf holds every carrier a redaction has to
// empty: plain text (DIRECTSECRET), ActualText (ALTSECRET), a Form XObject
// (XOBJSECRET), a FreeText note (ANNOTSECRET), a sticky note with a pop-up
// (STICKYSECRET) and its reply (REPLYSECRET), a form field, and two lines that
// are not covered at all (PUBLICTEXT, KEPTNOTE).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFArray, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-redact-notes-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/redact-hidden.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
win.on('pageerror', (e) => console.log('  page error:', e.message));
await win.setViewportSize({ width: 1280, height: 860 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(800);

const annots = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.annots(doc.pages[0].id).map((a) => ({ id: a.id, type: a.type, x: a.x, y: a.y, w: a.w, h: a.h, text: a.text }));
});

/** Where a note's icon is on screen, scrolled into the middle of the window. */
const noteOnScreen = (text) => win.evaluate((text) => {
  const { viewer, getDoc } = window.__inkleaf;
  const doc = getDoc();
  const view = viewer.views.get(doc.pages[0].id);
  const note = doc.annots(doc.pages[0].id).find((a) => a.type === 'note' && a.text === text);
  if (!note) return null;
  const [lx, ly] = viewer.toLocal(view, note.x + note.w / 2, note.y + note.h / 2);
  const r0 = view.el.getBoundingClientRect();
  const c = viewer.container.getBoundingClientRect();
  viewer.container.scrollTop += (r0.top + ly) - (c.top + c.height / 2);
  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const r = view.el.getBoundingClientRect();
    done({ x: r.left + lx, y: r.top + ly });
  })));
}, text);

const drag = async (x, y, dx, dy) => {
  await win.mouse.move(x, y);
  await win.mouse.down();
  for (let i = 1; i <= 10; i++) await win.mouse.move(x + (dx * i) / 10, y + (dy * i) / 10);
  await win.mouse.up();
  await win.waitForTimeout(250);
};

// --- a drag that starts on a note's icon draws the box -----------------------
console.log('the Redact tool on a note icon');
for (const text of ['Sticky: STICKYSECRET', 'Reply: REPLYSECRET', 'Kept: KEPTNOTE']) {
  const before = await annots();
  const spot = await noteOnScreen(text);
  check(`the note “${text}” is on screen`, !!spot);
  if (!spot) continue;
  await win.evaluate(() => window.__inkleaf.editor.setTool('redact'));
  await win.waitForTimeout(100);
  await drag(spot.x, spot.y, 60, 40);
  const after = await annots();
  const boxes = after.filter((a) => a.type === 'redact');
  const wasThere = before.filter((a) => a.type === 'redact').length;
  check(`a redaction box is drawn from a drag on “${text}”`, boxes.length === wasThere + 1, JSON.stringify(after.map((a) => a.type)));
  const note = after.find((a) => a.type === 'note' && a.text === text);
  const was = before.find((a) => a.type === 'note' && a.text === text);
  check(`the note itself stays where it was`, note && was && note.x === was.x && note.y === was.y);
  check('the Redact tool is still in hand', (await win.evaluate(() => window.__inkleaf.editor.tool)) === 'redact');
}

// start the save from the file as it came, without the boxes above
const clearBoxes = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const pageId = doc.pages[0].id;
  for (const a of doc.annots(pageId)) if (a.type === 'redact') doc.removeAnnot(pageId, a.id);
  doc.commit();
});
await clearBoxes();

// --- save: what the boxes cover is gone, what they don't is kept -------------
console.log('the saved file');
await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const pageId = doc.pages[0].id;
  const box = (id, x, y, w, h) => doc.addAnnot(pageId, { id, type: 'redact', x, y, w, h, color: '#000000' });
  box('r-text', 72, 695, 230, 45);   // DIRECTSECRET and its ActualText ALTSECRET
  box('r-free', 72, 640, 228, 20);   // the FreeText note, ANNOTSECRET
  box('r-sticky', 320, 700, 20, 20); // the sticky note, STICKYSECRET (and its reply's parent)
  doc.commit();
});
const saved = await win.evaluate(async () => {
  const { getDoc, exportPdf } = window.__inkleaf;
  const out = await exportPdf(getDoc());
  return Array.from(out.bytes);
});
const file = path.join(profile, 'saved.pdf');
fs.writeFileSync(file, Buffer.from(saved));

const pdf = await PDFDocument.load(fs.readFileSync(file));
const page = pdf.getPages()[0];
const annotsIn = (page) => {
  const list = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  const found = [];
  if (!list) return found;
  for (let i = 0; i < list.size(); i++) {
    const d = list.lookupMaybe(i, PDFDict);
    if (!d) continue;
    const kind = d.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText();
    const rect = d.lookupMaybe(PDFName.of('Rect'), PDFArray);
    const contents = d.get(PDFName.of('Contents'));
    found.push({
      kind,
      rect: rect ? [0, 1, 2, 3].map((k) => Number(rect.get(k).toString())) : null,
      contents: contents instanceof PDFHexString || contents instanceof PDFString ? contents.decodeText() : '',
    });
  }
  return found;
};
const kept = annotsIn(page);
console.log('  comments and fields kept:', JSON.stringify(kept.map((a) => `${a.kind}:${a.contents}`)));

const reply = kept.find((a) => a.contents === 'Reply: REPLYSECRET');
check('the reply no box covers is still in the file', !!reply, JSON.stringify(kept));
check('and it is still where it was', !!reply && reply.rect[0] === 500 && reply.rect[1] === 100, JSON.stringify(reply));
check('the comment outside every box is still there', kept.some((a) => a.contents === 'Kept: KEPTNOTE'));
check('the sticky note under the box is gone', !kept.some((a) => a.contents === 'Sticky: STICKYSECRET'));
check('the FreeText note under the box is gone', !kept.some((a) => a.contents === 'Note: ANNOTSECRET'));
check('the form field outside the boxes is still there', kept.some((a) => a.kind === 'Widget'));

// every stream in the file, decoded, so a secret can't hide in a compressed one
const text = [];
const walk = (obj, seen) => {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return;
  seen.add(obj);
  if (obj instanceof PDFRawStream) {
    let bytes;
    try { bytes = decodePDFRawStream(obj).decode(); } catch { bytes = obj.getContents(); }
    text.push(Buffer.from(bytes).toString('latin1'));
    walk(obj.dict, seen);
    return;
  }
  if (obj instanceof PDFHexString || obj instanceof PDFString) { text.push(obj.decodeText()); return; }
  if (obj instanceof PDFDict) { for (const [, v] of obj.entries()) walk(v, seen); return; }
  if (obj instanceof PDFArray) { for (let i = 0; i < obj.size(); i++) walk(obj.get(i), seen); return; }
  if (typeof obj.toString === 'function') text.push(obj.toString());
};
walk(pdf.context.trailerInfo.Root, new Set());
// the page's own drawing, decoded whether or not the walk reached it
const contents = page.node.Contents();
const streams = contents instanceof PDFArray
  ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i, PDFRawStream))
  : [contents];
for (const stream of streams) {
  if (!(stream instanceof PDFRawStream)) continue;
  try { text.push(Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')); }
  catch { try { text.push(zlib.inflateSync(Buffer.from(stream.getContents())).toString('latin1')); } catch { text.push(Buffer.from(stream.getContents()).toString('latin1')); } }
}
// the words of the comments themselves
for (const a of kept) text.push(a.contents);
const raw = fs.readFileSync(file).toString('latin1');
const whole = raw + '\n' + text.join('\n');
for (const secret of ['DIRECTSECRET', 'ALTSECRET', 'STICKYSECRET', 'ANNOTSECRET']) {
  check(`${secret} is gone from every stream`, !whole.includes(secret), whole.slice(Math.max(0, whole.indexOf(secret) - 60), whole.indexOf(secret) + 40));
}
for (const keptWord of ['PUBLICTEXT', 'KEPTNOTE']) {
  check(`${keptWord} outside the boxes survives`, whole.includes(keptWord));
}

await app.close();
console.log(failures ? `\n${failures} failed` : '\nall good');
process.exit(failures ? 1 : 0);
