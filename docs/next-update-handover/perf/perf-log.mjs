import { _electron as electron } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root = '/tmp/perf1';
const doc = process.argv[2];
const runs = [];
for (let i = 0; i < 3; i++) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-'));
  const t0 = Date.now();
  const app = await electron.launch({ args: ['--no-sandbox', root, ...(doc ? [doc] : [])], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 90000 });
  const paint = Date.now() - t0;
  await win.waitForTimeout(400);
  const log = path.join(profile, 'gesture.log');
  const line = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('startup')).map((l) => l.replace(/^\S+ /, '')).join(' | ') : '(no log)';
  runs.push({ paint, line: line.trim() });
  await app.close();
}
console.log(JSON.stringify({ doc: doc ?? '(none)', runs }, null, 1));
