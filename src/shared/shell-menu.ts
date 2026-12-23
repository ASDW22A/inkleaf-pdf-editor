// SPDX-License-Identifier: GPL-3.0-or-later
// File Explorer's right-click menu: the Inkleaf section that is put on files,
// what each item runs, and how the arguments Explorer hands back are read.
//
// Nothing here touches Electron or the filesystem, so the registry text, the
// reading of the command line and the gathering of a selection can all be
// tested without a window (tests/shell-menu.mjs). desktop.ts writes what this
// describes; main.ts does the work it asks for.

import { CONVERTIBLE } from './api';

export type ShellVerb = 'convert' | 'combine';

/** Pictures: the extensions Windows treats as the "image" perceived type. */
export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];
const IMAGE = new Set(IMAGE_EXTENSIONS);

/** The last part of a path, whichever separator the system uses. */
export function baseOf(file: string): string {
  const trimmed = file.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return cut >= 0 ? trimmed.slice(cut + 1) : trimmed;
}

/** The extension without its dot, in lower case; '' when there is none. */
export function extOf(file: string): string {
  const base = baseOf(file);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** A name without its extension. */
export function stemOf(file: string): string {
  const base = baseOf(file);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export const isPdf = (file: string) => extOf(file) === 'pdf';
export const isImage = (file: string) => IMAGE.has(extOf(file));

/** Whether the app has any way to open this file: as a PDF, or by turning it into one. */
export const isOpenable = (file: string) => isPdf(file) || CONVERTIBLE.includes(extOf(file));

/** In name order, with numbers counted properly (page 2 before page 10). */
export const byName = (files: string[]) =>
  [...files].sort((a, b) => baseOf(a).localeCompare(baseOf(b), undefined, { numeric: true, sensitivity: 'base' }));

/**
 * The name the Save dialog starts with.
 *
 * Convert is one file, so it keeps its own name with .pdf on the end. A
 * combination is named after the first file in the order it will be in, and
 * says how many others are in it: "scan+4.pdf" is a scan and four more. That
 * way two different combinations in the same folder never want the same name.
 */
export function suggestedName(verb: ShellVerb, files: string[]): string {
  const ordered = byName(files);
  if (!ordered.length) return 'Inkleaf.pdf';
  if (verb === 'convert') return `${stemOf(ordered[0])}.pdf`;
  const others = ordered.length - 1;
  return others > 0 ? `${stemOf(ordered[0])}+${others}.pdf` : `${stemOf(ordered[0])}.pdf`;
}

// --- what Inkleaf was started with ---------------------------------------------------------------

export type LaunchIntent = 'open' | ShellVerb | 'merge' | 'print' | 'compress';

export interface ShellLaunch {
  /** Started at sign-in: no window, just the tray icon. */
  hidden: boolean;
  newWindow: boolean;
  openDialog: boolean;
  intent: LaunchIntent;
  /** Every argument that is a file on disk, whatever its kind, as it was given. */
  files: string[];
}

const INTENTS: Record<string, LaunchIntent> = {
  // --merge is what the first version of the menu used: an older install can
  // still have that key until the app rewrites the menu, and it keeps the
  // behaviour it had (one combined document, opened, not saved)
  '--merge': 'merge',
  '--combine': 'combine',
  '--convert': 'convert',
  '--print': 'print',
  '--compress': 'compress',
};

/**
 * Reads Inkleaf's own switches and the files to work on; Chromium's switches
 * are ignored.
 *
 * Every argument that is a file is kept, not only the kinds the app can open:
 * a selection that contains a .zip is a selection that needs to be told which
 * file was left out, and dropping it here is what would make it silent.
 */
export function parseShellLaunch(argv: string[], skip: number, isFile: (file: string) => boolean): ShellLaunch {
  const launch: ShellLaunch = { hidden: false, newWindow: false, openDialog: false, intent: 'open', files: [] };
  for (const arg of argv.slice(skip)) {
    if (arg === '--hidden') launch.hidden = true;
    else if (arg === '--new-window') launch.newWindow = true;
    else if (arg === '--open') launch.openDialog = true;
    else if (INTENTS[arg]) launch.intent = INTENTS[arg];
    // a folder is not a file to work on: in a development run the app's own
    // directory sits in argv, and taking it for an input made "Convert to PDF"
    // count two files and ask which one was meant
    else if (!arg.startsWith('-') && isFile(arg) && !launch.files.includes(arg)) launch.files.push(arg);
  }
  return launch;
}

/**
 * File Explorer starts Inkleaf once for each file picked (for "Combine" with
 * five PDFs, five times in a row), so files that arrive close together are
 * gathered up and handled as one batch.
 *
 * The window waits for `quiet` ms without a new file, but never longer than
 * `maxWait` in all: a hundred files take a while to start, and a fixed window
 * would cut a big selection in two and make two PDFs out of it.
 */
export class Batcher {
  private files: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = 0;
  constructor(
    private readonly quiet: number,
    private readonly done: (files: string[]) => void,
    private readonly maxWait = Math.max(quiet * 5, 2000),
  ) {}

  add(files: string[]) {
    for (const f of files) if (!this.files.includes(f)) this.files.push(f);
    const now = Date.now();
    if (!this.started) this.started = now;
    if (this.timer) clearTimeout(this.timer);
    // whatever is left of the longest wait, but never more than a quiet gap
    const left = Math.max(0, this.maxWait - (now - this.started));
    this.timer = setTimeout(() => this.flush(), Math.min(this.quiet, left));
  }

  private flush() {
    this.timer = null;
    this.started = 0;
    const batch = this.files.splice(0);
    if (batch.length) this.done(batch);
  }
}

// --- the registry ---------------------------------------------------------------------------------
//
// The section is one cascade key per group of file kinds, defined once and
// pointed at from every kind that gets it (ExtendedSubCommandsKey). That is
// the documented way to do a cascading menu per user: it lives under
// HKCU\Software\Classes, so no administrator is needed and nothing is written
// for other people on the machine.
//
// A cascade's items are listed in the order of their key names, which is why
// they are numbered: "1Convert" above "2Combine", whatever they are called in
// any language.

const CLASSES = 'HKEY_CURRENT_USER\\Software\\Classes';
const ASSOC = `${CLASSES}\\SystemFileAssociations`;
const MENUS = `${CLASSES}\\Inkleaf\\ContextMenus`;

export interface ShellMenuLabels {
  /** The name of the section itself. */
  section: string;
  convert: string;
  combine: string;
}

/** Which kinds of file the section appears on, and which items each kind gets. */
export function shellTypes(): { type: string; menu: 'Pdf' | 'Documents' }[] {
  const documents = CONVERTIBLE.filter((e) => !IMAGE.has(e)).map((e) => `.${e}`);
  return [
    // a PDF has nothing to convert into
    { type: '.pdf', menu: 'Pdf' },
    { type: 'image', menu: 'Documents' },
    ...documents.map((type) => ({ type, menu: 'Documents' as const })),
  ];
}

const regString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * The .reg file that adds the section, or removes it.
 *
 * Everything this has ever written is removed first, so switching it off, or
 * upgrading from the version that put Combine, Print, Compress and Make a PDF
 * at the top level, leaves nothing behind: those four are gone from the menu
 * altogether, not moved into the section.
 */
export function shellMenuReg(options: { program: string; on: boolean; labels: ShellMenuLabels }): string {
  const { program, on, labels } = options;
  const types = shellTypes();
  const remove = [
    ...['Combine', 'Print', 'Compress'].map((v) => `[-${ASSOC}\\.pdf\\shell\\Inkleaf.${v}]`),
    ...types.map((t) => `[-${ASSOC}\\${t.type}\\shell\\Inkleaf.MakePdf]`),
    ...types.map((t) => `[-${ASSOC}\\${t.type}\\shell\\Inkleaf]`),
    `[-${MENUS}]`,
    '',
  ];
  if (!on) return regText(remove);

  const icon = regString(`"${program}",0`);
  const item = (key: string, label: string, model: 'Single' | 'Player', flag: string) => [
    `[${key}]`,
    `"MUIVerb"=${regString(label)}`,
    `"Icon"=${icon}`,
    `"MultiSelectModel"="${model}"`,
    '',
    `[${key}\\command]`,
    `@=${regString(`"${program}" ${flag} "%1"`)}`,
    '',
  ];

  // Convert handles one file, so Explorer hides it when several are picked;
  // Combine takes the whole selection, one start per file, gathered in the app
  const definitions = (menu: 'Pdf' | 'Documents') => {
    const base = `${MENUS}\\${menu}\\shell`;
    const items = menu === 'Pdf'
      ? item(`${base}\\1Combine`, labels.combine, 'Player', '--combine')
      : [
        ...item(`${base}\\1Convert`, labels.convert, 'Single', '--convert'),
        ...item(`${base}\\2Combine`, labels.combine, 'Player', '--combine'),
      ];
    return [`[${MENUS}\\${menu}]`, '', ...items];
  };

  const anchors = types.flatMap(({ type, menu }) => [
    `[${ASSOC}\\${type}\\shell\\Inkleaf]`,
    `"MUIVerb"=${regString(labels.section)}`,
    `"Icon"=${icon}`,
    '"MultiSelectModel"="Player"',
    `"ExtendedSubCommandsKey"=${regString(`Inkleaf\\ContextMenus\\${menu}`)}`,
    '',
  ]);

  return regText([
    ...remove,
    ...definitions('Pdf'),
    ...definitions('Documents'),
    ...anchors,
  ]);
}

/** The file's body: `reg import` wants the header, and desktop.ts adds the byte-order mark. */
function regText(lines: string[]): string {
  return `Windows Registry Editor Version 5.00\r\n\r\n${lines.join('\r\n')}\r\n`;
}
