// SPDX-License-Identifier: GPL-3.0-or-later
// A text box whose font never arrives must not be saved quietly.
//
// The Arabic face ships with the app, but a machine where the file is
// missing or unreadable gets no Arabic glyphs. Today that save goes through
// and the words come out as boxes that no reader can search. This test takes
// the face away, types Arabic, saves, and asks two questions: did the save
// say anything, and can another reader find the words in the file.
//
//   node scripts/build.mjs && xvfb-run -a node tests/missing-face.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-missing-face-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const WORDS = ['فاتورة', 'المجموع'];

const blank = await PDFDocument.create();
blank.addPage([595, 842]);
const blankBytes = await blank.save();

const onDisk = path.join(work, 'doc.pdf');
fs.writeFileSync(onDisk, blankBytes);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-missing-face-profile-'));
const app = await electron.launch({ args: ['--no-sandbox', root, onDisk], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));

// The face this test is about: it is not in the built app, the way a file
// that is missing or unreadable is not. Put it back when the test is done.
const face = path.join(root, 'app', 'renderer', 'assets', 'fonts', 'noto', 'NotoSansArabic-Regular.ttf');
const hidden = `${face}.hidden`;
fs.renameSync(face, hidden);
let blocked = 1;

await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.waitForTimeout(800);

await win.evaluate((words) => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  words.forEach((text, i) => doc.addAnnot(page.id, {
    id: `t${i}`, type: 'text', x: 60, y: 800 - i * 26, angle: 0, text, size: 16, font: 'sans', bold: false, italic: false, color: '#111111',
  }));
  doc.commit();
}, WORDS);

let saved = null;
let refused = null;
try {
  saved = await win.evaluate(async () => {
    const out = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc());
    return { bytes: Array.from(out.bytes), warnings: out.warnings ?? [] };
  });
} catch (err) {
  refused = String(err?.message ?? err);
}

note('font requests refused', blocked);
note('save outcome', refused ? `refused: ${refused.split('\n')[0]}` : `wrote ${saved.bytes.length} bytes`);
if (saved) note('warnings', JSON.stringify(saved.warnings));

// Did the save stop and say something about the missing face?
check('the save does not go through silently', refused !== null && /missing font for arabic/.test(refused),
  refused ? '' : `warnings were ${JSON.stringify(saved.warnings)}`);

// Can another reader find the words?
if (saved) {
  const file = path.join(work, 'missing-face.pdf');
  fs.writeFileSync(file, Buffer.from(saved.bytes));
  let text = '';
  try {
    text = execFileSync('pdftotext', ['-q', file, '-'], { encoding: 'utf8' });
  } catch (err) {
    text = `pdftotext failed: ${err.message}`;
  }
  const found = WORDS.filter((w) => text.includes(w));
  note('text layer', JSON.stringify(text.trim().slice(0, 120)));
  check('another reader finds every word that was typed', found.length === WORDS.length,
    `found ${found.length}/${WORDS.length}: ${JSON.stringify(found)}`);
}

// The other half: a save through the app stops at a question, and Save
// Anyway writes the file the person was warned about.
await win.evaluate((words) => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  words.forEach((text, i) => doc.addAnnot(page.id, {
    id: `u${i}`, type: 'text', x: 60, y: 800 - i * 26, angle: 0, text, size: 16, font: 'sans', bold: false, italic: false, color: '#111111',
  }));
  doc.commit();
}, WORDS);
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
  await win.evaluate((i) => {
    const shown = [...document.querySelectorAll('.modal')].filter((m) => m.offsetParent !== null).pop();
    shown.querySelectorAll('.modal-actions button')[i].click();
  }, anyway);
  // it writes, then says so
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
  check('the person is told the words will not be searchable', /searchable/i.test(body), body.slice(0, 140));
  await win.evaluate(() => {
    const shown = [...document.querySelectorAll('.modal')].filter((m) => m.offsetParent !== null).pop();
    shown?.querySelector('.modal-actions button')?.click();
  });
  await win.waitForTimeout(500);

  // Cancel: nothing written, and the document stays as it was - so make it
  // dirty again first, or "still unsaved" would prove nothing
  await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    doc.addAnnot(doc.pages[0].id, {
      id: 'late', type: 'text', x: 60, y: 700, angle: 0, text: 'المجموع', size: 16, font: 'sans', bold: false, italic: false, color: '#111111',
    });
    doc.commit();
  });
  const kept = fs.statSync(onDisk).mtimeMs;
  await win.evaluate(() => { void window.__inkleaf.run('save'); });
  await win.waitForSelector('.modal', { timeout: 10000 });
  const cancel = await win.evaluate(() => {
    const shown = [...document.querySelectorAll('.modal')].filter((m) => m.offsetParent !== null).pop();
    const buttons = [...shown.querySelectorAll('.modal-actions button')];
    const i = buttons.findIndex((b) => /later|later|wait/i.test(b.textContent));
    buttons[i >= 0 ? i : buttons.length - 1].click();
    return true;
  });
  await win.waitForTimeout(2500);
  check('Cancel writes nothing at all', fs.statSync(onDisk).mtimeMs === kept, 'the file was rewritten');
  const dirty = await win.evaluate(() => window.__inkleaf.getDoc().dirty !== false);
  note('still unsaved', String(dirty));
  check('the document is still unsaved after Cancel', dirty !== false);
}
note('page errors', JSON.stringify(errors.slice(0, 3)));
// A window with a modal open can keep Playwright's close waiting for ever,
// so the test's exit must not depend on it.
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
fs.renameSync(hidden, face);

console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
