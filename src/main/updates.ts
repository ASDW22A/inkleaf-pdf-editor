// SPDX-License-Identifier: GPL-3.0-or-later
// Keeps Inkleaf up to date. New versions are published as GitHub releases
// (see "Publishing an update" in the README); the installed app checks for
// one a little after start-up, offers it, and downloads it when the person
// says so. What happens between those steps lives in update-flow.ts, where it
// can be driven with fake events.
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
import { createUpdateFlow, type UpdateFlow } from './update-flow';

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
let flow: UpdateFlow | null = null;
let report: (state: UpdateState) => void = () => {};

/** What the updater is doing now, for a window that has just opened. */
export function updatesState(): UpdateState | null {
  return flow ? flow.state() : null;
}

function why(): string | null {
  // INKLEAF_TEST_UPDATER lets a run from source use a local feed, so the
  // offer, the download and the install prompt can be driven end to end
  // without packaging a build.
  if (!app.isPackaged && !process.env.INKLEAF_TEST_UPDATER) return t('Updates only work in the installed app.');
  if (process.windowsStore) return t('Updates for the Microsoft Store version are handled by Microsoft Store.');
  if (process.env.FLATPAK_ID) return t('Updates for the Flatpak version are handled by Flatpak.');
  if (process.env.PORTABLE_EXECUTABLE_DIR) return t('The portable version can’t update itself. Download the new version from the releases page instead.');
  return null;
}

export function startUpdates(onState: (state: UpdateState) => void) {
  report = onState;
  if (why()) return;
  // the updater is a fair bit of code: it's loaded with the first check,
  // well after the window is up, rather than while the app is starting
  setTimeout(() => checkForUpdates(false), 15_000);
  setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
}

/**
 * electron-updater's one line about giving up on a delta, in words that make
 * sense to whoever reads the log next: it means the whole installer was
 * fetched instead of the changed blocks.
 */
function fallbackExplained(line: string): string {
  if (/cannot download differentially/i.test(line)) {
    return 'the differential download was not possible, so the whole installer was downloaded instead';
  }
  return line;
}

/** The updater, set up the first time it's needed. Null if it can't load. */
function loadUpdater(): UpdateFlow | null {
  if (flow) return flow;
  // loaded lazily so a missing or broken updater can never stop the app starting
  try {
    updater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
  } catch (err) {
    console.warn('updater unavailable', err);
    return null;
  }
  const u = updater;
  // Finding an update must never start one: the installer is 170 MB, and on a
  // metered connection that is his money. The offer comes first and the
  // download starts on his click. Install-on-quit stays on, so once he has
  // agreed to the download a ready update needs no second decision.
  u.autoDownload = false;
  u.autoInstallOnAppQuit = true;
  // Do not turn this off. electron-updater works it out from the running
  // version, which is a plain 3.4.21, so left alone it would be false. Every
  // release of this fork is tagged `v<version>-fork4`, and a suffix on the tag
  // reads as a pre-release: with this off it skips every release and never
  // sees an update at all. It also looks for `fork4.yml` in the release first,
  // and falls back to `latest.yml`, which is the file the build writes.
  //
  // What it does open: a release published as a pre-release is offered like
  // any other. The version guard in update-flow.ts is what keeps one from
  // being installed.
  //
  // What is left to check needs a certificate, not code. The download is
  // already checked against the sha512 in latest.yml, and electron-updater
  // checks the installer's publisher against `publisherName` in
  // app-update.yml, which electron-builder only writes when the installer is
  // signed. Unsigned, the release feed is the only thing between a published
  // file and this computer running it.
  u.allowPrerelease = true;
  // its own words go in the same log, and the one that matters is translated
  u.logger = {
    info: (m?: unknown) => log(String(m ?? '')),
    warn: (m?: unknown) => log(String(m ?? '')),
    error: (m?: unknown) => log(fallbackExplained(String(m ?? ''))),
  };
  log(`updater loaded, version ${app.getVersion()}, packaged ${app.isPackaged}`);
  flow = createUpdateFlow(u as never, (state) => report(state), log);
  return flow;
}

export function checkForUpdates(byUser: boolean) {
  const reason = why();
  if (reason) {
    if (byUser) report({ state: 'unavailable', reason });
    return;
  }
  const f = loadUpdater();
  if (!f) return;
  f.check(byUser);
}

/** Starts the download he agreed to, from the chip. */
export function downloadUpdate() {
  flow?.download();
}

/** Not now: quiet until the next launch or the next scheduled check. */
export function dismissUpdate() {
  flow?.dismiss();
}

export function installUpdate() {
  flow?.install();
}
