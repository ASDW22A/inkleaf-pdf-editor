// SPDX-License-Identifier: GPL-3.0-or-later
// What the updater may do on its own.
//
// An update downloads on its own and installs only when he presses Restart.
// That is what he asked for: a bar with progress he can watch, and one button
// he presses at the end. With install-on-quit on, electron-updater runs the
// silent installer on an ordinary exit, so closing the app would install an
// update he never agreed to install; that stays off.
//
// This lives apart from updates.ts so it can be tested without electron.

export interface UpdaterSettings {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
}

export function applyUpdaterPolicy(u: UpdaterSettings): void {
  // the download starts by itself: he asked for a bar with progress and a
  // Restart he presses, not for the download to wait on a click
  u.autoDownload = true;
  // installing is still his: nothing installs on an ordinary quit
  u.autoInstallOnAppQuit = false;
}
