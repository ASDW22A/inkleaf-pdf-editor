import { _electron as electron } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root = '/tmp/stack';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-'));
const doc = process.argv[2];
const t0 = Date.now();
const app = await electron.launch({ args: ['--no-sandbox', root, ...(doc ? [doc] : [])], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const tWindow = Date.now() - t0;
await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 90000 });
const tPaint = Date.now() - t0;
const renderer = await win.evaluate(() => ({ now: Math.round(performance.now()), pages: window.__inkleaf.getDoc()?.pages.length ?? 0 }));
const mainUp = await app.evaluate(() => Math.round(process.uptime() * 1000));
const frames = async (n = 60) => win.evaluate(async (n) => {
  const el = document.querySelector('.viewport');
  const times = []; let last = performance.now(); let i = 0;
  await new Promise((res) => { const step = (t) => { times.push(t - last); last = t; el.scrollTop += 60; if (++i < n) requestAnimationFrame(step); else res(); }; requestAnimationFrame(step); });
  times.shift(); times.sort((a, b) => a - b);
  return { median: +times[Math.floor(times.length / 2)].toFixed(1), p95: +times[Math.floor(times.length * 0.95)].toFixed(1), max: +times[times.length - 1].toFixed(1) };
}, n);
const scroll = await frames(60);
const zoom = [];
for (let i = 0; i < 3; i++) {
  const ms = await win.evaluate(async () => { const t = performance.now(); await window.__inkleaf.run('zoom-in'); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return +(performance.now() - t).toFixed(1); });
  zoom.push(ms);
}
console.log(JSON.stringify({ doc: doc ?? '(none)', spawnToWindow: tWindow, spawnToFirstPaint: tPaint, rendererMsToFirstPaint: renderer.now, mainUptimeAtPaint: mainUp, pages: renderer.pages, scroll, zoom }, null, 1));
await app.close();
