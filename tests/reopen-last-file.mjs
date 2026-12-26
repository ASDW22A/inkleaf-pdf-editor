// SPDX-License-Identifier: GPL-3.0-or-later
// The app starts on the home page. Opening last time's files is a switch in
// Settings, off until someone turns it on: with it on, the file that was open
// comes back on the page it was on. A file moved away since is not opened, and
// nothing is opened in its place: the window comes up on the home page, says
// once and quietly where the file was looked for, and forgets it - so the next
// start has nothing to repeat.
//
//   node scripts/build.mjs && xvfb-run -a node tests/reopen-last-file.mjs
//
// INKLEAF_SHOTS_DIR=<folder> keeps the screenshots.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.INKLEAF_SHOTS_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-reopen-shots-'));

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-reopen-'));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-reopen-docs-'));
const lease = path.join(folder, 'lease.pdf');
const other = path.join(folder, 'other.pdf');
fs.copyFileSync(path.join(root, 'tests/fixtures/paragraph.pdf'), lease);
fs.copyFileSync(path.join(root, 'tests/fixtures/paragraph.pdf'), other);
const sessionFile = path.join(profile, 'session.json');

const session = () => {
  try {
    return JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  } catch {
    return null;
  }
};
const remembered = () => (session()?.windows ?? []).flatMap((w) => (w.tabs ?? []).map((t) => t.path));

/**
 * Starts the app the way a person does: from the shortcut with nothing (the
 * last session comes back), or with files double-clicked in the file manager.
 */
async function start(files = []) {
  const app = await electron.launch({ args: ['--no-sandbox', root, ...files], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave, null, { timeout: 60000 });
  // the page is up; give last session's files (or the ones on the command line)
  // the moment they need to arrive
  await win.waitForTimeout(files.length ? 4000 : 2500);
  return { app, win };
}

const tabs = (win) => win.evaluate(() => window.__inkleaf.allDocs().map((d) => d.path));
/** The home page is what is on screen when there is no document (the app marks it with no-doc). */
const homePage = (win) => win.evaluate(() => {
  const app = document.querySelector('#app');
  const home = document.querySelector('.home');
  return !!app?.classList.contains('no-doc') && !!home && home.getBoundingClientRect().height > 0;
});
const toasts = (win) => win.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => ({
  text: t.textContent ?? '',
  info: t.classList.contains('toast-info'),
  error: t.classList.contains('toast-error'),
})));
/** Only the line about a file that could not be found (the app has other tips of its own). */
const missingLines = async (win) => (await toasts(win)).filter((t) => t.text.includes('couldn’t find'));
const modal = (win) => win.evaluate(() => !!document.querySelector('.modal, .modal-backdrop'));
const shot = async (win, name) => {
  fs.mkdirSync(shots, { recursive: true });
  const file = path.join(shots, name);
  await win.screenshot({ path: file });
  console.log(`   shot ${file}`);
  return file;
};
const closeTab = async (win) => {
  await win.evaluate(() => window.__inkleaf.run('close-tab'));
  await win.waitForTimeout(500);
};
/** The session on disk is what the next start reads: wait for the app to have written this one. */
const settle = (win) => win.waitForTimeout(3500);
const settingsFile = path.join(profile, 'settings.json');
/** Turns the reopen switch on the way the Settings dialog does, for the starts that test it. */
const reopenOn = () => {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {
    saved = {};
  }
  fs.writeFileSync(settingsFile, JSON.stringify({ ...saved, reopenSession: true }, null, 2));
};

// 1. a file is opened, and the app is quit -------------------------------------------------
{
  const { app, win } = await start([lease]);
  check('a file opened from the file manager is open', (await tabs(win))[0] === lease, JSON.stringify(await tabs(win)));
  await settle(win);
  check('the session on disk remembers it', remembered().includes(lease), JSON.stringify(session()));
  await shot(win, '0-open-before-quit.png');
  await closeApp(app);
}

// 2. started again from the shortcut, as it comes: the home page, with the file
//    it remembers offered there rather than opened ----------------------------------------------------
{
  const { app, win } = await start();
  const open = await tabs(win);
  check('with the switch off, starting without a file opens the home page', open.length === 0 && (await homePage(win)), JSON.stringify(open));
  const offered = await win.evaluate(() => [...document.querySelectorAll('#welcome .recent-card')].map((b) => b.getAttribute('title')));
  check('last time’s file is offered there instead', offered.includes(lease), JSON.stringify(offered));
  await shot(win, '1-home-page.png');
  // and pressing it is the choice: the file opens
  await win.click(`#welcome .recent-card[title="${lease}"]`);
  check('pressing it opens the file', await win.waitForFunction((p) => window.__inkleaf.allDocs().some((d) => d.path === p), lease, { timeout: 20000 }).then(() => true, () => false),
    JSON.stringify(await tabs(win)));
  await settle(win);
  await closeApp(app);
}

// from here on the switch is on, which is what the rest of this file is about
reopenOn();

// 3. started again from the shortcut, with the switch on: the file comes back -------------------------------------
{
  const { app, win } = await start();
  const open = await tabs(win);
  check('with it on, the file that was open comes back on its own', open.length === 1 && open[0] === lease, JSON.stringify(open));
  check('and it is the document in the window, not the home page', !(await homePage(win)));
  check('nothing is said about it', (await missingLines(win)).length === 0);
  check('no dialog is in the way', !(await modal(win)));
  await shot(win, '2-reopened.png');
  await closeApp(app);
}

// 4. the file is moved away, then the app is started ------------------------------------------
fs.renameSync(lease, `${lease}.moved`);
{
  const { app, win } = await start();
  const open = await tabs(win);
  check('the home page opens instead of a file that is gone', open.length === 0 && (await homePage(win)), JSON.stringify(open));
  const said = await missingLines(win);
  check('one quiet line says so', said.length === 1 && said[0].info && !said[0].error, JSON.stringify(await toasts(win)));
  check('the line names the file and where it was looked for',
    said.some((t) => t.text.includes('lease.pdf') && t.text.includes(folder)), JSON.stringify(said));
  check('the window is not blocked by a dialog', !(await modal(win)));
  // a native dialog would hold the app behind the window, so a call that has
  // to cross to it and back is the proof that nothing is in the way
  const answered = await win.evaluate(() => Promise.race([
    window.inkleaf.recentFiles().then(() => true).catch(() => false),
    new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
  ]));
  check('the window still answers', answered === true);
  await shot(win, '2-missing.png');
  await settle(win);
  check('the gone file is dropped from the session', !remembered().includes(lease), JSON.stringify(session()));
  await closeApp(app);
}

// 5. started once more: nothing is repeated ----------------------------------------------------
{
  const { app, win } = await start();
  check('nothing reopens', (await tabs(win)).length === 0 && (await homePage(win)));
  check('and nothing is said again', (await missingLines(win)).length === 0, JSON.stringify(await toasts(win)));
  await shot(win, '3-quiet-next-start.png');
  await closeApp(app);
}

// 6. a file that was only looked at is not remembered --------------------------------------------
{
  fs.renameSync(`${lease}.moved`, lease);
  const { app, win } = await start([lease, other]);
  check('two files are open', (await tabs(win)).length === 2, JSON.stringify(await tabs(win)));
  check('the second one is in front', (await tabs(win))[1] === other, JSON.stringify(await tabs(win)));
  await closeTab(win);
  check('it is closed again', (await tabs(win)).length === 1, JSON.stringify(await tabs(win)));
  await settle(win);
  await closeApp(app);

  const again = await start();
  const open = await tabs(again.win);
  check('only the file still open comes back', open.length === 1 && open[0] === lease, JSON.stringify(open));
  check('the one only looked at does not', !open.includes(other), JSON.stringify(open));
  await shot(again.win, '4-only-the-open-one.png');
  await again.app.close();
}

// 7. a session file cut in half by a crash loses nothing else -------------------------------------
{
  // a crash in the middle of a write is what the one-step write avoids; a file
  // already broken by something else must not take the app down with it
  fs.writeFileSync(sessionFile, '{"version":2,"windows":[{"tabs":[{"path":');
  const { app, win } = await start();
  check('a broken session file opens on the home page', (await tabs(win)).length === 0 && (await homePage(win)));
  check('with nothing said about it', (await missingLines(win)).length === 0);
  await closeApp(app);
}

console.log(`\nscreenshots in ${shots}`);
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
