// SPDX-License-Identifier: GPL-3.0-or-later
// What does Compare report for two Arabic PDFs that differ in a known way?
//
// Opens the real app on the first file and runs the comparison the window runs,
// then prints the count and every change it lists. The two fixtures differ in
// four ways a reader can see - one word, one number, one line gone, one line
// added - and in one way a reader cannot: the second file writes the same
// sentence with a tatweel where the first has harakat.
//
// Also checks that a document the app saves itself, and then reopens, compares
// the same way: the app's writer stores its own Arabic, and that text has to
// read back as the words on the page too.
//
//   npm run test:arabic-compare
//   xvfb-run -a node tests/arabic-compare.mjs [before.pdf] [after.pdf] [shots-dir]

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (i, fallback) => (process.argv[i] && process.argv[i].trim() ? path.resolve(process.argv[i]) : fallback);
const before = arg(2, path.join(root, 'tests/fixtures/arabic-compare-before.pdf'));
const after = arg(3, path.join(root, 'tests/fixtures/arabic-compare-after.pdf'));
const shots = arg(4, '');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-compare-'));

/** What a reader would say the four differences are, in the order they appear. */
const EXPECTED = [
  { removed: 'المشروع', added: 'البرنامج' },
  { removed: '١٢٥٠٠', added: '١٣٥٠٠' },
  { removed: 'المستأجر يدفع الضمان عند التوقيع.', added: null },
  { removed: null, added: 'تم تسليم المفتاح للمستأجر في موعده.' },
];

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const b64 = (file) => fs.readFileSync(file).toString('base64');

async function openApp(file) {
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(work, 'data-')) },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1400, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.debug, null, { timeout: 30000 });
  await win.waitForFunction(() => window.__inkleaf.getDoc() !== null, null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  return { app, win };
}

/** Runs the comparison the window runs and reads back what it put on screen. */
async function compare(win, beforeFile, afterFile, shot = '') {
  await win.evaluate(([b, a]) => {
    const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    // not awaited: the comparison stays on screen until it is closed
    window.__inkleaf.debug.compare({ name: 'before.pdf', bytes: bytes(b) }, { name: 'after.pdf', bytes: bytes(a) });
  }, [b64(beforeFile), b64(afterFile)]);
  await win.waitForSelector('.compare-view .cmp-page', { timeout: 120000 });
  await win.waitForTimeout(2500);
  const count = ((await win.textContent('.cmp-count')) ?? '').trim();
  const items = await win.$$eval('.cmp-item', (els) =>
    els.map((el) => ({
      page: el.querySelector('.cmp-item-page')?.textContent?.trim() ?? '',
      removed: el.querySelector('.cmp-del')?.textContent ?? null,
      added: el.querySelector('.cmp-add')?.textContent ?? null,
      dir: el.querySelector('.cmp-del, .cmp-add')?.getAttribute('dir') ?? '',
    })),
  );
  if (shot) {
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    await win.screenshot({ path: shot });
  }
  // close it before the next comparison: the window shows one at a time
  await win.keyboard.press('Escape');
  await win.waitForSelector('.compare-view', { state: 'detached', timeout: 30000 });
  return { count, items };
}

const report = (result) => {
  console.log(`  count: ${result.count}`);
  for (const [i, item] of result.items.entries()) {
    console.log(`  ${String(i + 1).padStart(2)}. ${item.page}  −${item.removed ?? ''}  +${item.added ?? ''}  [${item.dir}]`);
  }
};

// --- the comparison as the window shows it ----------------------------------
console.log(`\n${path.basename(before)} -> ${path.basename(after)}`);
{
  const { app, win } = await openApp(before);
  const result = await compare(win, before, after, shots ? path.join(shots, 'compare-before-after.png') : '');
  report(result);
  check(`four changes, one per difference a reader sees`, result.count === '4 changes', result.count);
  check(`each change is the whole word or line, in reading order`,
    JSON.stringify(result.items.map((i) => ({ removed: i.removed, added: i.added }))) === JSON.stringify(EXPECTED),
    JSON.stringify(result.items.map((i) => ({ removed: i.removed, added: i.added }))));
  check(`harakat and tatweel produce no change`,
    !result.items.some((i) => /ـــ|حُرِّر|حرر/.test(`${i.removed ?? ''}${i.added ?? ''}`)));
  check(`every change is shown right to left`, result.items.every((i) => i.dir === 'rtl'));

  // --- the same document, saved by the app and opened again -------------------
  const saved = path.join(work, 'saved.pdf');
  const bytes = await win.evaluate(async () => {
    const out = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc());
    return btoa(String.fromCharCode(...new Uint8Array(out.bytes)));
  });
  fs.writeFileSync(saved, Buffer.from(bytes, 'base64'));
  console.log(`\n  saved by the app: ${saved} (${fs.statSync(saved).size} bytes)`);
  await app.close();

  const again = await openApp(saved);
  const reopened = await compare(again.win, saved, saved);
  report(reopened);
  check(`a saved and reopened document shows no differences against itself`,
    reopened.count === 'No differences in the text.', reopened.count);
  const vsAfter = await compare(again.win, saved, after, shots ? path.join(shots, 'compare-reopened.png') : '');
  report(vsAfter);
  check(`a saved and reopened document still finds the four changes`,
    vsAfter.count === '4 changes', vsAfter.count);
  await again.app.close();
}

console.log(failures ? `\n${failures} failed` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
