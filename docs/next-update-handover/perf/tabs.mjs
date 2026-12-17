import { _electron as electron } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root = '/tmp/stack';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-'));
const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
await win.waitForFunction(() => !!window.__inkleaf?.viewer);
for (const f of ['/tmp/perf-text-120.pdf', '/tmp/perf-image-3.pdf', '/tmp/perf-text-120.pdf']) {
  await win.evaluate(async (p) => { const f = await window.inkleaf.openPath(p); await window.__inkleaf.openFile(f); }, f);
  await win.waitForTimeout(800);
}
const names = await win.evaluate(() => window.__inkleaf.allDocs().map((d) => d.name));
const times = [];
for (let i = 0; i < 6; i++) {
  const ms = await win.evaluate(async (i) => {
    const docs = window.__inkleaf.allDocs();
    const target = docs[i % docs.length];
    const t = performance.now();
    await window.__inkleaf.run('next-tab');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return +(performance.now() - t).toFixed(1);
  }, i);
  times.push(ms);
}
console.log(JSON.stringify({ tabs: names.length, names, switchMs: times }, null, 1));
await app.close();
