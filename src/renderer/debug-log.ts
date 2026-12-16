// SPDX-License-Identifier: GPL-3.0-or-later
// One line in the app's debug log, from the window. Same file main writes
// (gesture.log beside the settings), so a report from someone else's computer
// carries the failures that used to vanish.

export function logDebug(line: string) {
  try {
    window.inkleaf.gestureLog?.(`${line}\n`);
  } catch {
    // nowhere left to say it
  }
}
