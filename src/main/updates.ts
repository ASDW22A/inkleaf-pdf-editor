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
  // Do not turn this off. electron-updater works it out from the running
  // version, which is a plain 3.4.13, so left alone it would be false. Every
  // release of this fork is tagged `v<version>-fork4`, and a suffix on the tag
  // reads as a pre-release: with this off it skips every release and never
  // sees an update at all. It also looks for `fork4.yml` in the release first,
  // and falls back to `latest.yml`, which is the file the build writes.
  //
  // What it does open: a release published as a pre-release is offered like
  // any other. The version guard below is what keeps one from being installed.
  //
  // What is left to check needs a certificate, not code. The download is
  // already checked against the sha512 in latest.yml, and electron-updater
  // checks the installer's publisher against `publisherName` in
  // app-update.yml, which electron-builder only writes when the installer is
  // signed. Unsigned, the release feed is the only thing between a published
  // file and this computer running it.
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
    // This fork publishes plain versions: package.json goes through the
    // release workflow and comes out as `v<version>-fork4` on a plain version.
    // A pre-release version in the feed therefore came from somewhere else,
    // and allowPrerelease above would otherwise install it. Refuse it, say so,
    // and make sure quitting does not install it either. Delete this when a
    // pre-release channel is actually wanted.
    if (!/^\d+\.\d+\.\d+$/.test(info.version)) {
      log(`refusing ${info.version}: the feed offered a version this fork does not publish`);
      if (updater) updater.autoInstallOnAppQuit = false;
      pending = '';
      report({ state: 'error', message: t('Update {version} is a pre-release, and this build only installs the plain releases. You can install it from the releases page.', { version: info.version }) });
      return;
    }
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
