// SPDX-License-Identifier: GPL-3.0-or-later
// What the printer row says about the printer it names.
//
// The window used to say the printer's name and nothing else: the main process
// threw the printer's own status away (every printer came back as status 0), so
// a printer that was offline, out of paper or paused looked exactly like one
// that was ready, and a job sent to it disappeared into its queue with the
// window saying the pages were ready to print.
//
// What is measured here:
//  - a ready printer adds no line at all (a line that is always there is a line
//    nobody reads);
//  - an offline printer is said in the window, and so is a second state on top
//    of it, in the order they matter;
//  - the system's default printer is marked in the list, not only used to pick
//    the opening selection;
//  - the same line and the same marker in the Arabic window, in Arabic.
//
//   node scripts/build.mjs && xvfb-run -a node tests/print-printer-state.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-printer-state-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-printer-state-'));
const record = path.join(out, 'printed.jsonl');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** The Windows flags, as winspool reports them. */
const OFFLINE = 0x00000080;
const PAPER_OUT = 0x00000010;
const PAUSED = 0x00000001;

async function fixture(file) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 3; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 60, y: 780, size: 18, font });
  }
  fs.writeFileSync(file, await pdf.save());
  return file;
}

async function launch(file, { language = 'en', status = 0 } = {}) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language, theme: 'dark' }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile, INKLEAF_FAKE_PRINTER: record, INKLEAF_FAKE_PRINTER_STATUS: String(status) },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1440, height: 960 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForTimeout(500);
  return { app, win, errors };
}

async function openPrint(win) {
  void win.evaluate(() => window.__inkleaf.run('print')).catch(() => {});
  await win.waitForSelector('.print-dialog .print-page[data-page]', { timeout: 30000 });
  await win.waitForFunction(() => {
    const select = document.querySelector('.print-printer');
    return select && select.options.length > 0 && !select.disabled;
  }, null, { timeout: 20000 });
  await win.waitForTimeout(400);
}

/** The state line as the window draws it: its words, and whether it is on screen. */
const stateLine = (win) => win.evaluate(() => {
  const line = document.querySelector('.print-printer-state');
  if (!line) return { exists: false };
  return {
    exists: true,
    shown: line.offsetParent !== null && line.getBoundingClientRect().height > 0,
    text: line.textContent.trim(),
    states: (line.dataset.state ?? '').split(' ').filter(Boolean),
  };
});

const printerOptions = (win) => win.evaluate(() => [...document.querySelectorAll('.print-printer option')].map((o) => ({ text: o.textContent, value: o.value })));

async function section(name, run) {
  console.log(name);
  try {
    await run();
  } catch (err) {
    failures++;
    console.error(`  ✗ the section threw before it finished: ${String(err?.message ?? err).split('\n')[0]}`);
  }
}

const file = await fixture(path.join(out, 'three-pages.pdf'));

await section('A printer that is ready says nothing', async () => {
  const { app, win, errors } = await launch(file, { status: 0 });
  try {
    await openPrint(win);
    const line = await stateLine(win);
    check('the state line is in the window', line.exists, JSON.stringify(line));
    check('and it is not drawn for a printer that is working', line.exists && !line.shown, JSON.stringify(line));
    check('it says nothing at all', !line.text, line.text);
    const options = await printerOptions(win);
    note('the printers', options.map((o) => o.text).join(' | '));
    check('the default printer is marked in the list', options.some((o) => /^✓\s/.test(o.text)), JSON.stringify(options));
    check('and the other one is not', options.filter((o) => /^✓\s/.test(o.text)).length === 1, JSON.stringify(options));
    check('the marker does not push the name out of the column', options.every((o) => !/\(default\)|\(افتراضي\)/.test(o.text)), JSON.stringify(options));
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('A printer that is offline says so', async () => {
  const { app, win, errors } = await launch(file, { status: OFFLINE });
  try {
    await openPrint(win);
    const line = await stateLine(win);
    note('the line', line.text);
    check('the line is drawn', line.exists && line.shown, JSON.stringify(line));
    check('it says the printer is offline', /offline/i.test(line.text), line.text);
    check('and it says what that means for the job', /queue/i.test(line.text), line.text);
    check('the state is on the element, for anyone styling or testing it', line.states.includes('offline'), JSON.stringify(line.states));
    await win.screenshot({ path: path.join(shots, 'printer-offline.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('Two states are both said, the one that stops the job first', async () => {
  const { app, win, errors } = await launch(file, { status: OFFLINE | PAPER_OUT | PAUSED });
  try {
    await openPrint(win);
    const line = await stateLine(win);
    note('the line', line.text);
    check('offline comes first', line.states[0] === 'offline', JSON.stringify(line.states));
    check('out of paper is said too', line.states.includes('paper-out'), JSON.stringify(line.states));
    check('and paused', line.states.includes('paused'), JSON.stringify(line.states));
    check('all of it is on screen in one line', line.shown && line.text.split(/\s{2,}|\.\s/).length >= 2, line.text);
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

await section('The Arabic window says it in Arabic', async () => {
  const { app, win, errors } = await launch(file, { language: 'ar', status: OFFLINE });
  try {
    await openPrint(win);
    const line = await stateLine(win);
    note('the line', line.text);
    check('the line is drawn', line.exists && line.shown, JSON.stringify(line));
    check('it is Arabic', /[\u0600-\u06FF]/.test(line.text), line.text);
    check('it does not fall back to the English words', !/offline/i.test(line.text), line.text);
    const options = await printerOptions(win);
    note('the printers', options.map((o) => o.text).join(' | '));
    check('the default marker needs no Arabic: it is the same mark', options.some((o) => /^✓\s/.test(o.text)), JSON.stringify(options));
    await win.screenshot({ path: path.join(shots, 'printer-offline-ar.png') });
    check('no page errors', errors.length === 0, errors.join(', '));
  } finally {
    await closeApp(app);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
