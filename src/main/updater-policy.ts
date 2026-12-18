// SPDX-License-Identifier: GPL-3.0-or-later
// What the updater may do on its own.
//
// Finding an update must never start one: the installer is about 170 MB, and on
// a metered connection that is the person's money. The offer comes first and
// the download starts on their click. Installing is the same: he asked for a
// ready prompt he presses himself, and with install-on-quit on, electron-updater
// runs the silent installer on an ordinary exit, so closing the app would
// install an update he never agreed to install. The only install path is the
// Restart button in the ready state.
//
// This lives apart from updates.ts so it can be tested without electron.

export interface UpdaterSettings {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
}

export function applyUpdaterPolicy(u: UpdaterSettings): void {
  u.autoDownload = false;
  u.autoInstallOnAppQuit = false;
}
