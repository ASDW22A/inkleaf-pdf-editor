// SPDX-License-Identifier: GPL-3.0-or-later
// Reverse, Move, Swap and Resize: the four arrange commands that used to be
// gaps in the ribbon, each one pressed the way a person presses it, with the
// saved file read back to prove the change is in the file and not only on
// screen.
//
//   node scripts/build.mjs && xvfb-run -a node tests/ribbon-page-arrange.mjs
//
// Every page is a different size, so the order of the pages is read straight
// out of the saved file: the MediaBoxes say which page went where.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-arrange-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// four pages, four sizes, so the order is easy to read back
const SIZES = [[500, 700], [520, 720], [540, 740], [560, 760]];
const file = path.join(out, 'four.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < SIZES.length; i++) {
    const page = pdf.addPage(SIZES[i]);
    page.drawText(`Page ${i + 1}`, { x: 40, y: SIZES[i][1] - 60, size: 24, font });
  }
  fs.writeFileSync(file, await pdf.save());
}

const app = await electron.launch({
  args: ['--no-sandbox', root, file],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(out, 'profile-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1440, height: 960 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => document.querySelectorAll('.thumb').length === 4, null, { timeout: 30000 });
await win.waitForTimeout(600);

/** Saves the document the way the app saves it, and hands back the file. */
async function saveAs(name) {
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const saved = path.join(out, name);
  fs.writeFileSync(saved, Buffer.from(bytes));
  return saved;
}

/**
 * What the saved pages say: each page's own box, and the scale the page was
 * given by Resize (null when the page's drawing is untouched).
 */
function readFiles(files) {
  const raw = execFileSync('python3', ['-c', `
import sys, json, re, pikepdf

def scale_of(page):
    # the app writes a resized page's drawing as more than one stream, so the
    # streams are read and joined rather than coalesced
    try:
        contents = page.get('/Contents')
        if contents is None:
            return None
        if isinstance(contents, pikepdf.Array):
            data = b''.join(bytes(s.read_bytes()) for s in contents)
        else:
            data = bytes(contents.read_bytes())
    except Exception:
        return None
    m = re.search(rb'q\\s+([-\\d.]+) 0 0 ([-\\d.]+) [-\\d.]+ [-\\d.]+ cm', data)
    if not m:
        return None
    sx, sy = float(m.group(1)), float(m.group(2))
    return round(sx, 4) if abs(sx - sy) < 1e-6 else [round(sx, 4), round(sy, 4)]

out = []
for path in sys.argv[1:]:
    pdf = pikepdf.open(path)
    pages = []
    for page in pdf.pages:
        box = [float(v) for v in page.MediaBox]
        pages.append({'w': round(box[2] - box[0], 2), 'h': round(box[3] - box[1], 2), 'scale': scale_of(page)})
    out.append({'file': path.rsplit('/', 1)[-1], 'pages': pages})
print(json.dumps(out))
`, ...files], { encoding: 'utf8' });
  return JSON.parse(raw);
}

const widths = (entry) => entry.pages.map((p) => Math.round(p.w)).join(',');

// --- the ribbon no longer shows them as gaps ---------------------------------
// The ribbon draws one tab at a time, and the Arrange and Crop groups are in
// Pages, so the tab has to be open before anything is looked for.
await win.click('[data-tab="pages"]');
await win.waitForTimeout(400);
const wired = await win.evaluate(() => {
  const commands = ['reverse-pages', 'move-pages', 'swap-pages', 'resize-pages'];
  const open = document.querySelector('[data-tab="pages"]')?.getAttribute('aria-selected');
  return commands.map((command) => {
    const button = document.querySelector(`[data-command="${command}"]`);
    return { command, open, found: !!button, gap: !!button?.closest('.rb-gap'), label: button?.textContent?.trim() ?? null };
  });
});
for (const item of wired) check(`the Pages tab has a ${item.command} button, not a gap`, item.found && !item.gap, JSON.stringify(item));
if (wired.some((item) => !item.found || item.gap)) {
  // a missing control is the failure itself; clicking it would only time out
  console.log('\nthe Pages tab did not offer every arrange command, so the rest cannot be pressed');
  console.log('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
  process.exit(1);
}

// --- Reverse: the button itself, with every page picked ----------------------
console.log('Pages > Arrange > Reverse');
await win.evaluate(() => { void window.__inkleaf.run('select-all-pages'); });
await win.waitForTimeout(250);
await win.click('[data-command="reverse-pages"]');
await win.waitForTimeout(700);
const reversedFile = await saveAs('reversed.pdf');
const afterReverse = readFiles([reversedFile])[0];
check('Reverse turns the page order round, in the file', widths(afterReverse) === '560,540,520,500', widths(afterReverse));
const readOrder = (file) => execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
  .split('\f').map((page) => page.trim()).filter(Boolean).map((page) => (page.match(/Page \d/) || [''])[0]);
check('and pdftotext reads the pages in the new order', readOrder(reversedFile).join(',') === 'Page 4,Page 3,Page 2,Page 1', readOrder(reversedFile).join(','));

// --- one undo puts the order back --------------------------------------------
console.log('one undo');
await win.evaluate(() => { void window.__inkleaf.run('undo'); });
await win.waitForTimeout(600);
const undoneFile = await saveAs('undone.pdf');
const undone = readFiles([undoneFile])[0];
check('one undo puts the page order back', widths(undone) === '500,520,540,560', widths(undone));
check('and pdftotext agrees the pages are back', readOrder(undoneFile).join(',') === 'Page 1,Page 2,Page 3,Page 4', readOrder(undoneFile).join(','));
// the checks below read the reversed document, so reverse it again
await win.evaluate(() => { void window.__inkleaf.run('select-all-pages'); });
await win.waitForTimeout(250);
await win.click('[data-command="reverse-pages"]');
await win.waitForTimeout(600);

// --- a single page picked says why it cannot reverse ------------------------
await win.click('.thumb:nth-child(1)');
await win.waitForTimeout(200);
await win.evaluate(() => { void window.__inkleaf.run('reverse-pages'); });
await win.waitForTimeout(400);
const said = await win.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));
const stillReversed = readFiles([await saveAs('reversed-again.pdf')])[0];
check('one page picked says why instead of doing nothing', /two pages/.test(said), said);
check('and the order is left alone', widths(stillReversed) === '560,540,520,500', widths(stillReversed));

// --- Move: page 4 to the front ----------------------------------------------
console.log('Pages > Arrange > Move');
await win.evaluate(() => { void window.__inkleaf.run('move-pages'); });
await win.waitForSelector('.arrange-where', { timeout: 5000 });
await win.click('input[type="radio"][value="range"]');
await win.fill('.page-range-field', '4');
await win.waitForTimeout(250);
await win.selectOption('.arrange-where', 'before');
await win.selectOption('.arrange-page', '1');
await win.click('.modal button:has-text("Move")');
await win.waitForTimeout(700);
const afterMove = readFiles([await saveAs('moved.pdf')])[0];
check('Move puts the page where the window says, in the file', widths(afterMove) === '500,560,540,520', widths(afterMove));

// --- Swap: pages 1 and 3 trade places ---------------------------------------
console.log('Pages > Arrange > Swap');
await win.evaluate(() => { void window.__inkleaf.run('swap-pages'); });
await win.waitForSelector('.arrange-first', { timeout: 5000 });
await win.selectOption('.arrange-first', '1');
await win.selectOption('.arrange-second', '3');
await win.click('.modal button:has-text("Swap")');
await win.waitForTimeout(700);
const afterSwap = readFiles([await saveAs('swapped.pdf')])[0];
check('Swap puts two pages in each other’s places, in the file', widths(afterSwap) === '540,560,500,520', widths(afterSwap));

// --- Resize: page 2 becomes A4, with what is on it scaled to fit -------------
console.log('Pages > Crop > Resize');
await win.evaluate(() => { void window.__inkleaf.run('resize-pages'); });
await win.waitForSelector('.resize-preset', { timeout: 5000 });
await win.click('input[type="radio"][value="range"]');
await win.fill('.page-range-field', '2');
await win.waitForTimeout(250);
await win.selectOption('.resize-preset', 'A4');
await win.waitForTimeout(200);
await win.click('.modal button:has-text("Resize")');
await win.waitForTimeout(800);
const shown = await win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  const size = doc.displaySize(doc.pages[1]);
  return { w: Math.round(size.width * 100) / 100, h: Math.round(size.height * 100) / 100 };
});
check('the page on screen is the new size', shown.w === 595.28 && shown.h === 841.89, JSON.stringify(shown));

const afterResize = readFiles([await saveAs('resized.pdf')])[0];
const resizedPage = afterResize.pages[1];
check('the saved page is A4', Math.abs(resizedPage.w - 595.28) < 0.5 && Math.abs(resizedPage.h - 841.89) < 0.5, JSON.stringify(resizedPage));
// 560x760 scaled into A4: the smaller of 595.28/560 and 841.89/760
const expected = Math.round(Math.min(595.28 / 560, 841.89 / 760) * 10000) / 10000;
check('what is on it is scaled to fit', typeof resizedPage.scale === 'number' && Math.abs(resizedPage.scale - expected) < 0.001, `${resizedPage.scale} vs ${expected}`);
check('and the pages left alone keep their own drawing', afterResize.pages.filter((p, i) => i !== 1).every((p) => p.scale === null), JSON.stringify(afterResize.pages.map((p) => p.scale)));
check('the other pages keep their sizes', afterResize.pages.map((p, i) => (i === 1 ? 'A4' : Math.round(p.w))).join(',') === '540,A4,500,520', afterResize.pages.map((p) => Math.round(p.w)).join(','));

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});

// --- a document of one page: the three order commands say why they are grey -
// Reverse, Move and Swap cannot run on a single page, so they are greyed out.
// A greyed button that says nothing is a button that looks broken, so each one
// carries its reason in the card under it.
console.log('a document of one page');
{
  const one = path.join(out, 'one.pdf');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([500, 700]);
  page.drawText('Only page', { x: 40, y: 640, size: 24, font });
  fs.writeFileSync(one, await pdf.save());
  const solo = await electron.launch({
    args: ['--no-sandbox', root, one],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(out, 'solo-')) },
  });
  const soloWin = await solo.firstWindow();
  await soloWin.setViewportSize({ width: 1440, height: 960 });
  await soloWin.waitForFunction(() => !!window.__inkleaf?.viewer && document.querySelectorAll('.thumb').length === 1, null, { timeout: 30000 });
  await soloWin.click('[data-tab="pages"]');
  await soloWin.waitForTimeout(400);
  const greyed = await soloWin.evaluate(() => ['reverse-pages', 'move-pages', 'swap-pages'].map((command) => {
    const button = document.querySelector(`[data-command="${command}"]`);
    return { command, disabled: !!button?.disabled, tip: button?.dataset.tip ?? '' };
  }));
  for (const item of greyed) {
    check(`${item.command} is greyed and says why`, item.disabled && /one page/.test(item.tip), JSON.stringify(item));
  }
  await Promise.race([solo.close(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall checks passed');
process.exit(0);
