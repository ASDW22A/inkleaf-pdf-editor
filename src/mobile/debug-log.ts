// SPDX-License-Identifier: GPL-3.0-or-later
// One line in the app's debug log, from the phone. The same gesture log the
// window writes to, so a failure that used to vanish on the phone is written
// down where a report can carry it.

export function logDebug(line: string) {
  try {
    window.inkleaf?.gestureLog?.(`${line}\n`);
  } catch {
    // nowhere left to say it
  }
}

/** Records a caught error that the caller is about to swallow, naming where. */
export function logCaught(where: string, err: unknown) {
  logDebug(`${where}: ${err instanceof Error ? err.message : String(err)}`);
}
