// SPDX-License-Identifier: GPL-3.0-or-later
// Attachments: the files a PDF carries inside itself. The window is opened
// from the ribbon, the file's own attachment is listed, another file is
// attached, and the saved PDF is opened with pikepdf to see what it really
// carries - the name tree and the bytes, not what the window said.
//
//   node scripts/build.mjs && xvfb-run -a node tests/attachments.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-attach-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('Page 1', { x: 60, y: 780, size: 24, font });
  fs.writeFileSync(file, await pdf.save());
  return file;
}

/** Puts a file inside a PDF the way another program would, so the app has to read it out. */
function attachWithPython(file, name, text) {
  execFileSync('python3', ['-c', `
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1], allow_overwriting_input=True)
pdf.attachments[sys.argv[2]] = pikepdf.AttachedFileSpec(pdf, sys.argv[3].encode())
pdf.save(sys.argv[1])
`, file, name, text, file]);
  return file;
}

/** What a PDF really carries, read by pikepdf: name → bytes. */
function carried(file) {
  const json = execFileSync('python3', ['-c', `
import sys, json, pikepdf
pdf = pikepdf.open(sys.argv[1])
print(json.dumps({name: pdf.attachments[name].get_file().read_bytes().decode('utf-8', 'replace') for name in pdf.attachments.keys()}))
`, file], { encoding: 'utf8' });
  return JSON.parse(json);
}

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', theme: 'light' }));
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.thumb'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(400);
  return { app, win, errors };
}

/**
 * Closes the window: the document is dirty by then and a dirty window asks
 * before it closes, with nobody here to answer.
 */
async function close(app, win) {
  await win.evaluate(() => {
    const open = window.__inkleaf.getDoc();
    if (open) open.markSaved(open.name, open.path);
  }).catch(() => {});
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
}

/** Saves the open document the way a save would, and writes it where pikepdf can read it. */
async function save(win, name) {
  const bytes = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
  const file = path.join(out, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

/** Drops a file on the window, through the window's own drop handler. */
async function dropFile(win, bytes, name) {
  await win.evaluate(async ({ bytes, name }) => {
    const file = new File([new Uint8Array(bytes)], name, { type: 'text/plain' });
    const data = new DataTransfer();
    data.items.add(file);
    const target = document.querySelector('.modal .attach-body');
    for (const kind of ['dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }));
    }
    await new Promise((r) => setTimeout(r, 80));
  }, { bytes, name });
  await win.waitForFunction((wanted) => [...document.querySelectorAll('.modal .attach-name')].some((el) => el.textContent === wanted), name, { timeout: 20000 });
}

/** Presses the ribbon's Attachments button, which lives on the Insert tab. */
async function pressAttachments(win) {
  await win.evaluate(async () => {
    if (!document.querySelector('#ribbon')) await window.__inkleaf.run('toggle-ribbon');
    document.querySelector('#ribbon [data-tab="insert"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
  });
  await win.click('#ribbon [data-command="attachments"]');
  await win.waitForSelector('.modal .attach-body', { timeout: 20000 });
}

// --- a PDF that already carries a file ---------------------------------------
{
  console.log('Insert > Pictures > Attachments, on a PDF that already carries one');
  const file = attachWithPython(await fixture(path.join(out, 'carried.pdf')), 'notes.txt', 'carried from the file');
  const { app, win, errors } = await launch(file);
  await pressAttachments(win);
  const listed = await win.locator('.modal .attach-name').allTextContents();
  check('the window lists the file the PDF already carries', listed.includes('notes.txt'), listed.join(','));
  const count = await win.locator('.modal .field-hint').first().textContent();
  check('and counts it', /1 file is attached/.test(count ?? ''), count ?? '');

  const fresh = Buffer.from('attached from the window\n');
  await dropFile(win, Array.from(fresh), 'scan.txt');
  await win.click('.modal .modal-actions .btn-primary');
  await win.waitForTimeout(500);

  const saved = await save(win, 'with-two.pdf');
  const carries = carried(saved);
  check('the saved PDF carries both files', Object.keys(carries).sort().join(',') === 'notes.txt,scan.txt', Object.keys(carries).join(','));
  check('the file that was already there kept its bytes', carries['notes.txt'] === 'carried from the file', JSON.stringify(carries['notes.txt']));
  check('the file attached in the window went in whole', carries['scan.txt'] === 'attached from the window\n', JSON.stringify(carries['scan.txt']));

  // one undo step, and it takes the new file back out of the document
  await win.evaluate(() => window.__inkleaf.run('undo'));
  await win.waitForTimeout(400);
  const afterUndo = await win.evaluate(() => window.__inkleaf.getDoc().attachments.map((f) => f.name));
  check('one undo takes the new attachment back out', afterUndo.join(',') === 'notes.txt', afterUndo.join(','));

  check('no page errors', errors.length === 0, errors.join(', '));
  await close(app, win);
}

// --- a PDF that carries nothing ----------------------------------------------
{
  console.log('Attachments on a PDF that carries nothing');
  const file = await fixture(path.join(out, 'plain.pdf'));
  const { app, win, errors } = await launch(file);
  await pressAttachments(win);
  const empty = await win.locator('.modal .attach-empty').textContent();
  check('the window says there is nothing attached', /Nothing is attached/.test(empty ?? ''), empty ?? '');
  const shown = await win.locator('.modal .attach-empty').isVisible();
  check('and the line is the one on screen', shown);
  // pressing OK without attaching anything changes nothing and saves nothing
  await win.click('.modal .modal-actions .btn-primary');
  await win.waitForTimeout(400);
  const carries = carried(await save(win, 'plain-saved.pdf'));
  check('the saved PDF still carries no files', Object.keys(carries).length === 0, Object.keys(carries).join(','));
  check('no page errors', errors.length === 0, errors.join(', '));
  await close(app, win);
}

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
