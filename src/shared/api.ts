// SPDX-License-Identifier: GPL-3.0-or-later
// The bridge between the sandboxed renderer and the main process.
// preload.ts implements it; the renderer sees it as `window.inkleaf`.

import type { AiProviderId } from './ai-providers';
import type { LinkEvent, LinkStatus } from './link-protocol';
import type { LocalAiEvent, LocalAiStatus } from './local-models';

export interface PrinterInfo {
  name: string;
  displayName: string;
  description: string;
  status: number;
  isDefault: boolean;
}

/** The printers the system lists, or the reason it could not be asked. */
export interface PrinterList {
  printers: PrinterInfo[];
  error?: string;
}

export interface AiStatus {
  ready: boolean;
  provider: AiProviderId;
  model: string;
  url: string;
  hasKey: Partial<Record<AiProviderId, boolean>>;
  models: Partial<Record<AiProviderId, string>>;
  urls: Partial<Record<AiProviderId, string>>;
  canEncrypt: boolean;
  /** About how many characters of a document fit in one request to the chosen AI. */
  budget: number;
  /** The built-in AI on this computer; absent on phones. */
  local?: LocalAiStatus;
}

export interface AiConfig {
  provider: AiProviderId;
  /** leave empty to keep the key already saved */
  key?: string;
  model: string;
  url?: string;
}

export interface OpenedFile {
  path: string | null;
  name: string;
  /**
   * The file's bytes. Left out when `stream` is set: a big PDF is read by the
   * page itself (app://inkleaf/@open), so the file never sits in the main
   * process's heap on its way here.
   */
  data?: Uint8Array;
  /** Read the bytes from app://inkleaf/@open?path=… instead of carrying them. */
  stream?: boolean;
  /** Go here once it's open (page from 0, plus how far down it): reopening last session's files. */
  page?: number;
  /** Then run this: "Print with Inkleaf" or "Compress with Inkleaf" in File Explorer. */
  then?: 'print' | 'compress';
}

/** Several files to make into one new PDF (the app's own "Combine files into one PDF"). */
export interface CombineRequest {
  name: string;
  files: OpenedFile[];
}

/**
 * One action from File Explorer's right-click menu: make a single PDF out of
 * these files, then ask where to put it. The files arrive by path, because the
 * page reads each one itself.
 */
export interface ShellJobRequest {
  verb: 'convert' | 'combine';
  files: { path: string; name: string }[];
  /** Names of the files in the selection that cannot be turned into a PDF. */
  skipped: string[];
  /** What the Save dialog starts with. */
  name: string;
}

/** One window's open files, so they can come back next time. */
export interface SessionState {
  /** `page` is the page from 0 plus how far down it, so 2.4 is 40% down the third page. */
  tabs: { path: string; page: number }[];
  active: string | null;
}

/** How Inkleaf fits in with the computer (desktop.ts). */
export interface DesktopSettings {
  /** Start, hidden in the tray, when signing in. */
  startAtLogin: boolean;
  /** Stay in the tray when the last window closes. */
  keepInTray: boolean;
  /** Open PDFs as soon as a browser finishes downloading them. */
  openDownloads: boolean;
  /** Start with the files that were open last time. */
  reopenSession: boolean;
  /** Combine, Print, Compress and Make a PDF in File Explorer's right-click menu. */
  explorerMenu: boolean;
}

export interface DesktopSettingsState extends DesktopSettings {
  /** Starting at sign-in was switched off in the system's own settings. */
  startupBlocked: boolean;
  /**
   * Whether the right-click menu is really in the registry right now, not just
   * switched on: a refused write leaves the switch on and the menu missing.
   */
  explorerMenuWritten: boolean;
  supports: { startAtLogin: boolean; tray: boolean; explorerMenu: boolean };
  platform: string;
  downloads: string;
}

/** One PDF found in a folder the person pointed at. */
export interface FolderFile {
  path: string;
  name: string;
  size: number;
  mtime: number;
}

export interface FolderPick {
  folder: string;
  files: FolderFile[];
  /** False when the folder itself is not there any more. */
  exists?: boolean;
}

export interface PickedFile {
  name: string;
  data: Uint8Array;
}

export type MenuCommand =
  | 'new' | 'open' | 'save' | 'save-as' | 'save-regular' | 'document-properties' | 'close' | 'repeated-parts' | 'form-data-import' | 'form-data-export'
  | 'undo' | 'redo' | 'copy' | 'cut' | 'paste' | 'delete' | 'duplicate' | 'select-all' | 'select-all-pages'
  | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'zoom-fit-width' | 'zoom-fit-page' | 'toggle-sidebar'
  | 'insert-pdf' | 'insert-blank' | 'insert-scan' | 'extract' | 'split' | 'rotate-left' | 'rotate-right' | 'rotate-pages' | 'delete-pages' | 'copy-pages' | 'paste-pages' | 'underline-text' | 'strike-text' | 'squiggly-text'
  | 'reverse-pages' | 'move-pages' | 'swap-pages' | 'resize-pages'
  | 'rearrange-pages' | 'replace-page' | 'interleave' | 'attachments'
  | 'shortcuts' | 'about' | 'next-tab' | 'prev-tab' | 'close-tab'
  | 'theme-system' | 'theme-light' | 'theme-dark' | 'toggle-inspector'
  | 'find' | 'search-folder' | 'print' | 'enhance' | 'compress' | 'prepare-to-send' | 'flatten' | 'macros' | 'protect' | 'ocr' | 'compare' | 'decor' | 'header-footer' | 'remove-decor'
  | 'watermark' | 'background' | 'remove-watermark' | 'remove-background'
  | 'images-to-pdf' | 'pdf-to-images' | 'pdf-to-word' | 'crop' | 'crop-drag' | 'uncrop-page' | 'uncrop-all' | 'form-builder' | 'link'
  | 'combine-files' | 'object-filter-all' | 'object-filter-text' | 'object-filter-image' | 'object-filter-shape' | 'object-filter-shading'
  | 'toggle-ribbon' | 'mode-continuous' | 'mode-spread' | 'mode-single' | 'reading-rtl' | 'read-mode' | 'text-viewer' | 'ruler' | 'snapshot' | 'add-bookmark' | 'check-updates' | 'default-app' | 'secure-share' | 'receive-code' | 'receive-file' | 'show-comments' | 'show-bookmarks' | 'show-fields' | 'show-a11y'
  | 'toggle-autosave' | 'open-backups' | 'open-github' | 'open-discord' | 'open-reddit' | 'report-problem' | 'donate' | 'get-started'
  | 'convert-to-pdf' | 'convert-from-pdf' | 'web-to-pdf' | 'scan-to-pdf' | 'repair' | 'pdf-to-pdfa'
  | 'ai-summarize' | 'ai-translate' | 'ai-ask' | 'ai-settings' | 'all-tools' | 'unlock' | 'language' | 'terms' | 'privacy'
  | 'link-pair' | 'link-send' | 'share' | 'app-settings' | 'sign-certificate' | 'signatures'
  | 'gesture-log';

export type ThemeSetting = 'system' | 'light' | 'dark';

export interface RecentFile {
  path: string;
  name: string;
  openedAt: number;
  /** Small PNG of the first page, as a data URL. */
  thumb: string | null;
}

export interface AppInfo {
  version: string;
  platform: NodeJS.Platform;
  electron: string;
  /** False when running from source. */
  packaged: boolean;
  /** The computer's account name, the default author for comments. */
  userName: string;
  /** True when the person hasn't agreed to the current terms yet (builds with no installer page). */
  needsAgreement: boolean;
  /** Installed from the Microsoft Store. */
  store?: boolean;
  /**
   * A document was handed to this window at launch (a double-click, a path on
   * the command line, the OS handoff), so the home screen is not what the
   * person asked for and must not be painted in front of it.
   */
  pendingFiles?: boolean;
}

export type UpdateState =
  | { state: 'checking' }
  | { state: 'none' }
  /** A version is out. Nothing has been downloaded: that takes a click. */
  | {
      state: 'offered';
      version: string;
      size?: number;
      /** Whether `size` is the whole installer or only the blocks a patch fetches. */
      sizeKind?: 'full' | 'differential';
      /** The whole installer's size, when `size` is the smaller patched number. */
      fullSize?: number;
    }
  | { state: 'downloading'; version: string; percent: number; total?: number; full?: boolean }
  /** Put off for now: the chip goes quiet until the next check. */
  | { state: 'idle' }
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string }
  /** A check that failed with nothing on offer: one quiet line, cleared by the next good check. */
  | { state: 'check-failed'; message: string }
  | { state: 'unavailable'; reason: string }
  /** Phones: a newer version is out; `url` downloads the APK, `page` shows the release. */
  | { state: 'available'; version: string; url: string; page: string };

export type PickupEvent =
  | { id: string; state: 'uploading'; percent: number }
  | { id: string; state: 'uploaded' }
  | { id: string; state: 'upload-failed'; message: string }
  | { id: string; state: 'taken' };

export type CopyKind = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'txt' | 'md' | 'html' | 'png' | 'xml';

/** Files Inkleaf can turn into a PDF (besides PDFs themselves). */
export const CONVERTIBLE = ['docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods', 'csv', 'pptx', 'ppt', 'odp', 'txt', 'md', 'markdown', 'html', 'htm', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];

export interface HtmlPage {
  width?: number;
  height?: number;
  landscape?: boolean;
  margin?: number;
}

/** Unsaved work kept safe in case the app closes unexpectedly. */
export interface RecoveredFile {
  id: string;
  name: string;
  /** Where the document lives on disk, if it had been saved before. */
  path: string | null;
  savedAt: number;
}

export interface InkleafApi {
  /** Set by the phone apps' bridge; the desktop app leaves these out. */
  mobile?: boolean;
  /** Android: native screens drive the editor, which only shows the page (src/renderer/engine.ts). */
  engine?: boolean;
  /** Commands this device can't do, hidden from menus and tool lists. */
  unsupported?: string[];
  /** Where downloaded language packs are served from, when not ./packs/. */
  packBase?: string;

  info(): Promise<AppInfo>;
  /**
   * Asks the desktop to show a notification. Present on the desktop apps only:
   * a phone has its own way of saying a background save failed.
   */
  notify?(title: string, body: string): Promise<boolean>;
  /** Records that the person agreed to the terms and privacy policy. */
  agreeToTerms(): Promise<void>;

  /** Which language pack files exist, and whether each is downloaded. */
  packStatus(): Promise<Record<string, { size: number; installed: boolean }>>;
  /** Downloads any of these pack files that aren't on disk yet. */
  ensurePacks(names: string[]): Promise<void>;
  /** Deletes downloaded packs whose names start with the prefix ('' for all). */
  removePacks(prefix: string): Promise<void>;
  onPackProgress(fn: (progress: { received: number; total: number }) => void): void;

  /**
   * Shows the system Open dialog, where several files can be picked at once.
   * It starts in the folder the last file was opened from. Resolves to the
   * files read (none if the user cancels) and the ones that couldn't be.
   */
  openDialog(): Promise<{ files: OpenedFile[]; failed: { name: string; message: string }[] }>;
  /** Opens a file the user dropped onto the window. */
  openPath(path: string): Promise<OpenedFile>;
  /** Absolute path of a dropped File, or '' when it has none. */
  pathForFile(file: File): string;

  /** Picks PDFs to merge in. Their paths stay private to the main process. */
  pickPdfs(title?: string): Promise<PickedFile[]>;
  /** Picks any files to attach to the PDF; a PDF can carry a file of any kind. */
  pickFiles(title?: string): Promise<PickedFile[]>;
  /** Asks for a folder and lists the PDFs in it, subfolders included. */
  pickFolder(): Promise<FolderPick | null>;
  /** A hold between a save's snapshot and its write. Present only in an unpackaged build. */
  devSaveHoldArm?(): Promise<boolean>;
  devSaveHold?(): Promise<boolean>;
  devSaveRelease?(): Promise<boolean>;
  /** The macros kept in the app's data folder, by file and by name. */
  listMacros(): Promise<{ file: string; name: string }[]>;
  readMacro(file: string): Promise<string | null>;
  writeMacro(file: string, json: string): Promise<string>;
  deleteMacro(file: string): Promise<void>;
  pickMacroFolder(): Promise<FolderPick | null>;
  /** One output of a run; refuses a target that is one of the inputs. */
  writeMacroOutput(dir: string, name: string, data: Uint8Array, inputs: string[]): Promise<string>;
  /** Lists the PDFs in a folder by path, with no dialog. */
  scanFolder(folder: string): Promise<FolderPick>;
  /** The stored text of a folder's pages, or null when there is none yet. */
  readSearchIndex(folder: string): Promise<string | null>;
  writeSearchIndex(folder: string, json: string): Promise<void>;

  /**
   * Overwrites a file this window opened or saved earlier. Refuses, and says
   * so, when another program has changed the file since this app last read or
   * wrote it, unless `overwrite` says the person chose to replace it.
   */
  save(path: string, data: Uint8Array, overwrite?: boolean): Promise<void>;
  /** Shows Save As; resolves to the chosen path, or null if cancelled. */
  saveAs(data: Uint8Array, suggestedName: string): Promise<string | null>;
  /** Asks for a folder and writes several files into it. Resolves to the folder or null. */
  saveMany(files: { name: string; data: Uint8Array }[]): Promise<string | null>;
  /**
   * Save As for a derived file (compressed, protected, Word) that isn't the
   * open document. `beside` is a file to start the dialog next to, for a copy
   * that belongs where the original is. `guard` names files the copy must not
   * replace: the ones a right-click job was made from.
   */
  saveCopy(data: Uint8Array, suggestedName: string, kind: CopyKind, beside?: string, guard?: string[]): Promise<string | null>;
  /** Picks pictures to turn into a PDF. */
  pickImages(): Promise<PickedFile[]>;
  /** Picks PDFs, pictures and documents for a combine, all at once. */
  pickCombine?(): Promise<PickedFile[]>;
  /** Picks documents, spreadsheets, slides, text or pictures to turn into PDFs. */
  pickConvertible(): Promise<PickedFile[]>;
  /** Picks an XML or XDP file with a form's data (XFA forms). */
  pickFormData(): Promise<PickedFile[]>;
  /** Picks a certificate file (.pfx / .p12) to sign with. */
  pickCertificate(): Promise<PickedFile[]>;
  /** The trusted root certificates (PEM) of the system, for checking who signed a PDF. */
  trustedRoots(): Promise<string[]>;
  /** Whether LibreOffice is installed (for exact Word, Excel and PowerPoint conversion). */
  officeAvailable(): Promise<boolean>;
  /** Converts an office file to PDF with LibreOffice. */
  officeToPdf(name: string, data: Uint8Array): Promise<Uint8Array>;
  /** Prints self-contained HTML to a PDF. */
  htmlToPdf(html: string, page?: HtmlPage): Promise<Uint8Array>;
  /** Prints a web page (by address) to a PDF. */
  urlToPdf(address: string): Promise<{ pdf: Uint8Array; title: string }>;
  /** Optional AI tools, with the provider and key the person chose. */
  aiStatus(): Promise<AiStatus>;
  aiSave(config: AiConfig): Promise<void>;
  /** The models a provider offers right now. */
  aiModels(config: Partial<AiConfig>): Promise<string[]>;
  aiRemoveKey(provider: AiProviderId): Promise<void>;
  /** Asks the chosen AI. With onChunk, the answer also arrives in pieces as it's written (built-in AI). */
  aiAsk(request: { system: string; prompt: string; maxTokens: number }, onChunk?: (text: string) => void): Promise<string>;
  /** Stops the answer being written for this window, if there is one. */
  aiStop?(): Promise<void>;
  /** The built-in AI's model files (computer app only). */
  localAiDownload?(id: string): Promise<void>;
  localAiCancelDownload?(): Promise<void>;
  localAiRemove?(id: string): Promise<void>;
  /** Scanners connected to this computer (Windows and Linux). */
  listScanners?(): Promise<{ ok: true; scanners: { id: string; name: string }[] } | { ok: false; unsupported?: boolean; message?: string }>;
  /**
   * Scans from a scanner: one page from the glass, or every page in the
   * document feeder. The pages as image files, and the resolution they came at.
   */
  scanPages?(id: string, options: { dpi: number; color: 'color' | 'gray' | 'bw'; source: 'glass' | 'feeder' | 'duplex' }): Promise<{ ok: true; pages: Uint8Array[]; dpi: number } | { ok: false; message: string }>;
  onLocalAiEvent?(listener: (event: LocalAiEvent) => void): () => void;
  /**
   * Shows the system print dialog for the current page contents. `paper` is
   * the sheet size the pages were laid out on, when not each page on its own.
   */
  print(job?: { widthMm?: number; heightMm?: number; deviceName?: string; copies?: number; collate?: boolean; marginType?: 'default' | 'fit' | 'none'; duplexMode?: 'simplex' | 'long' | 'short' }): Promise<{ ok: boolean; reason?: string }>;
  /**
   * The same job written to a PDF file instead of sent to a printer: the window
   * asks where to save it, and the pages come back as the file's pages.
   */
  printToFile?(job?: { widthMm?: number; heightMm?: number; copies?: number; name?: string; marginType?: 'default' | 'fit' | 'none'; duplexMode?: 'simplex' | 'long' | 'short' }): Promise<{ ok: boolean; reason?: string; path?: string }>;
  /**
   * The printers this machine has, as the system reports them, and why the list
   * is empty when the question itself failed: a machine with no printer and a
   * printer list that could not be read are not the same thing, and the window
   * says which one it is looking at.
   */
  printers?(): Promise<PrinterList>;
  /** The settings last used with this printer, so the window opens on them. */
  printerSettings?(name: string): Promise<Record<string, unknown> | null>;
  /** Writes this printer's settings back, so they are there next time. */
  savePrinterSettings?(name: string, settings: Record<string, unknown>): Promise<{ ok: boolean }>;
  /** Opens the printer driver's printing preferences: paper, both sides, quality. */
  printerPreferences?(name: string): Promise<{ ok: boolean; reason?: string }>;
  /** Opens the printer's own properties window: ports, sharing, the driver. */
  printerProperties?(name: string): Promise<{ ok: boolean; reason?: string }>;
  /** Puts a picture, as PNG bytes, on the system clipboard (Snapshot): the size it took, or null. */
  copyImage?(data: Uint8Array): Promise<{ width: number; height: number } | null>;
  /**
   * Puts pages, as a PDF, on the app's own page clipboard. `after` is the page
   * index just past the last page copied: where a paste puts them back.
   */
  copyPages?(data: Uint8Array, count: number, after: number): Promise<{ ok: boolean }>;
  /** What the page clipboard holds, or null when it is empty. */
  pageClipboard?(): Promise<{ count: number; after: number } | null>;
  /** The pages on the page clipboard, ready to be inserted at `after`. */
  pastePages?(): Promise<{ data: Uint8Array; name: string; count: number; after: number } | null>;
  /** One printer as the system lists it. */
  /** Phones: hands the finished PDF straight to the system's print service. */
  printPdf?(name: string, data: Uint8Array): Promise<void>;
  /** Copies a file into the backups folder before it's first auto-saved over. */
  backupOriginal(path: string): Promise<void>;
  openBackups(): void;
  /** Phones keep backups inside the app, so they're listed and opened from there. */
  listBackups?(): Promise<{ id: string; name: string; savedAt: number; size: number }[]>;
  openBackup?(id: string): Promise<OpenedFile>;
  /** Keeps a copy of unsaved work; cleared once it's saved or closed. */
  writeRecovery(id: string, name: string, path: string | null, data: Uint8Array): Promise<void>;
  /** Diagnostic: appends input-event lines to gesture.log in the user data folder. */
  gestureLog?(lines: string): void;
  /**
   * Diagnostic: the path of gesture.log, created if it isn't there yet, and
   * shown in the file manager. Called when someone asks for the log from the
   * Help menu, so they are told where to find it.
   */
  gestureLogFile?(): Promise<string>;
  clearRecovery(id: string): void;
  /** Work left behind by a session that didn't close normally. */
  recoveries(): Promise<RecoveredFile[]>;
  readRecovery(id: string): Promise<Uint8Array>;
  /** Looks for a newer version now (also happens on its own at start-up). */
  checkForUpdates(): void;
  /**
   * What the updater is doing right now, for a window that has just opened:
   * null until it has something to say. Without it a window that opens after
   * the download finished shows nothing, which is how a ready update went
   * unnoticed.
   */
  updateState(): Promise<UpdateState | null>;
  /** Start the download he just agreed to. */
  downloadUpdate(): void;
  /** Not now: quiet until the next launch or the next scheduled check. */
  dismissUpdate(): void;
  /**
   * Whether Inkleaf opens PDFs on this computer, and whether the start screen
   * should still offer to make it ("unsupported" for the portable version,
   * the AppImage, phones and runs from source).
   */
  defaultAppState(): Promise<{ state: 'default' | 'not-default' | 'unsupported'; dismissed: boolean }>;
  /** On Windows this opens Settings ('settings'); on Linux it's set straight away ('done'). */
  makeDefaultApp(): Promise<'done' | 'settings' | 'unsupported' | 'failed'>;
  dismissDefaultApp(): void;
  /** This computer's receive code, for PDFs locked to one device (shared/lock.ts). */
  receiveCode(): Promise<string>;
  /** Opens a PDF locked to a device; it only works on the device it was locked for. */
  openLocked(data: Uint8Array): Promise<{ ok: true; name: string; pdf: Uint8Array } | { ok: false; reason: 'other-device' | 'damaged' }>;
  /**
   * Pickup codes (shared/pickup.ts): offers an already-encrypted file on this
   * network and uploads it to the relay; resolves to this computer's Wi-Fi addresses.
   */
  sendPickup(id: string, check: string, data: Uint8Array): Promise<string[]>;
  stopPickup(id: string): void;
  /** Upload progress, and when someone on the same Wi-Fi has taken it. Returns a way to stop listening. */
  onPickupEvent(handler: (event: PickupEvent) => void): () => void;
  fetchPickup(id: string, check: string, nearby: string[]): Promise<{ ok: true; data: Uint8Array; via: 'wifi' | 'internet' } | { ok: false; reason: 'gone' | 'offline' }>;
  forgetPickup(id: string, token: string): Promise<void>;
  /** Restarts into a downloaded update. */
  installUpdate(): void;
  onUpdate(handler: (state: UpdateState) => void): void;
  showInFolder(path: string): void;

  /** Opens a web page in the user's browser. */
  openExternal(url: string): void;

  /** Runs a native edit command in the focused text field. */
  nativeEdit(command: 'undo' | 'redo' | 'copy' | 'cut' | 'paste' | 'selectAll'): void;
  /** The Mac's menu bar: the menu commands whose keys you've changed (null for none). */
  setMenuShortcuts?(keys: Record<string, string | null>): void;
  /** A picture on the system clipboard (or a copied picture file), for pasting onto a page. */
  clipboardPicture?(): Promise<{ name: string; type: string; data: Uint8Array } | null>;
  /** Copying a mark in InkLeaf: drops an older picture from the clipboard, so Ctrl+V pastes the mark. */
  forgetClipboardPicture?(): void;

  /** Title and unsaved state for the window; dirtyCount covers every tab. */
  setDocumentState(state: { title: string; dirty: boolean; path: string | null; dirtyCount: number; dirtyName: string }): void;

  recentFiles(): Promise<RecentFile[]>;
  openRecent(path: string): Promise<OpenedFile>;
  setRecentThumb(path: string, thumb: string): void;
  forgetRecent(path: string): Promise<void>;

  /** The interface language and its translations, loaded before the page runs. */
  i18n: { locale: string; strings: Record<string, string> };
  /** "system" or a language code. */
  languageChoice(): Promise<string>;
  /** Saves the choice and restarts Inkleaf in that language. */
  setLanguage(choice: string): Promise<boolean>;
  theme(): Promise<ThemeSetting>;
  setTheme(theme: ThemeSetting): void;
  /** Window-level actions for the in-app menu on Windows and Linux. */
  windowCommand(command: 'new-window' | 'devtools' | 'fullscreen' | 'quit'): void;

  /**
   * Phone ↔ computer link. On a computer, linkPair shows a QR code for a
   * phone to scan; on a phone, linkJoin takes what was scanned.
   */
  linkStatus(): Promise<LinkStatus>;
  linkPair(): Promise<{ code: string; addresses: string[]; port: number }>;
  linkJoin(code: string): Promise<{ name: string }>;
  linkSend(deviceId: string, name: string, data: Uint8Array): Promise<void>;
  linkForget(deviceId: string): Promise<void>;
  onLinkEvent(handler: (event: LinkEvent) => void): void;
  /** Phones only: hands a file to other apps through the system share sheet. */
  shareFile?(data: Uint8Array, name: string): Promise<void>;

  /**
   * Main has something the person needs to see: a setting that could not be
   * saved, a session that did not come back. `kind` is how loud it is: a
   * failure ('error', the default) or a quiet line about something already
   * dealt with ('info').
   */
  onNotice?(handler: (notice: { message: string; kind?: 'info' | 'error' }) => void): void;

  onMenu(handler: (command: MenuCommand) => void): void;
  onOpenFile(handler: (file: OpenedFile) => void): void;
  /** Files to combine into one new PDF. */
  onCombine?(handler: (request: CombineRequest) => void): void;
  /** A job from File Explorer's right-click menu: make one PDF, then save it. */
  onShellJob?(handler: (request: ShellJobRequest) => void): void;
  /** Tells the app which files this window has open, for next time. */
  reportSession?(state: SessionState): void;
  getDesktopSettings?(): Promise<DesktopSettingsState>;
  setDesktopSettings?(change: Partial<DesktopSettings>): Promise<DesktopSettingsState>;
  /** Main asks us to save before the window closes. Resolve true once saved. */
  onSaveBeforeClose(handler: () => Promise<boolean>): void;
  /** The window is asked whether to save before it closes; answer with closeAnswer. */
  onCloseConfirm?(handler: (info: { count: number; name: string }) => void): void;
  closeAnswer?(answer: 'save' | 'dont-save' | 'cancel'): void;
}

declare global {
  interface Window {
    inkleaf: InkleafApi;
  }
}
