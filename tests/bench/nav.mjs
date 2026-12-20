// SPDX-License-Identifier: GPL-3.0-or-later
// Times moving between pages of a long document: to the next page, back to the
// one before, far away, and back to a page already read. Every number is
// wall-clock time from the move until that page's sharp render is on screen.
//
//   python3 tests/bench/make_nav.py 500
//   xvfb-run -a node tests/bench/nav.mjs [label] [file]
//
// Results go to tests/bench/nav-<label>.json.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const label = process.argv[2] ?? 'run';
const file = process.argv[3] ?? path.join(root, 'tests', 'bench', 'nav.pdf');
const results = { file: path.basename(file), label };
const started = Date.now();
const stamp = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
const record = (name, ms) => {
  results[name] = Math.round(ms);
  console.log(`  [${stamp()}] ${name.padEnd(40)} ${String(Math.round(ms)).padStart(7)} ms`);
};

const app = await electron.launch({
  args: ['--no-sandbox', root],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-nav-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf, null, { timeout: 60000 });

await app.evaluate(({ BrowserWindow }, f) => {
  const fsm = process.mainModule.require('node:fs');
  BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: f.path, name: f.name, data: new Uint8Array(fsm.readFileSync(f.path)) });
}, { path: file, name: path.basename(file) });
await win.waitForFunction(() => window.__inkleaf.tabCount() === 1, null, { timeout: 120000, polling: 5 });
const ids = await win.evaluate(() => window.__inkleaf.getDoc().pages.map((p) => p.id));
results.pages = ids.length;
console.log(`[${stamp()}] ${ids.length} pages`);

/** Resolves once this page's sharp render is on screen; ms counted from `from` in the window. */
const sharpAt = (id, from) => win.evaluate(async ([id, from]) => {
  const { viewer } = window.__inkleaf;
  const view = viewer.views.get(id);
  if (!view) throw new Error('no view for ' + id);
  const frame = () => new Promise((r) => { const t = setTimeout(r, 50); requestAnimationFrame(() => { clearTimeout(t); r(); }); });
  const s = performance.now();
  while (!view.renderedKey) {
    if (performance.now() - s > 20000) {
      throw new Error(`page never went sharp: ${JSON.stringify({ renderedKey: view.renderedKey, previewKey: view.previewKey, hidden: view.el.hidden })}`);
    }
    await frame();
  }
  await frame();
  await frame();
  return performance.now() - from;
}, [id, from]);

/** Moves to a page the way the page box or a link does (no smooth scroll). */
const goInstant = async (index) => {
  const from = await win.evaluate(([id]) => {
    const t = performance.now();
    window.__inkleaf.viewer.scrollToPage(id, false);
    return t;
  }, [ids[index]]);
  return sharpAt(ids[index], from);
};

/**
 * Presses a key the way the keyboard does, and times until the page the key
 * turned to is sharp and its scroll has landed.
 */
const press = async (key) => {
  const before = await win.evaluate(() => window.__inkleaf.viewer.currentPageId);
  const from = await win.evaluate(() => performance.now());
  await win.keyboard.press(key);
  const out = await win.evaluate(async ([from, before]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const frame = () => new Promise((r) => { const t = setTimeout(r, 50); requestAnimationFrame(() => { clearTimeout(t); r(); }); });
    const s = performance.now();
    let landed = 0;
    for (;;) {
      const id = viewer.currentPageId;
      const view = id && id !== before ? viewer.views.get(id) : null;
      if (!landed && !viewer.arriving) landed = performance.now() - from;
      if (view && view.renderedKey && !viewer.arriving) break;
      if (performance.now() - s > 20000) throw new Error(`no page after ${key}: ${JSON.stringify({ id, before, rendered: view?.renderedKey, arriving: !!viewer.arriving })}`);
      await frame();
    }
    await frame();
    await frame();
    return { ms: performance.now() - from, landed, page: getDoc().pageIndex(viewer.currentPageId) };
  }, [from, before]);
  results.pagesReached = [...(results.pagesReached ?? []), out.page];
  results.lastLanded = out.landed;
  return out.ms;
};

const settle = (ms = 250) => win.waitForTimeout(ms);
const average = async (name, times, fn) => {
  const runs = [];
  for (let i = 0; i < times; i++) {
    runs.push(await fn(i));
    await settle();
  }
  record(name, runs.reduce((a, b) => a + b, 0) / runs.length);
  results[`${name} runs`] = runs.map((r) => Math.round(r));
};

// start somewhere in the middle, settled
await goInstant(100);
await settle(400);

// 1. next page, the keyboard way (smooth scroll, as PageDown does it)
await average('next page (PageDown)', 5, async () => press('PageDown'));

// 2. back one page
await average('previous page (PageUp)', 5, async () => press('PageUp'));

// 3. far away, a page never seen
await average('jump far, page never seen', 4, async (i) => goInstant(400 + i * 10));

// 4. back to a page already read
await average('back to a page already read', 4, async (i) => {
  await goInstant(10 + i * 7);
  await settle(250);
  return goInstant(100);
});

// 5. next page with no smooth scroll, straight to the page
await average('next page (instant)', 5, async (i) => goInstant(102 + i));

// 6. the same in one-page view, where a page turn is the page and nothing else
await win.evaluate(() => window.__inkleaf.viewer.setMode('single'));
await goInstant(150);
await settle(400);
await average('one-page view: next page', 5, async () => press('PageDown'));
await average('one-page view: previous page', 5, async () => press('PageUp'));
await average('one-page view: back to a page read', 4, async (i) => {
  await goInstant(300 + i);
  await settle(250);
  return goInstant(150);
});
await win.evaluate(() => window.__inkleaf.viewer.setMode('continuous'));
await settle(400);

// what the app is holding afterwards
const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, mb: Math.round((m.memory?.workingSetSize ?? 0) / 1024) })));
results['memory: whole app (MB)'] = metrics.reduce((a, m) => a + m.mb, 0);
results['memory: renderer (MB)'] = metrics.filter((m) => m.type === 'Tab').reduce((a, m) => a + m.mb, 0);
console.log(`  [${stamp()}] memory: whole app ${results['memory: whole app (MB)']} MB, renderer ${results['memory: renderer (MB)']} MB`);

// scroll and zoom, to show they did not regress
await goInstant(200);
await settle(400);
let t = await win.evaluate(() => performance.now());
for (let i = 0; i < 20; i++) {
  await win.mouse.move(800, 500);
  await win.mouse.wheel(0, 400);
  await win.waitForTimeout(16);
}
await settle(300);
record('scroll 20 steps', await win.evaluate((t) => performance.now() - t, t));

t = await win.evaluate(() => performance.now());
await win.evaluate(() => window.__inkleaf.viewer.setScale(2));
await settle(600);
record('zoom to 2×', await win.evaluate((t) => performance.now() - t, t));

results.errors = errors.slice(0, 5);
await app.evaluate(({ app }) => app.exit(0));
const outFile = path.join(root, 'tests', 'bench', `nav-${label}.json`);
fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
console.log(`\nsaved ${path.relative(root, outFile)}`);
