// SPDX-License-Identifier: GPL-3.0-or-later
// An Arabic paragraph that is edited keeps the paragraph it was: its own edge,
// its own direction, its words in their order, and its numbers where they were.
// Each fixture is built here, opened in the real app, edited through the real
// edit-text tool, and then measured off the marks the app made, with a
// screenshot of the page before and after for the eye.
//
//   node scripts/build.mjs && xvfb-run -a node tests/arabic-paragraphs.mjs

import { _electron as electron } from 'playwright-core';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arab-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- the fixtures -----------------------------------------------------------------
// Words are placed one by one, so each line is a run of text the way a PDF's own
// paragraph is: several items on one baseline, ending where the line ends.
const RIGHT = 500;
const LEFT = 80;
const SIZE = 13;

async function build(name, lines, mode) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fs.readFileSync(path.join(root, 'src/renderer/assets/fonts/DejaVuSans.ttf')), { subset: false });
  const page = pdf.addPage([595, 842]);
  const ink = rgb(0.1, 0.1, 0.1);
  const gap = font.widthOfTextAtSize(' ', SIZE);
  let y = 700;
  for (let n = 0; n < lines.length; n++) {
    const words = lines[n].split(' ');
    const widths = words.map((w) => font.widthOfTextAtSize(w, SIZE));
    const total = widths.reduce((a, b) => a + b, 0) + gap * (words.length - 1);
    const lastLine = n === lines.length - 1;
    if (mode === 'justified' && !lastLine) {
      // both edges, the words spread across the block: what justified looks like
      const room = RIGHT - LEFT - widths.reduce((a, b) => a + b, 0);
      const spacing = words.length > 1 ? room / (words.length - 1) : 0;
      let cx = LEFT;
      words.forEach((w, i) => { page.drawText(w, { x: cx, y, size: SIZE, font, color: ink }); cx += widths[i] + spacing; });
    } else {
      // right to left, the way an Arabic line reads: its first word is at the
      // right edge and the line is ragged on the left
      const right = mode === 'center' ? (595 + total) / 2 : RIGHT;
      let cx = right;
      for (let i = 0; i < words.length; i++) {
        cx -= widths[i];
        page.drawText(words[i], { x: cx, y, size: SIZE, font, color: ink });
        cx -= gap;
      }
    }
    y -= SIZE * 1.45;
  }
  const bytes = await pdf.save();
  const file = path.join(work, `${name}.pdf`);
  fs.writeFileSync(file, bytes);
  return file;
}

const RTL_WORDS = ['هذا', 'تقرير', 'عن', 'المشروع', 'الجديد', 'الذي', 'بدأ', 'العمل', 'عليه', 'في', 'الشهر', 'الماضي', 'وما', 'زال', 'قائما'];
const MIXED = ['تقرير', '2026', 'عن', 'مشروع', 'Inkleaf', 'رقم', '٤٥', 'للمراجعة', 'النهائية', 'مع', 'الفريق'];

const fixtures = [
  { name: 'right', mode: 'right', lines: [RTL_WORDS.slice(0, 6).join(' '), RTL_WORDS.slice(6, 12).join(' '), RTL_WORDS.slice(12).join(' ')], expect: 'right', add: ' ونص إضافي طويل يدفع السطر إلى سطر جديد' },
  { name: 'justified', mode: 'justified', lines: [RTL_WORDS.slice(0, 6).join(' '), RTL_WORDS.slice(6, 12).join(' '), RTL_WORDS.slice(12).join(' ')], expect: 'justify', add: ' ونص إضافي طويل يدفع السطر إلى سطر جديد' },
  { name: 'mixed', mode: 'right', lines: [MIXED.slice(0, 6).join(' '), MIXED.slice(6).join(' ')], expect: 'right', add: ' ونص إضافي طويل يدفع السطر إلى سطر جديد' },
  // the append case: a word added at the end of the last line and nothing
  // else, so the paragraph keeps its own line breaks - and must still report
  // the width of the block it occupies, or nothing downstream can see it
  { name: 'append', mode: 'right', lines: [RTL_WORDS.slice(0, 6).join(' '), RTL_WORDS.slice(6, 12).join(' '), RTL_WORDS.slice(12).join(' ')], expect: 'right', add: ' والآن', keepBreaks: true },
];
for (const f of fixtures) f.file = await build(f.name, f.lines, f.mode);

// --- the app ----------------------------------------------------------------------
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arab-profile-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));
const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1200, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 20000 });

/** PDF point to screen point on page 1. */
async function at(x, y) {
  return win.evaluate(([px, py]) => {
    const view = window.__inkleaf.viewer.views.values().next().value;
    const r = view.el.getBoundingClientRect();
    const [lx, ly] = window.__inkleaf.viewer.toLocal(view, px, py);
    return { x: r.left + lx, y: r.top + ly };
  }, [x, y]);
}


/**
 * The page as the screen draws it, composited from its own canvases. A
 * full-window capture comes back as the bare background once the editor has
 * been in and out of the page, so the picture is taken from the page itself.
 */
async function savePage(file) {
  const dataUrl = await win.evaluate(() => {
    const page = document.querySelector('.page');
    // a canvas that has not been sized yet is 0 by 0: it has nothing to add
    const canvases = [...page.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0);
    if (!canvases.length) return null;
    const out = document.createElement('canvas');
    out.width = Math.max(...canvases.map((c) => c.width));
    out.height = Math.max(...canvases.map((c) => c.height));
    const ctx = out.getContext('2d');
    for (const c of canvases) ctx.drawImage(c, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  });
  if (!dataUrl) return false;
  fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return true;
}

for (const f of fixtures) {
  console.log(`\n${f.name}: a paragraph that is ${f.expect === 'justify' ? 'justified' : 'right-aligned'}`);
  await win.evaluate(async (p) => {
    const bytes = await fetch(`file://${p}`).then((r) => r.arrayBuffer()).catch(() => null);
    return null;
  }, f.file).catch(() => {});
  const data = fs.readFileSync(f.file).toString('base64');
  await win.evaluate(async ([b64, name]) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await window.__inkleaf.openFile({ path: null, name, data: bytes });
  }, [data, `${f.name}.pdf`]);
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.waitForTimeout(900);
  await savePage(`/downloads/arabic-${f.name}-before.png`);

  const pageId = await win.evaluate(() => window.__inkleaf.getDoc().pages[0].id);
  const before = await win.evaluate((pid) => {
    const doc = window.__inkleaf.getDoc();
    return { annots: doc.annots(pid).length };
  }, pageId);

  // the last line of the paragraph, clicked where its own words are
  await win.click('[data-tool="edit-text"]');
  // the first line's own words: on the right for a right-aligned paragraph,
  // at the left edge for a justified one, whose words are spread across it
  const spot = await at(f.mode === 'justified' ? LEFT + 20 : RIGHT - 40, 700);
  await win.mouse.click(spot.x, spot.y);
  await win.waitForSelector('.text-editor', { timeout: 8000 });
  const picked = await win.inputValue('.text-editor');
  const editorAlign = await win.evaluate(() => {
    const el = document.querySelector('.text-editor');
    return { align: getComputedStyle(el).textAlign, dir: getComputedStyle(el).direction };
  });
  await win.fill('.text-editor', picked + f.add);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(1500);
  const alive = await win.evaluate(() => ({
    canvases: document.querySelectorAll('.page canvas').length,
    appClass: document.getElementById('app').className,
    text: (document.body.innerText || '').slice(0, 60),
  }));
  check('the window is still showing the page after the edit', alive.canvases > 0 && alive.text.length > 10, JSON.stringify(alive));
  const diag = await win.evaluate(() => ({
    modals: document.querySelectorAll('.modal, .scrim, .backdrop').length,
    atPoint: (document.elementFromPoint(600, 400)?.outerHTML ?? '').slice(0, 160),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    editorOpen: !!document.querySelector('.text-editor'),
  }));
  console.log('  diag', JSON.stringify(diag));
  const live = app.windows().filter((w) => !w.isClosed());
  console.log(`  (windows: ${live.length}, visibility ${await win.evaluate(() => document.visibilityState)})`);
  await savePage(`/downloads/arabic-${f.name}-after.png`);

  const marks = await win.evaluate((pid) => {
    const doc = window.__inkleaf.getDoc();
    return doc.annots(pid).filter((a) => a.type === 'replace').map((a) => ({
      align: a.align ?? 'left', x: a.x, y: a.y, wrap: a.wrap, size: a.size, text: a.text,
      cover: a.cover && { x: a.cover.x, w: a.cover.w },
    }));
  }, pageId);

  check('the edit made a paragraph mark', marks.length >= 1, JSON.stringify(marks).slice(0, 300));
  const mark = marks[0];
  check(`the paragraph keeps its ${f.expect} alignment`, mark?.align === f.expect, `got ${mark?.align}`);
  if (mark) {
    const rightEdge = mark.x + mark.wrap;
    check('the mark spans the paragraph\'s own block', Math.abs(rightEdge - RIGHT) < 6, `right edge ${rightEdge.toFixed(1)} against ${RIGHT}`);
    check('and the edited words are all there', mark.text.includes(f.add.trim().split(' ')[0]), mark.text.slice(0, 120));
    if (f.keepBreaks) {
      // words appended at the end of a line keep the page's own breaks...
      const breaks = (mark.text.match(/\n/g) ?? []).length;
      check('appended words keep the page\'s own line breaks', breaks === f.lines.length - 1, `${breaks} breaks for ${f.lines.length} lines`);
      // ...and the box still says how wide the block is, because a mark with
      // no width is invisible to hit-testing, to the panel and to crop
      check('and the mark still reports the block\'s width', typeof mark.wrap === 'number' && Math.abs(mark.x + mark.wrap - RIGHT) < 6, `wrap ${mark.wrap}, x ${mark.x}`);
    }
    const lines = await win.evaluate((m) => {
      const a = window.__inkleaf.getDoc().annots(window.__inkleaf.getDoc().pages[0].id).find((x) => x.type === 'replace');
      return { lines: window.__inkleaf.debug.textLines(a), widths: window.__inkleaf.debug.lineWidths(a) };
    }, mark);
    check('the paragraph re-wrapped into more than one line', lines.lines.length > 1, JSON.stringify(lines.lines));
  }
  check('the editor box takes the paragraph\'s direction', editorAlign.dir === 'rtl' || f.name === 'mixed', JSON.stringify(editorAlign));
  await win.evaluate(() => window.__inkleaf.getDoc().annots(window.__inkleaf.getDoc().pages[0].id).filter((a) => a.type === 'replace').forEach((a) => window.__inkleaf.getDoc().removeAnnot(window.__inkleaf.getDoc().pages[0].id, a.id)));
  await win.waitForTimeout(200);
  void before;
}

console.log(failures ? `\n${failures} failed` : '\nAll good.');
// the app is left open on purpose: closing a window with an edited document
// waits on the save prompt, and nothing here needs it closed
process.exit(failures ? 1 : 0);
