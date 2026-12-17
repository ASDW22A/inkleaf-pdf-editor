// SPDX-License-Identifier: GPL-3.0-or-later
// Where the window's startup goes. Each phase records one timestamp, and the
// whole set is written to the debug log once the first page is on screen, so a
// slow start can be read rather than guessed at. Only the clock is touched
// until the log line is written, and the log itself is only there when it is
// asked for, so this costs nothing in the normal path.

import { logDebug } from './debug-log';

// how long the window had been loading before this module was evaluated:
// the HTML, the bundle's fetch and the modules it imports ahead of us
const sinceNavigation = Math.round(performance.now());
const started = performance.now();
const phases: string[] = [];
let written = false;

/** Records a phase, once, in the order it happened. */
export function bootPhase(name: string) {
  phases.push(`${name} ${Math.round(performance.now() - started)}`);
}

/** Writes the line for the debug log, the first time a page is drawn. */
export function bootDone() {
  if (written) return;
  written = true;
  logDebug(`startup: nav-before ${sinceNavigation} ${phases.join(' ')} first-page ${Math.round(performance.now() - started)} ms`);
}
