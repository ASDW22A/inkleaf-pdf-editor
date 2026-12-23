// SPDX-License-Identifier: GPL-3.0-or-later
// The combine list, in the app: the files it starts with, moving one, the page
// each row will start on, what the merged document is called, and Escape
// leaving everything as it was.
//
//   npm run test:combineorder-app

import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = createRequire(import.meta.url)('electron');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const fixture = (name) => path.join(root, 'tests/fixtures', name);
const pages = async (file) => (await PDFDocument.load(fs.readFileSync(file))).getPageCount();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-order-'));
const env = { ...process.env, INKLEAF_USER_DATA: profile };

const app = await electron.launch({ args: ['--no-sandbox', root], cwd: root, env });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.run, null, { timeout: 30000 });

/** A second copy, the way File Explorer starts one, hands its files to the running window. */
async function handOver(files) {
  const second = spawn(electronPath, ['--no-sandbox', root, '--merge', ...files], { env, stdio: 'ignore' });
  await new Promise((resolve) => { second.on('exit', resolve); setTimeout(resolve, 20000); });
  await win.waitForSelector('.combine-row', { timeout: 15000 });
  await sleep(1200); // the page counts land one at a time
}

const rows = () => win.locator('.combine-row');
const names = () => win.locator('.combine-name').allInnerTexts();
const tabs = () => win.locator('.tab').count();

// --- the list it starts with ------------------------------------------------------------------
await handOver([fixture('sample.pdf'), fixture('photo.pdf')]);
check('the list opens with both files', (await rows().count()) === 2, String(await rows().count()));
check('in name order, so nothing is reshuffled by opening it', (await names()).join(', ') === 'photo.pdf, sample.pdf', (await names()).join(', '));
const photoPages = await pages(fixture('photo.pdf'));
const samplePages = await pages(fixture('sample.pdf'));
const firstRowPages = await win.locator('.combine-pages').first().innerText();
check('the first row says how many pages it adds', firstRowPages.includes(String(photoPages)), firstRowPages);
check('and the second says where it starts', (await win.locator('.combine-pages').nth(1).innerText()).includes(`starting on page ${photoPages + 1}`),
  await win.locator('.combine-pages').nth(1).innerText());
check('the total counts both', (await win.locator('.combine-total').innerText()).includes(String(photoPages + samplePages)),
  await win.locator('.combine-total').innerText());

// --- moving one ------------------------------------------------------------------------------
await win.locator('.combine-row').nth(1).locator('.combine-up').click();
await sleep(300);
check('the up arrow moves a row above the one before it', (await names()).join(', ') === 'sample.pdf, photo.pdf', (await names()).join(', '));
check('and the page it starts on follows', (await win.locator('.combine-pages').nth(1).innerText()).includes(`starting on page ${samplePages + 1}`),
  await win.locator('.combine-pages').nth(1).innerText());

// --- combining in that order ------------------------------------------------------------------
await win.locator('.modal .btn-primary').click();
const opened = await win.waitForFunction((n) => window.__inkleaf.getDoc()?.name === n, 'sample+1.pdf', { timeout: 30000 }).then(() => true, () => false);
check('the merged document is named after the first row', opened, String(await win.evaluate(() => window.__inkleaf.getDoc()?.name)));
check('with every page of both files', (await win.evaluate(() => window.__inkleaf.getDoc()?.pages.length)) === photoPages + samplePages,
  String(await win.evaluate(() => window.__inkleaf.getDoc()?.pages.length)));

// --- Escape leaves everything as it was ---------------------------------------------------------
const before = await tabs();
await handOver([fixture('sample.pdf'), fixture('table.pdf')]);
await win.keyboard.press('Escape');
await sleep(800);
check('Escape closes the list', (await rows().count()) === 0);
check('and opens nothing', (await tabs()) === before, `${await tabs()} tabs, was ${before}`);

check('nothing went wrong in the page', errors.length === 0, errors.join(' | '));
// bounded: Playwright's close waits on a window that can still be holding a
// dialog, and a bare await there hangs the whole job (it did, in CI, for twelve
// minutes after every check had already passed)
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll combine-list checks passed.');
process.exit(failures ? 1 : 0);
