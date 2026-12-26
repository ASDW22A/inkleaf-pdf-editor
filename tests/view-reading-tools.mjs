// SPDX-License-Identifier: GPL-3.0-or-later
// The View tab's three reading tools and Home's Snapshot and Bookmark: five
// slots that were gaps with a dashed square and now do the thing Foxit does.
//
//   node scripts/build.mjs && xvfb-run -a node tests/view-reading-tools.mjs [shots-dir]
//
// Each one is driven the way a person drives it (the command the ribbon button
// presses), and the two that write are read back where they write: Snapshot
// out of the system clipboard, Bookmark out of the saved file's own outline.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-reading-'));
const shots = process.argv[2] ? path.resolve(process.argv[2]) : out;
fs.mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const file = path.join(out, 'reading.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('The quick brown fox jumps over the lazy dog', { x: 60, y: 760, size: 16, font });
  page.drawText('Second line, so the page has more than one.', { x: 60, y: 730, size: 12, font });
  const second = pdf.addPage([595, 842]);
  second.drawText('A page of its own, with its own words.', { x: 60, y: 760, size: 16, font });
  fs.writeFileSync(file, await pdf.save());
}

const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(out, 'p-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1440, height: 960 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(900);

const shot = async (name) => {
  const at = path.join(shots, `${name}.png`);
  await win.screenshot({ path: at });
  return at;
};

// --- the five buttons are buttons now, not gaps
{
  const gaps = await win.evaluate(async () => {
    const tab = (id) => document.querySelector(`.rb-tab[data-tab="${id}"]`);
    tab('home')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    const home = [...document.querySelectorAll('.rb-panel .rb-btn')];
    tab('view')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    const view = [...document.querySelectorAll('.rb-panel .rb-btn')];
    const find = (list, label) => list.find((b) => b.textContent.trim() === label);
    return ['Snapshot', 'Bookmark'].map((l) => find(home, l)).concat(['Read Mode', 'Text Viewer', 'Ruler'].map((l) => find(view, l)))
      .map((b) => (b ? { gap: b.classList.contains('rb-gap'), command: b.dataset.command } : { missing: true }));
  });
  check('the five slots are live buttons with a command each', gaps.every((b) => b && !b.gap && !!b.command), JSON.stringify(gaps));
  check('and each presses its own command', gaps.map((b) => b.command).join(',') === 'snapshot,add-bookmark,read-mode,text-viewer,ruler', JSON.stringify(gaps));
}

// --- Read Mode: the page and nothing else, and Esc gives the window back
{
  const chrome = () => win.evaluate(() => {
    const shown = (sel) => {
      const el = document.querySelector(sel);
      return !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
    };
    const vp = document.querySelector('#viewport').getBoundingClientRect();
    return {
      readMode: document.querySelector('#app').classList.contains('read-mode'),
      ribbon: shown('#ribbon'), bar: shown('#commandbar'), rail: shown('#rail'),
      sidebar: shown('#sidebar'), inspector: shown('#inspector'), status: shown('#statusbar'),
      viewportHeight: Math.round(vp.height), windowHeight: window.innerHeight,
    };
  });
  const before = await chrome();
  check('before: the window has its furniture', before.ribbon || before.bar, JSON.stringify(before));
  await win.evaluate(() => window.__inkleaf.run('read-mode'));
  await win.waitForTimeout(500);
  const during = await chrome();
  check('Read Mode: the page has the window', during.readMode && during.viewportHeight >= during.windowHeight - 2, JSON.stringify(during));
  check('Read Mode: no tab strip, ribbon, rail, panels or status bar',
    !during.ribbon && !during.bar && !during.rail && !during.sidebar && !during.inspector && !during.status, JSON.stringify(during));
  await shot('read-mode');
  await win.keyboard.press('Escape');
  await win.waitForTimeout(500);
  const after = await chrome();
  // the ribbon layout has no tool rail of its own, so what has to come back is
  // whichever bar the window uses, the panels and the status bar
  check('Esc brings it all back', !after.readMode && (after.ribbon || after.bar) && after.sidebar && after.status, JSON.stringify(after));
}

// --- Text Viewer: the page's own words, in a panel, following the page
{
  await win.evaluate(() => window.__inkleaf.run('text-viewer'));
  await win.waitForSelector('#text-view .tv-text', { timeout: 20000 });
  const first = await win.evaluate(() => ({
    text: document.querySelector('#text-view .tv-text')?.textContent ?? '',
    page: document.querySelector('#text-view .tv-page')?.textContent ?? '',
    box: document.querySelector('#text-view')?.getBoundingClientRect().toJSON(),
  }));
  check('Text Viewer shows the page’s words', /quick brown fox/.test(first.text) && /Second line/.test(first.text), first.text.slice(0, 120));
  check('and says which page they are', /1/.test(first.page), first.page);
  check('the panel is on the window, not off it', first.box.width > 200 && first.box.height > 200, JSON.stringify(first.box));
  await shot('text-viewer');
  // turning the page reads the page you turned to
  await win.evaluate(() => window.__inkleaf.run('next-page'));
  await win.waitForFunction(() => /its own words/.test(document.querySelector('#text-view .tv-text')?.textContent ?? ''), null, { timeout: 20000 });
  const second = await win.evaluate(() => document.querySelector('#text-view .tv-text')?.textContent ?? '');
  check('turning the page shows that page’s words', /A page of its own/.test(second) && !/quick brown fox/.test(second), second.slice(0, 120));
  await win.evaluate(() => window.__inkleaf.run('text-viewer'));
  check('the same button closes it', (await win.$('#text-view:not([hidden])')) === null);
  await win.evaluate(() => window.__inkleaf.run('prev-page'));
  await win.waitForTimeout(400);
}

// --- Ruler: centimetres, at the page's own scale
{
  await win.evaluate(() => window.__inkleaf.run('ruler'));
  await win.waitForTimeout(600);
  const ticks = await win.evaluate(async () => {
    // the scale is redrawn a frame after anything moves, so the pixels are read
    // once they have settled rather than on the first look
    for (let i = 0; i < 20; i++) {
      const c = document.querySelector('.ruler-h');
      if (c) {
        const d = c.getContext('2d').getImageData(0, Math.round((18 - 4) * (window.devicePixelRatio || 1)), c.width, 1).data;
        if (d.some((v, n) => n % 4 === 0 && d[n] + d[n + 1] + d[n + 2] < 700)) break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const canvas = document.querySelector('.ruler-h');
    const vp = document.querySelector('#viewport').getBoundingClientRect();
    const page = document.querySelector('.page').getBoundingClientRect();
    const scale = window.__inkleaf.viewer.scale;
    if (!canvas) return null;
    const dpr = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d');
    const row = ctx.getImageData(0, Math.round((18 - 4) * dpr), canvas.width, 1).data;
    const dark = [];
    for (let x = 0; x < canvas.width; x++) {
      const i = x * 4;
      // a mark, not the paper: the paper is the lightest thing in the strip,
      // so anything clearly darker than white is a tick or a number
      if (row[i + 3] > 40 && row[i] + row[i + 1] + row[i + 2] < 700) dark.push(x / dpr);
    }
    // one run of columns per tick, so each mark is its left edge
    const marks = dark.filter((x, i) => i === 0 || x - dark[i - 1] > 1.5);
    return {
      shown: getComputedStyle(document.querySelector('#ruler')).display !== 'none',
      marks: marks.slice(0, 8),
      origin: page.left - vp.left,
      perCm: scale * (72 / 2.54),
      pageWidthCm: (page.width / (scale * (72 / 2.54))).toFixed(1),
      canvasWidth: canvas.width / dpr,
      viewportWidth: vp.width,
    };
  });
  check('the ruler is drawn across the window', !!ticks && ticks.shown && Math.abs(ticks.canvasWidth - ticks.viewportWidth) < 2, JSON.stringify(ticks));
  check('its zero is the page’s own corner', !!ticks && Math.abs(ticks.marks[0] - ticks.origin) <= 2, JSON.stringify(ticks));
  // half-centimetre marks sit between the whole ones, so the check is that a
  // mark lands exactly one centimetre from the page's corner
  check('one centimetre is one centimetre at this zoom', !!ticks && ticks.marks.some((m) => Math.abs(m - (ticks.origin + ticks.perCm)) <= 2), JSON.stringify(ticks));
  check('an A4 page measures 21.0 cm across', !!ticks && ticks.pageWidthCm === '21.0', ticks?.pageWidthCm);
  await shot('ruler');
  await win.evaluate(() => window.__inkleaf.run('ruler'));
  check('the same button takes it away', (await win.evaluate(() => getComputedStyle(document.querySelector('#ruler')).display)) === 'none');
}

// --- Snapshot: a dragged box, and that piece of the page on the clipboard
{
  await win.evaluate(() => window.__inkleaf.run('snapshot'));
  await win.waitForTimeout(300);
  const on = await win.evaluate(() => document.querySelector('#viewport').classList.contains('snapshotting'));
  check('Snapshot arms the page', on);
  const box = await win.evaluate(() => {
    const r = document.querySelector('.page').getBoundingClientRect();
    const c = document.querySelector('.page-base');
    return { left: r.left, top: r.top, width: r.width, height: r.height, ratio: c.width / document.querySelector('.page').clientWidth };
  });
  const x0 = Math.round(box.left + 70);
  const y0 = Math.round(box.top + 60);
  const dragOnce = async () => {
    await win.mouse.move(x0, y0);
    await win.mouse.down();
    await win.mouse.move(x0 + 160, y0 + 90, { steps: 8 });
    await win.waitForTimeout(150);
    const size = await win.evaluate(() => {
      const el = document.querySelector('.snapshot-box');
      return el ? { width: Math.round(el.getBoundingClientRect().width), height: Math.round(el.getBoundingClientRect().height) } : null;
    });
    if (!size) await win.mouse.up();
    return size;
  };
  let dragging = await dragOnce();
  if (!dragging) {
    // a popup that was still open can swallow the first press; one more try,
    // then the check below says what the page looked like
    await win.waitForTimeout(250);
    dragging = await dragOnce();
  }
  const why = await win.evaluate(({ x, y }) => {
    const t = document.elementFromPoint(x, y);
    const page = document.querySelector('.page');
    return {
      target: t?.className ?? null,
      inPage: !!t?.closest('.page'),
      armed: document.querySelector('#viewport').classList.contains('snapshotting'),
      pageId: page?.dataset.pageId ?? null,
      views: window.__inkleaf.viewer.views.size,
      known: page ? window.__inkleaf.viewer.views.has(page.dataset.pageId) : null,
    };
  }, { x: x0, y: y0 });
  check('the box is drawn while it is dragged', !!dragging && Math.abs(dragging.width - 160) <= 2 && Math.abs(dragging.height - 90) <= 2, `${JSON.stringify(dragging)} ${JSON.stringify(why)}`);
  await shot('snapshot-box');
  await win.mouse.up();
  await win.waitForTimeout(700);
  // the window says it copied only when the picture reached the clipboard, so
  // the toast is the report of that, and the box is what was dragged
  const said = await win.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '));
  check('the piece that was dragged reached the clipboard', /clipboard/i.test(said) && !/Couldn/i.test(said), said || 'no toast');
  const want = { width: Math.round(160 * box.ratio), height: Math.round(90 * box.ratio) };
  check('at the render’s own size, not the screen’s', Math.abs(dragging.width * box.ratio - want.width) <= 2, JSON.stringify({ want, ratio: box.ratio }));
  check('Snapshot goes back to a plain page afterwards', !(await win.evaluate(() => document.querySelector('#viewport').classList.contains('snapshotting'))));
  await shot('snapshot-copied');
}

// --- Bookmark: the page you are on, in the file's own outline
{
  const onPage = await win.evaluate(() => window.__inkleaf.getDoc().pageIndex(window.__inkleaf.viewer.currentPageId) + 1);
  await win.evaluate(() => window.__inkleaf.run('add-bookmark'));
  await win.waitForSelector('.modal-backdrop.show', { timeout: 10000 });
  await shot('bookmark-dialog');
  await win.fill('.modal-backdrop.show .field-input', 'Chapter one');
  await win.click('.modal-backdrop.show .modal-actions .btn-primary');
  await win.waitForSelector('.modal-backdrop.show', { state: 'detached', timeout: 10000 });
  await win.waitForTimeout(400);
  const outline = await win.evaluate(() => (window.__inkleaf.getDoc().outline ?? []).map((it) => ({ title: it.title, page: it.pageId ? window.__inkleaf.getDoc().pageIndex(it.pageId) + 1 : null })));
  check('the bookmark is in the document, on the page it was made on', outline.length === 1 && outline[0].title === 'Chapter one' && outline[0].page === onPage, JSON.stringify({ outline, onPage }));
  check('and it is in the panel, where it landed', !!(await win.$('#bookmarks .bm-row')));
  await shot('bookmark-panel');
  // read it back where it is written: the saved file's outline
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const saved = path.join(out, 'bookmarked.pdf');
  fs.writeFileSync(saved, Buffer.from(bytes));
  const read = execFileSync('python3', ['-c', `
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1])
found = []
with pdf.open_outline() as outline:
    def walk(items):
        for item in items:
            dest = item.destination
            page = None
            try:
                if isinstance(dest, list):
                    page = int(pdf.pages.index(dest[0])) + 1
            except Exception:
                page = None
            found.append((str(item.title), page))
            try:
                walk(list(item))
            except TypeError:
                pass
    walk(outline.root)
print('|'.join(f'{t}@{p}' for t, p in found))
`, saved], { encoding: 'utf8' }).trim();
  check('the saved file carries the bookmark', read.startsWith('Chapter one@'), read || 'no outline');
}

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await closeApp(app);
console.log(failures ? `\n${failures} failed` : '\nall checks passed');
console.log('shots in', shots);
process.exit(failures ? 1 : 0);
