// SPDX-License-Identifier: GPL-3.0-or-later
// The order a page's text is read in, for the two page shapes that need
// different answers: text that runs along a line is grouped into lines, and a
// page set in columns keeps the order the file drew it. The grouping is what
// makes an Arabic line read as words; without the column rule a vertical
// Chinese page reads across its columns and a two-character word is lost.
//
//   node scripts/build.mjs && xvfb-run -a node tests/page-text-order.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-order-'));
const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 20000 });

async function readText(file) {
  const data = fs.readFileSync(file).toString('base64');
  return win.evaluate(async ([b64, name]) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await window.__inkleaf.openFile({ path: null, name, data: bytes });
    await new Promise((r) => setTimeout(r, 600));
    const doc = window.__inkleaf.getDoc();
    const page = doc.pages[0];
    const proxy = await doc.sources.get(page.src).pdf.getPage(page.index + 1);
    const pt = await window.__inkleaf.debug.pageText(proxy);
    return { text: pt.text, norm: pt.norm };
  }, [data, path.basename(file)]);
}

console.log('the order a page is read in');

const vertical = await readText(path.join(root, 'tests/fixtures/vertical.pdf'));
check('a columned page keeps the file\'s own order', vertical.text.includes('上古'), JSON.stringify(vertical.text.slice(0, 60)));
check('and its two-character word is searchable', vertical.norm.includes('上古'), JSON.stringify(vertical.norm.slice(0, 60)));

const arabic = await readText(path.join(root, 'tests/fixtures/arabic-fold.pdf'));
check('an ordinary page still groups into lines', /\n| /.test(arabic.text) && !arabic.text.includes('عقدايجار'), JSON.stringify(arabic.text.slice(0, 60)));
check('and its line reads as words', arabic.text.includes('عقد إيجار'), JSON.stringify(arabic.text.slice(0, 60)));

await app.close();
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log('all checks passed');
