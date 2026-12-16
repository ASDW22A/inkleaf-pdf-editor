// SPDX-License-Identifier: GPL-3.0-or-later
// Keeps Inkleaf up to date. New versions are published as GitHub releases
// (see "Publishing an update" in the README); the installed app checks for
// one a little after start-up, downloads it quietly, and offers a restart.
//
// Only the installed Windows/macOS/Linux builds can update themselves. The
// portable .exe and runs from source just report that updates aren't
// available, so "Check for updates" can say something useful; the Microsoft
// Store and Flatpak versions are updated by the Store and by Flatpak.

import { t } from '../shared/i18n';
import { app } from 'electron';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import type { UpdateState } from '../shared/api';

type Updater = typeof import('electron-updater').autoUpdater;

/**
 * What the updater did, and why it stopped, in a file next to the app's
 * settings. An update that fails on someone else's computer cannot be asked
 * questions, so this is the record we can ask them to send.
 */
function log(line: string) {
  try {
    appendFileSync(path.join(app.getPath('userData'), 'updater.log'), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // a log we cannot write must never be the reason an update fails
  }
}

let updater: Updater | null = null;
let report: (state: UpdateState) => void = () => {};
let manual = false;
let ready = false;
/** The version being downloaded, so a progress report can still name it. */
let pending = '';
/**
 * The last thing the updater said. A window that opens later asks for this, so
 * an update that finished while it was closed still says so on the screen
 * instead of going quiet.
 */
let last: UpdateState | null = null;

/** What the updater is doing now, for a window that has just opened. */
export function updatesState(): UpdateState | null {
  return last;
}

function why(): string | null {
  if (!app.isPackaged) return t('Updates only work in the installed app.');
  if (process.windowsStore) return t('Updates for the Microsoft Store version are handled by Microsoft Store.');
  if (process.env.FLATPAK_ID) return t('Updates for the Flatpak version are handled by Flatpak.');
  if (process.env.PORTABLE_EXECUTABLE_DIR) return t('The portable version can’t update itself. Download the new version from the releases page instead.');
  return null;
}

export function startUpdates(onState: (state: UpdateState) => void) {
  report = (state) => {
    last = state;
    onState(state);
  };
  if (why()) return;
  // the updater is a fair bit of code: it's loaded with the first check,
  // well after the window is up, rather than while the app is starting
  setTimeout(() => checkForUpdates(false), 15_000);
  setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
}

/** The updater, set up the first time it's needed. Null if it can't load. */
function loadUpdater(): Updater | null {
  if (updater) return updater;
  // loaded lazily so a missing or broken updater can never stop the app starting
  try {
    updater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
  } catch (err) {
    console.warn('updater unavailable', err);
    return null;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  // every release of this fork is tagged `v<version>-fork4`, and electron-updater
  // reads a suffix on the tag as a pre-release: left at its default it skips
  // those releases and never sees an update at all. It also looks for a
  // `fork4.yml` in that release first, and falls back to `latest.yml` when it
  // isn't there, which is the file the build writes.
  updater.allowPrerelease = true;
  log(`updater loaded, version ${app.getVersion()}, packaged ${app.isPackaged}`);
  updater.on('checking-for-update', () => {
    log('checking for an update');
    if (manual) report({ state: 'checking' });
  });
  updater.on('update-not-available', () => {
    if (manual) report({ state: 'none' });
    manual = false;
  });
  updater.on('update-available', (info) => {
    log(`update available: ${info.version}`);
    pending = info.version;
    report({ state: 'downloading', version: info.version, percent: 0 });
  });
  updater.on('download-progress', (p) => {
    log(`downloaded ${Math.round(p.percent)}% of ${p.total} bytes at ${Math.round(p.bytesPerSecond / 1024)} KB/s`);
    report({ state: 'downloading', version: pending, percent: Math.round(p.percent) });
  });
  updater.on('update-downloaded', (info) => {
    ready = true;
    pending = info.version;
    log(`downloaded ${info.version}, ready to install`);
    report({ state: 'ready', version: info.version });
  });
  updater.on('error', (err) => {
    const message = String(err?.message ?? err).split('\n')[0];
    log(`error: ${message}`);
    // An offline computer is normal, so a check that fails before anything
    // downloads stays quiet. A download that started and then failed is not:
    // silence there is how an update looks like it finished when it did not.
    if (manual || pending) report({ state: 'error', message });
    manual = false;
  });
  return updater;
}

export function checkForUpdates(byUser: boolean) {
  const reason = why();
  if (reason) {
    if (byUser) report({ state: 'unavailable', reason });
    return;
  }
  const u = loadUpdater();
  if (!u) return;
  if (ready) {
    if (byUser) report({ state: 'ready', version: pending });
    return;
  }
  manual = byUser;
  u.checkForUpdates().catch(() => {});
}

export function installUpdate() {
  if (!ready || !updater) {
    log('asked to install with nothing downloaded');
    return;
  }
  log('quitting to install the update');
  // not silent: the installer's window is the only sign it worked, and a
  // silent install that fails shows nothing at all
  updater.quitAndInstall(false, true);
}
