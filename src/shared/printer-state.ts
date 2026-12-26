// SPDX-License-Identifier: GPL-3.0-or-later
// What a printer says about itself. Windows reports a printer's state as a bit
// mask (winspool.h, the PRINTER_STATUS_* flags) and the system hands that
// number to the app untouched; until now the window threw it away, so a printer
// that was offline, out of paper or paused looked exactly like one that was
// ready, and a job sent to it disappeared into its queue in silence.
//
// The mask is read here, away from any window, and the order is the order a
// person cares about: the states that stop the job first, then the ones worth a
// word, and nothing at all for a printer that is merely working.

export type PrinterState =
  | 'offline' | 'unavailable' | 'paused' | 'paper-out' | 'jam' | 'paper-problem'
  | 'door-open' | 'no-toner' | 'out-of-memory' | 'tray-full' | 'needs-someone'
  | 'server-unknown' | 'error' | 'removing' | 'toner-low' | 'manual-feed';

/** The Windows flag each state comes from, in the order the window says them. */
const FLAGS: readonly (readonly [number, PrinterState])[] = [
  [0x00000080, 'offline'],          // PRINTER_STATUS_OFFLINE
  [0x00001000, 'unavailable'],      // PRINTER_STATUS_NOT_AVAILABLE
  [0x00000001, 'paused'],           // PRINTER_STATUS_PAUSED
  [0x00000010, 'paper-out'],        // PRINTER_STATUS_PAPER_OUT
  [0x00000008, 'jam'],              // PRINTER_STATUS_PAPER_JAM
  [0x00000040, 'paper-problem'],    // PRINTER_STATUS_PAPER_PROBLEM
  [0x00400000, 'door-open'],        // PRINTER_STATUS_DOOR_OPEN
  [0x00040000, 'no-toner'],         // PRINTER_STATUS_NO_TONER
  [0x00200000, 'out-of-memory'],    // PRINTER_STATUS_OUT_OF_MEMORY
  [0x00000800, 'tray-full'],        // PRINTER_STATUS_OUTPUT_BIN_FULL
  [0x00100000, 'needs-someone'],    // PRINTER_STATUS_USER_INTERVENTION
  [0x00800000, 'server-unknown'],   // PRINTER_STATUS_SERVER_UNKNOWN
  [0x00000002, 'error'],            // PRINTER_STATUS_ERROR
  [0x00000004, 'removing'],         // PRINTER_STATUS_PENDING_DELETION
  [0x00020000, 'toner-low'],        // PRINTER_STATUS_TONER_LOW
  [0x00000020, 'manual-feed'],      // PRINTER_STATUS_MANUAL_FEED
];

/**
 * The states `status` says the printer is in, in the order to say them. A
 * printer that is working - idle, printing, warming up, saving power - says
 * nothing: 0, and no words on screen.
 */
export function printerStates(status: number): PrinterState[] {
  if (!Number.isFinite(status) || status <= 0) return [];
  const bits = Math.floor(status);
  return FLAGS.filter(([flag]) => (bits & flag) !== 0).map(([, state]) => state);
}
