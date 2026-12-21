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

/** Records a caught error that the caller is about to swallow, naming where. */
export function logCaught(where: string, err: unknown) {
  logDebug(`${where}: ${err instanceof Error ? err.message : String(err)}`);
}
