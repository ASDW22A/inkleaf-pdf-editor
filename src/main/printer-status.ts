// SPDX-License-Identifier: GPL-3.0-or-later
// What Windows knows about a printer, asked once and turned into the flags the
// print window reads.
//
// Electron's own printer list carries a name, a display name, a description and
// a bag of platform options - no state and no default. The spooler has both:
// Win32_Printer reports PrinterStatus, WorkOffline, DetectedErrorState and
// Default for every printer on the machine. This asks it in one go and maps the
// answers onto the same winspool bit mask the window already understands
// (shared/printer-state.ts), so nothing in the window changes.
//
// The mapping is here, away from the process that runs it, so it can be tested
// against recorded spooler answers on a machine that has no Windows on it.

import { spawn } from 'node:child_process';

/** One printer as Win32_Printer reports it. */
export interface SpoolerPrinter {
  name: string;
  /** Win32_Printer.PrinterStatus: 1 other, 2 unknown, 3 idle, 4 printing, 5 warmup, 6 stopped, 7 offline. */
  printerStatus?: number;
  /** The printer is set to work offline in Windows. */
  workOffline?: boolean;
  /** Win32_Printer.DetectedErrorState: 2 is no error, 3 low paper ... 11 output bin full. */
  detectedErrorState?: number;
  /** The system's default printer. */
  isDefault?: boolean;
}

/** The winspool flags the window reads (see shared/printer-state.ts). */
const OFFLINE = 0x00000080;
const PAUSED = 0x00000001;
const ERROR = 0x00000002;
const PAPER_OUT = 0x00000010;
const JAM = 0x00000008;
const PAPER_PROBLEM = 0x00000040;
const DOOR_OPEN = 0x00400000;
const NO_TONER = 0x00040000;
const TONER_LOW = 0x00020000;
const TRAY_FULL = 0x00000800;
const NEEDS_SOMEONE = 0x00100000;

/** DetectedErrorState, as Win32_Printer numbers it. */
const ERRORS: Record<number, number> = {
  1: ERROR,              // other
  3: PAPER_PROBLEM,      // low paper
  4: PAPER_OUT,          // no paper
  5: TONER_LOW,          // low toner
  6: NO_TONER,           // no toner
  7: DOOR_OPEN,          // door open
  8: JAM,                // jammed
  9: OFFLINE,            // offline
  10: NEEDS_SOMEONE,     // service requested
  11: TRAY_FULL,         // output bin full
};

/**
 * The flags for one printer: its offline switch, what the spooler says it is
 * doing, and the last error it detected. A printer that is working comes back
 * as 0, which the window draws as nothing at all.
 */
export function statusFromSpooler(p: SpoolerPrinter): number {
  let flags = 0;
  if (p.workOffline === true) flags |= OFFLINE;
  // 7 is "offline" in PrinterStatus as well, and 6 is stopped printing: the
  // printer has been paused rather than being busy
  if (p.printerStatus === 7) flags |= OFFLINE;
  if (p.printerStatus === 6) flags |= PAUSED;
  const error = Number(p.detectedErrorState);
  if (Number.isFinite(error) && ERRORS[error]) flags |= ERRORS[error];
  return flags;
}

/** The spooler's answer as printers, whatever shape ConvertTo-Json gave it. */
export function parseSpoolerAnswer(json: string): SpoolerPrinter[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  const out: SpoolerPrinter[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const one = raw as Record<string, unknown>;
    const name = String(one.Name ?? one.name ?? '').trim();
    if (!name) continue;
    const num = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    out.push({
      name,
      printerStatus: num(one.PrinterStatus ?? one.printerStatus),
      workOffline: one.WorkOffline === true || one.workOffline === true,
      detectedErrorState: num(one.DetectedErrorState ?? one.detectedErrorState),
      isDefault: one.Default === true || one.default === true,
    });
  }
  return out;
}

/** The PowerShell that asks the spooler for every printer at once. */
export const SPOOLER_QUERY = 'Get-CimInstance Win32_Printer | Select-Object Name,PrinterStatus,WorkOffline,DetectedErrorState,Default | ConvertTo-Json -Compress';

/**
 * The printers the spooler knows, with their state. Empty on anything that is
 * not Windows, and empty when the question itself fails: the window then says
 * nothing about the state rather than something wrong about it.
 */
export function spoolerPrinters(timeoutMs = 4000): Promise<SpoolerPrinter[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const done = (answer: SpoolerPrinter[]) => {
      if (settled) return;
      settled = true;
      resolve(answer);
    };
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SPOOLER_QUERY], { windowsHide: true });
      const timer = setTimeout(() => {
        child.kill();
        done([]);
      }, timeoutMs);
      child.stdout?.on('data', (chunk) => { out += String(chunk); });
      child.on('error', () => { clearTimeout(timer); done([]); });
      child.on('close', () => { clearTimeout(timer); done(parseSpoolerAnswer(out)); });
    } catch {
      done([]);
    }
  });
}
