// SPDX-License-Identifier: GPL-3.0-or-later
// A letter no font on the computer can draw must not be saved quietly.
//
// Tibetan is a fair stand-in: no font that ships with the app covers it, and
// the fallback has no glyph for it either, so the page would show a box. The
// text layer used to keep the letter anyway, which is worse than a missing
// font: the file says a word the page does not show. This test types one,
// saves, and asks whether the save stopped to say so.
//
//   node scripts/build.mjs && xvfb-run -a node tests/undrawable-text.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-undrawable-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const LETTERS = 'ཀ ༄';
const blank = await PDFDocument.create();
blank.addPage([595, 842]);
const onDisk = path.join(work, 'doc.pdf');
fs.writeFileSync(onDisk, await blank.save());
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-undrawable-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, onDisk], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.waitForTimeout(800);

const type = async (id, text, y) => win.evaluate(([id, text, y]) => {
  const doc = window.__inkleaf.getDoc();
  doc.addAnnot(doc.pages[0].id, { id, type: 'text', x: 60, y, angle: 0, text, size: 16, font: 'sans', bold: false, italic: false, color: '#111111' });
  doc.commit();
}, [id, text, y]);

// The export itself must refuse rather than write a file whose words are boxes.
await type('t0', LETTERS, 800);
let refused = null;
try {
  await win.evaluate(async () => window.__inkleaf.exportPdf(window.__inkleaf.getDoc()));
} catch (err) {
  refused = String(err?.message ?? err);
}
note('save outcome', refused ? `refused: ${refused.split('\n')[0]}` : 'wrote the file');
check('a letter that cannot be drawn stops the save', refused !== null && /shapes/i.test(refused), refused ?? '');

// And through the app it is a question, not an error.
await type('t1', LETTERS, 760);
const before = fs.statSync(onDisk).mtimeMs;
await win.evaluate(() => { void window.__inkleaf.run('save'); });
const asked = await win.waitForSelector('.modal', { timeout: 10000 }).catch(() => null);
check('a save stops at a question instead of writing', !!asked);
if (asked) {
  const title = await win.evaluate(() => (document.querySelector('.modal-title')?.textContent ?? document.querySelector('.modal h2')?.textContent ?? '').trim());
  const buttons = await win.evaluate(() => [...document.querySelectorAll('.modal-actions button')].map((b) => b.textContent.trim()));
  note('question', `${title} ${JSON.stringify(buttons)}`);
  check('the question is about searchable text', /searchable/i.test(title), title);
  const anyway = buttons.findIndex((b) => /anyway/i.test(b));
  check('there is a way to save regardless', anyway >= 0, JSON.stringify(buttons));
  if (anyway >= 0) {
    await win.evaluate((i) => {
      const shown = [...document.querySelectorAll('.modal')].filter((m) => m.offsetParent !== null).pop();
      shown.querySelectorAll('.modal-actions button')[i].click();
    }, anyway);
    let wrote = false;
    for (let i = 0; i < 20 && !wrote; i++) {
      await win.waitForTimeout(400);
      wrote = fs.statSync(onDisk).mtimeMs > before;
    }
    check('Save Anyway wrote the file', wrote, 'the file was not rewritten');
    const body = await win.evaluate(() => {
      const shown = [...document.querySelectorAll('.modal')].filter((m) => m.offsetParent !== null).pop();
      return shown ? shown.textContent.trim() : '';
    });
    note('after saving', body.slice(0, 140));
    check('the person is told the words cannot be searched', /search/i.test(body), body.slice(0, 140));
    await win.evaluate(() => {
      const shown = [...document.querySelectorAll('.modal')].filter((m) => m.offsetParent !== null).pop();
      shown?.querySelector('.modal-actions button')?.click();
    });
  }
}
note('page errors', JSON.stringify(errors.slice(0, 3)));
check('no page errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));
// A window with a modal open can keep Playwright's close waiting for ever,
// so the test's exit must not depend on it.
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
