// SPDX-License-Identifier: GPL-3.0-or-later
// The two windows a printer driver has, and which switch opens which. Windows
// opens both through printui.dll, and the base parameter is the whole
// difference between them: /e is the printing preferences, where the paper
// size, both sides and the print quality live, and /p is the printer's own
// properties, where the port, sharing and the driver live.
//
// The print window's button used to ask for /p, so it opened the properties
// sheet - the one with General, Sharing, Ports, Advanced and Colour
// Management - when what a person printing a document wants is the paper and
// the quality. It asks for /e now, and the properties sheet has its own button.

export type PrinterSheet = 'preferences' | 'properties';

/** The arguments to `rundll32.exe` that open `sheet` for `printer`. */
export function printerSheetArgs(sheet: PrinterSheet, printer: string): string[] {
  return ['printui.dll,PrintUIEntry', sheet === 'preferences' ? '/e' : '/p', '/n', printer];
}
