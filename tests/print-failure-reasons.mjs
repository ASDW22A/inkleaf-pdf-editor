// SPDX-License-Identifier: GPL-3.0-or-later
// What a print failure says. Two failures the window used to keep to itself:
// a printer list that could not be read was reported as "no printer is
// installed", and a job that came back not printed and without a reason closed
// the window as if the pages had gone to paper. The list now says the cause it
// was given, and a job that fails says so, with the printer's name.
//
// The failures are made where they happen - the main process's own handlers -
// so the window is answering a real bridge answer, not a stubbed one.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-failure-reasons.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-print-fail-'));
const profile = path.join(out, 'profile');
fs.mkdirSync(profile, { recursive: true });

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let i = 0; i < 3; i++) {
  const page = pdf.addPage([595, 842]);
  page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
}
const file = path.join(out, 'three-pages.pdf');
fs.writeFileSync(file, await pdf.save());

async function launch() {
  const app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(800);
  return { app, win, errors };
}

const openPrint = async (win) => {
  await win.keyboard.press('Control+p');
  await win.waitForSelector('.modal .print-printer', { timeout: 30000 });
  await win.waitForTimeout(1200);
};

// --- the printer list cannot be read ----------------------------------------
{
  console.log('A printer list that could not be read says so');
  const { app, win, errors } = await launch();
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('print:printers');
    ipcMain.handle('print:printers', async () => { throw new Error('The RPC server is unavailable'); });
  });
  await openPrint(win);
  const said = await win.evaluate(() => ({
    note: document.querySelector('.print-printer-note')?.textContent ?? '',
    choice: document.querySelector('.print-printer')?.textContent ?? '',
  }));
  check('the window names the cause it was given', /could not be read/.test(said.note) && /RPC server is unavailable/.test(said.note), said.note);
  check('and does not claim no printer is installed', !/No printer is installed/.test(said.note), said.note);
  check('the printer choice says the list is unavailable', /unavailable/i.test(said.choice), said.choice);
  check('the bridge wrapper is not passed on as the cause', !/invoking remote method/.test(said.note), said.note);
  check('no page errors', errors.length === 0, errors.join(', '));
  await closeApp(app);
}

// --- a job that fails without a reason --------------------------------------
{
  console.log('A job that fails without a reason still says it failed');
  const { app, win, errors } = await launch();
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('window:print');
    ipcMain.handle('window:print', async () => ({ ok: false }));
  });
  await openPrint(win);
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.evaluate(() => {
    // the window's own Print button, not the Print-to-file toggle beside it
    const print = document.querySelector('.modal .btn-primary');
    print.click();
  });
  let said = '';
  for (let waited = 0; waited < 20000 && !said; waited += 250) {
    said = await win.evaluate(() => {
      const modal = document.querySelector('.modal')?.textContent ?? '';
      const toast = document.querySelector('.toast')?.textContent ?? '';
      return /did not take the job|didn’t work/.test(modal + toast) ? (modal + ' ' + toast).trim() : '';
    });
    if (!said) await win.waitForTimeout(250);
  }
  check('the window says the job did not print', !!said, said || 'nothing was said at all');
  check('and it names the reason it has, which is that there was none', /did not take the job/.test(said), said);
  check('no page errors', errors.length === 0, errors.join(', '));
  await closeApp(app);
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
