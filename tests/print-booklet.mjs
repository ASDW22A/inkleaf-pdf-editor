// SPDX-License-Identifier: GPL-3.0-or-later
// A booklet is only foldable if it is printed on both sides, turned on the
// short edge. The window drew the imposition right, but it left the flip to the
// printer's own default, so a printer set to one side printed every sheet on
// one side: the pages came out in the fold order on separate sheets, and
// nothing could be folded out of them.
//
// The job is read where the printer is handed it - the main process's own
// print call - so what is checked is what a printer would be told, not the
// window's opinion of itself.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-booklet.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-booklet-'));
const profile = path.join(out, 'profile');
fs.mkdirSync(profile, { recursive: true });

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// six pages, the document the fold order is worked out for
const file = path.join(root, 'tests', 'fixtures', 'mixed.pdf');

const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 40000 });
await win.evaluate(() => window.__inkleaf.autosave?.setEnabled(false));
await win.waitForTimeout(800);

// what the printer is told, and what the sheets carry
await app.evaluate(({ BrowserWindow }) => {
  const wc = BrowserWindow.getAllWindows()[0].webContents;
  wc.print = (opts, done) => {
    wc.executeJavaScript(`(() => {
      const imgs = [...document.querySelectorAll('#print-root img')];
      return { sides: imgs.map((i) => i.getAttribute('data-pages')) };
    })()`).then((r) => {
      globalThis.__printed = { ...r, opts };
      done(false, 'cancelled');
    });
  };
});

const openPrint = async () => {
  await win.keyboard.press('Control+p');
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.waitForTimeout(900);
};
const pressPrint = async () => {
  await app.evaluate(() => { globalThis.__printed = undefined; });
  await win.evaluate(() => document.querySelector('.modal .btn-primary').click());
  let printed;
  for (let waited = 0; waited < 20000 && !printed; waited += 250) {
    printed = await app.evaluate(() => globalThis.__printed);
    if (!printed) await new Promise((r) => setTimeout(r, 250));
  }
  await win.waitForTimeout(400);
  return printed;
};
const rows = () => win.evaluate(() => ({
  chosen: document.querySelector('input[name="print-duplex"]:checked')?.value,
  disabled: [...document.querySelectorAll('.print-duplex input')].map((i) => i.disabled),
  hint: !!document.querySelector('.print-booklet-hint') && !document.querySelector('.print-booklet-hint').hidden,
}));

await openPrint();

// --- the printer's own flip, when the sheets are not a booklet ---------------
await win.click('.print-duplex-row label.choice-row[data-value="long"]');
await win.waitForTimeout(200);
let printed = await pressPrint();
check('one side each, the flip chosen is the one the printer is told', printed?.opts?.duplexMode === 'longEdge', JSON.stringify(printed?.opts));

// --- a booklet asks for both sides, on the short edge ------------------------
console.log('A booklet is printed on both sides, on the short edge');
await openPrint();
await win.check('.print-booklet');
await win.waitForTimeout(500);
const locked = await rows();
check('the flip rows are locked', locked.disabled.length === 4 && locked.disabled.every(Boolean), JSON.stringify(locked.disabled));
check('and they show the edge a booklet folds on', locked.chosen === 'short', String(locked.chosen));
check('the tip still says how to fold it', locked.hint);
printed = await pressPrint();
check('the printer is asked for both sides, on the short edge', printed?.opts?.duplexMode === 'shortEdge', JSON.stringify(printed?.opts));
check('and the six pages sit on four sides', printed?.sides?.length === 4, JSON.stringify(printed?.sides));
check('in the fold order, one and two facing out', printed?.sides?.join('|') === '1|2|6,3|4,5', JSON.stringify(printed?.sides));

// --- and the printer's own flip comes back when the booklet is unticked ------
// in the same window: the flip is the person's, the booklet only borrows it
await openPrint();
if (await win.isChecked('.print-booklet')) await win.uncheck('.print-booklet');
await win.click('.print-duplex-row label.choice-row[data-value="long"]');
await win.waitForTimeout(300);
await win.check('.print-booklet');
await win.waitForTimeout(400);
const borrowed = await rows();
check('a booklet takes the flip row over', borrowed.chosen === 'short' && borrowed.disabled.every(Boolean), JSON.stringify(borrowed));
await win.uncheck('.print-booklet');
await win.waitForTimeout(400);
const freed = await rows();
check('unticking the booklet gives the flip rows back', freed.disabled.every((d) => !d), JSON.stringify(freed.disabled));
check('with the choice the printer had before it', freed.chosen === 'long', String(freed.chosen));
printed = await pressPrint();
check('and that choice goes out again', printed?.opts?.duplexMode === 'longEdge', JSON.stringify(printed?.opts));
check('no page errors', errors.length === 0, errors.join(', '));

await closeApp(app);
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
