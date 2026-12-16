// SPDX-License-Identifier: GPL-3.0-or-later
// Remembering a switch (the input log, a rail width, a layout) in a profile
// that may refuse storage. Kept out of the callers so the refusal can be
// tested: it is the one path where the person asked for something and the app
// quietly did not do it.

export type SwitchStore = {
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/**
 * Stores or clears a switch. Returns false when the profile would not keep it,
 * and hands the reason to `report` so it can be written down.
 */
export function rememberSwitch(store: SwitchStore, key: string, on: boolean, report: (line: string) => void): boolean {
  try {
    if (on) store.setItem(key, '1');
    else store.removeItem(key);
    return true;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    report(`could not remember ${key}: ${why}`);
    return false;
  }
}
