// SPDX-License-Identifier: GPL-3.0-or-later
// Where the app writes down what it could not do.
//
// Two things live here: the log (the same gesture.log the input diagnostic
// writes to, rotated once at 256 KB) and the small JSON files the app keeps
// beside it. Both used to fail silently, which is how a lost setting or a
// session that did not come back turned into "the app is being weird" with
// nothing to look at afterwards.

import { appendFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 256 * 1024;

let directory = '';
let sink: ((message: string) => void) | null = null;
let complained = false;

/** Where the log and the JSON files go. Main sets this from the user data folder. */
export function useLogDirectory(dir: string) {
  directory = dir;
}

export function logFile(): string {
  return path.join(directory, 'gesture.log');
}

/** Somewhere the person can see it, once a failure matters to them. */
export function setNoticeSink(fn: (message: string) => void) {
  sink = fn;
}

/**
 * One line in the log. Never throws: a log that cannot be written must not be
 * the reason something else fails, so the failure goes to stderr once instead.
 */
export function logDebug(line: string) {
  const text = String(line ?? '').slice(0, 8192);
  if (!text || !directory) return;
  try {
    const file = logFile();
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, path.join(directory, 'gesture.1.log'));
    } catch {
      // no file yet, or nothing to rotate
    }
    appendFileSync(file, `${new Date().toISOString()} ${text}\n`);
  } catch (err) {
    if (!complained) {
      complained = true;
      console.warn('the debug log cannot be written', err);
    }
  }
}

/**
 * Writes one of the app's small JSON files. A failure is logged and, when the
 * loss is something the person will notice (their settings, the session),
 * said out loud through the notice sink rather than swallowed.
 */
export function writeJson(file: string, value: unknown, options: { tell?: string } = {}) {
  try {
    writeFileSync(file, JSON.stringify(value));
    return true;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    logDebug(`could not write ${path.basename(file)}: ${why}`);
    if (options.tell) sink?.(options.tell);
    return false;
  }
}

/**
 * The same write, in a way a crash or a power cut cannot cut in half: the new
 * file is written beside the old one and then renamed over it, and a rename is
 * one step, so a reader finds either the whole old file or the whole new one.
 * The session is written this way because it is written while the app is in
 * use, so the moment it is being replaced is a moment someone can be pulling
 * the plug.
 */
export function writeJsonAtomic(file: string, value: unknown, options: { tell?: string } = {}) {
  const temp = `${file}.new`;
  try {
    writeFileSync(temp, JSON.stringify(value));
    renameSync(temp, file);
    return true;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    logDebug(`could not write ${path.basename(file)}: ${why}`);
    try { rmSync(temp, { force: true }); } catch { /* nothing was left behind */ }
    if (options.tell) sink?.(options.tell);
    return false;
  }
}

/** Records a caught error that the caller is about to swallow, naming where. */
export function logCaught(where: string, err: unknown) {
  logDebug(`${where}: ${err instanceof Error ? err.message : String(err)}`);
}
