// SPDX-License-Identifier: GPL-3.0-or-later
// The memory ceiling: open a long document, read through it the way a person
// does, and fail if the app is still holding more than its budget. This is the
// instrument that keeps a render cache honest: keeping pages has to stay inside
// a ceiling, not just make scrolling faster.
//
//   python3 tests/bench/make_nav.py 500
//   xvfb-run -a node tests/bench/memory-ceiling.mjs [file]
//
// Ceilings come from the plan: 400 MB for the window, 700 MB for the whole app
// on a 500-page file. Override with CEILING_RENDERER_MB and CEILING_APP_MB while
// a change is being tuned; the committed defaults are what CI enforces.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const file = process.argv[2] ?? path.join(root, 'tests', 'bench', 'nav.pdf');
// The ratchet. These are what the app actually measured on this file on the
// build runner - 1294 MB in the window, 1858 MB for the whole app on a 500-page
// document, nearly all of it page views held after reading through - and a
// change may not go over them. The plan's target is beside them. Tighten them
// as the work lands, one step at a time, and never widen one to make a run pass.
const CEILING = { renderer: 1300, app: 1900 };
const TARGET = { renderer: 400, app: 700 };
const rendererCeiling = Number(process.env.CEILING_RENDERER_MB ?? CEILING.renderer);
const appCeiling = Number(process.env.CEILING_APP_MB ?? CEILING.app);

if (!fs.existsSync(file)) {
  console.error(`${file} is missing. Run: python3 tests/bench/make_nav.py 500`);
  process.exit(2);
}

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-mem-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf, null, { timeout: 60000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

const memory = async () => {
  const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, mb: Math.round((m.memory?.workingSetSize ?? 0) / 1024) })));
  return {
    renderer: metrics.filter((m) => m.type === 'Tab').reduce((a, m) => a + m.mb, 0),
    whole: metrics.reduce((a, m) => a + m.mb, 0),
  };
};

await app.evaluate(({ BrowserWindow }, f) => {
  const fsm = process.mainModule.require('node:fs');
  BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: f, name: 'nav.pdf', data: new Uint8Array(fsm.readFileSync(f)) });
}, file);
await win.waitForFunction(() => window.__inkleaf.tabCount() === 1, null, { timeout: 60000 });
await win.waitForFunction(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const first = getDoc() && viewer.views.get(getDoc().pages[0].id);
  return !!first?.renderedKey;
}, null, { timeout: 30000 });

// What the viewer itself is holding, beside what the operating system sees:
// the kept renders are counted in pixels, so four bytes each is their share,
// and whatever is left over is the document and the libraries rather than our
// canvases. Without this split a ceiling only says "too much", not where.
const accounting = async () => win.evaluate(() => {
  const viewer = window.__inkleaf.viewer;
  const kept = viewer.kept;
  const doc = window.__inkleaf.getDoc();
  // The file's own bytes and the model built on them are a different kind of
  // memory from our canvases, and a ceiling cannot be aimed without knowing
  // which one is growing: the JS heap holds the document, its annotations and
  // pdf.js's structures, while canvases live outside it.
  let sourceBytes = 0;
  let sources = 0;
  for (const source of doc?.sources?.values?.() ?? []) {
    sources++;
    sourceBytes += source?.bytes?.byteLength ?? 0;
  }
  const annots = (doc?.pages ?? []).reduce((n, p) => n + (doc.annots(p.id)?.length ?? 0), 0);
  const heap = performance.memory;
  return {
    'kept renders (pages)': kept?.pages ?? null,
    'kept renders (MB)': kept ? Math.round((kept.pixels * 4) / 1048576) : null,
    'page views held': viewer.views.size,
    'source bytes (MB)': Math.round(sourceBytes / 1048576),
    'sources': sources,
    'pages in the document': doc?.pages?.length ?? null,
    'annotations on them': annots,
    'undo steps held': doc?.history?.length ?? null,
    'JS heap (MB)': heap ? Math.round(heap.usedJSHeapSize / 1048576) : null,
    'JS heap limit (MB)': heap ? Math.round(heap.jsHeapSizeLimit / 1048576) : null,
  };
});

// Before anything touches the pages panel: how many thumbnails have already
// drawn themselves, and how many page views pdf.js is holding. This is what
// tells "the panel renders what it shows" from "the panel renders the file".
const thumbsAtOpen = await win.evaluate(() => {
  const canvases = [...document.querySelectorAll('canvas.thumb-canvas')].filter((c) => c.width > 0);
  return { drawn: canvases.length, elements: document.querySelectorAll('.thumb').length };
});

const afterOpen = await memory();
const openAccounting = await accounting();
console.log(`  after opening ${path.basename(file)}: window ${afterOpen.renderer} MB, whole app ${afterOpen.whole} MB`);
console.log(`    thumbnails already drawn at open: ${thumbsAtOpen.drawn} of ${thumbsAtOpen.elements} elements`);
console.log(`    kept renders ${openAccounting['kept renders (MB)'] ?? '—'} MB over ${openAccounting['kept renders (pages)'] ?? '—'} page(s); source bytes ${openAccounting['source bytes (MB)'] ?? '—'} MB in ${openAccounting['sources'] ?? '—'} source(s); ${openAccounting['pages in the document'] ?? '—'} pages, ${openAccounting['annotations on them'] ?? '—'} annotations; JS heap ${openAccounting['JS heap (MB)'] ?? '—'} of ${openAccounting['JS heap limit (MB)'] ?? '—'} MB`);

// The pages panel is where a thumbnail canvas per page lives, so it is opened
// before reading through: a ceiling measured with the panel closed would miss
// the one thing a reader with the sidebar open actually pays for. In some runs
// the panel is already open at startup, so this waits for a thumbnail rather
// than assuming it has to be opened, and it measures the thumbnails' own work
// rather than the click.
const thumbnails = async () => win.evaluate(() => {
  const canvases = [...document.querySelectorAll('canvas.thumb-canvas')];
  let bytes = 0;
  for (const c of canvases) bytes += c.width * c.height * 4;
  return {
    'thumbnails in the panel': document.querySelectorAll('.thumb').length,
    'thumbnail canvases (MB)': Math.round(bytes / 1048576),
  };
});

let panelOpen = await win.evaluate(() => document.querySelectorAll('.thumb').length > 0);
if (!panelOpen) {
  const tab = win.locator('.side-tab[data-side="pages"]');
  if (await tab.count()) {
    await tab.first().click().catch(() => {});
    await win.waitForSelector('.thumb', { timeout: 20000 }).catch(() => {});
    panelOpen = await win.evaluate(() => document.querySelectorAll('.thumb').length > 0);
  }
}
if (panelOpen) {
  // thumbnails are drawn lazily as the panel is scrolled, so give it a moment
  await win.waitForTimeout(1500);
}
const thumbsBefore = await thumbnails();
const withPanel = await memory();
console.log(`  pages panel ${panelOpen ? 'open' : 'could not be opened'}: ${thumbsBefore['thumbnails in the panel']} thumbnail(s), ${thumbsBefore['thumbnail canvases (MB)']} MB of thumbnail canvases, window now ${withPanel.renderer} MB`);
if (!panelOpen) console.log('    (the panel could not be opened, so the thumbnails\' share is not measured in this run)');

// read through the document, a screenful at a time, then come back to the start
const pages = await win.evaluate(() => window.__inkleaf.getDoc().pages.length);
const step = Math.max(1, Math.floor(pages / 25));
for (let i = 0; i < pages; i += step) {
  await win.evaluate((index) => {
    const { viewer, getDoc } = window.__inkleaf;
    const doc = getDoc();
    viewer.scrollToPage(doc.pages[Math.min(index, doc.pages.length - 1)].id);
  }, i);
  await win.waitForTimeout(350);
}
await win.evaluate(() => window.__inkleaf.viewer.scrollToPage(window.__inkleaf.getDoc().pages[0].id));
await win.waitForTimeout(800);

const afterRead = await memory();
const readAccounting = await accounting();
console.log(`  after reading through: window ${afterRead.renderer} MB, whole app ${afterRead.whole} MB`);
console.log(`    kept renders ${readAccounting['kept renders (MB)'] ?? '—'} MB over ${readAccounting['kept renders (pages)'] ?? '—'} page(s); source bytes ${readAccounting['source bytes (MB)'] ?? '—'} MB; JS heap ${readAccounting['JS heap (MB)'] ?? '—'} MB; ${readAccounting['page views held'] ?? '—'} page views held`);
if (!afterRead.renderer || !afterRead.whole) {
  console.error(`\nthe memory reading came back empty (window ${afterRead.renderer} MB, whole app ${afterRead.whole} MB), so nothing was measured.`);
  process.exit(2);
}
const worst = [afterOpen, withPanel, afterRead].reduce((a, b) => (b.renderer > a.renderer ? b : a));
const result = {
  file: path.basename(file),
  pages,
  'thumbnails drawn at open': thumbsAtOpen.drawn,
  'thumbnail elements at open': thumbsAtOpen.elements,
  'thumbnails in the panel': thumbsBefore['thumbnails in the panel'],
  'thumbnail canvases (MB)': thumbsBefore['thumbnail canvases (MB)'],
  'window with the pages panel open (MB)': withPanel.renderer,
  'memory after open: renderer (MB)': afterOpen.renderer,
  'memory after open: whole app (MB)': afterOpen.whole,
  'memory after reading through: renderer (MB)': afterRead.renderer,
  'memory after reading through: whole app (MB)': afterRead.whole,
  'source bytes (MB)': openAccounting['source bytes (MB)'],
  'JS heap after open (MB)': openAccounting['JS heap (MB)'],
  'JS heap after reading (MB)': readAccounting['JS heap (MB)'],
  'page views held after reading': readAccounting['page views held'],
  'annotations in the document': openAccounting['annotations on them'],
  'undo steps held': readAccounting['undo steps held'],
  'kept renders after open (MB)': openAccounting['kept renders (MB)'],
  'kept renders after reading (MB)': readAccounting['kept renders (MB)'],
  'kept renders after reading (pages)': readAccounting['kept renders (pages)'],
  'ceiling: renderer (MB)': rendererCeiling,
  'ceiling: whole app (MB)': appCeiling,
  'target: renderer (MB)': TARGET.renderer,
  'target: whole app (MB)': TARGET.app,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await app.evaluate(({ app: electronApp }) => electronApp.exit(0));

if (errors.length) {
  console.error(`\nthe app reported ${errors.length} error(s) while reading through the document`);
  process.exit(1);
}
if (worst.renderer > rendererCeiling || worst.whole > appCeiling) {
  console.error(`\nover the ceiling: window ${worst.renderer}/${rendererCeiling} MB, whole app ${worst.whole}/${appCeiling} MB`);
  process.exit(1);
}
console.log(`\nunder the ceiling (${rendererCeiling} MB window / ${appCeiling} MB app). The target is ${TARGET.renderer} / ${TARGET.app}: tighten the ratchet as the work lands.`);
