// SPDX-License-Identifier: GPL-3.0-or-later
import { t } from '../shared/i18n';
import { app, clipboard, ClipboardItem as ElectronClipboardItem, nativeImage, safeStorage, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, protocol, screen, session, shell } from 'electron';
import os from 'node:os';
import tls from 'node:tls';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { printerSheetArgs, type PrinterSheet } from './printer-sheets';
import { spoolerPrinters, statusFromSpooler, type SpoolerPrinter } from './printer-status';
import { appendFileSync, createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { logDebug, setNoticeSink, useLogDirectory, writeJson, writeJsonAtomic, logCaught } from './debug-log';
import { safeLink } from './safe-link';

// Where the main process spends the time before the window exists: one line in
// the debug log per step, so a slow start can be read instead of guessed at.
const MAIN_T0 = Date.now();
function mainMark(name: string) {
  logDebug(`startup-main: ${name} ${Date.now() - MAIN_T0}`);
}
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CombineRequest, DesktopSettings, OpenedFile, RecentFile, SessionState, ShellJobRequest, ThemeSetting } from '../shared/api';
import type { WindowCommand } from '../shared/commands';
import { buildMenu } from './menu';
import { catalog, loadLocale } from './locale';
import { CONVERTIBLE } from '../shared/api';
import { findOffice, htmlToPdf, officeToPdf, urlToPdf } from './convert';
import { ensurePacks, packPath, packStatus, removePacks } from './packs';
import { aiStatus, ask, listModels, removeKey, saveConfig } from './ai';
import { cancelDownload, downloadModel, removeModel, shutdownLocalAi } from './local-ai';
import { forget as forgetDevice, linkStatus, sendToDevice, startLink, startPairing } from './link';
import { checkForUpdates, dismissUpdate, downloadUpdate, installUpdate, startUpdates, updatesState } from './updates';
import { defaultAppState, keepPdfPreviews, makeDefaultApp } from './default-app';
import { listScanners, scanningSupported, scanPages, type ScanOptions } from './scanner';
import { openForThisDevice, receiveCode } from './device-key';
import {
  announceTray, applyDesktopSettings, Batcher, byName, desktopSettings, desktopState, isImage, markOwnWrite,
  parseLaunch, refreshJumpList, refreshTray, startDesktop, startedAtLogin, type Launch,
} from './desktop';
import { isOpenable, suggestedName, type ShellVerb } from '../shared/shell-menu';
import { fetchPickup, forgetPickup, startSending, stopSending } from './pickup';
import { writeFileSafely as writePdfSafely } from './safe-write';

// Lets tests run with a clean profile. Ignored in packaged builds.
if (!app.isPackaged && process.env.INKLEAF_USER_DATA) app.setPath('userData', process.env.INKLEAF_USER_DATA);

/** The Microsoft Store version. Tests of a development build can pretend to be it; a packaged app can't. */
const storeVersion = () => !!process.windowsStore || (!app.isPackaged && process.env.INKLEAF_TEST_STORE === '1');

// The renderer is served from app://inkleaf/ rather than file://, which gives
// it a proper origin (so CSP 'self' means something) and keeps it from
// reading arbitrary files off disk.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

const rendererDir = path.join(__dirname, 'renderer');

/**
 * Files the page may read for itself, by full path: the ones just opened. A
 * PDF is handed over by path rather than as bytes, so a 300 MB scan is copied
 * once (from disk into the page) instead of three times (main's heap, the
 * message to the page, and pdf.js's own copy). See serveAppFile's @open.
 */
const readableFiles = new Set<string>();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.icc': 'application/octet-stream',
  '.gz': 'application/gzip',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

async function serveAppFile(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.host !== 'inkleaf') return new Response('Not found', { status: 404 });

  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';

  // a file being opened, read by the page itself (see readableFiles)
  if (relative === '@open') {
    const wanted = path.resolve(url.searchParams.get('path') ?? '');
    if (!readableFiles.has(wanted)) return new Response('Forbidden', { status: 403 });
    try {
      const size = statSync(wanted).size;
      // a megabyte at a time: a big file crosses to the page in a few hundred
      // pieces instead of a few thousand, which is what makes this as quick as
      // handing the bytes over in one go
      const body = Readable.toWeb(createReadStream(wanted, { highWaterMark: 1 << 20 })) as unknown as ReadableStream;
      return new Response(body, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(size) } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  }
  let file = path.normalize(path.join(rendererDir, relative));
  if (relative.startsWith('packs/')) {
    // language packs: the text-recognition models that ship with the app,
    // then whatever has been downloaded
    const name = relative.slice('packs/'.length);
    const bundled = name.startsWith('ocr/') ? path.join(rendererDir, 'vendor', 'tesseract', 'lang', path.basename(name)) : null;
    const found = bundled && existsSync(bundled) ? bundled : packPath(name);
    if (!found) return new Response('Not found', { status: 404 });
    file = found;
  } else if (!file.startsWith(rendererDir + path.sep)) {
    return new Response('Forbidden', { status: 403 });
  }

  try {
    const body = await fs.readFile(file);
    const headers: Record<string, string> = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    };
    if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
    return new Response(body, { headers });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

// --- windows ---------------------------------------------------------------

interface WindowContext {
  win: BrowserWindow;
  /** Paths this window may overwrite: ones the user opened or picked in Save As. */
  allowedPaths: Set<string>;
  hasDocument: boolean;
  dirty: boolean;
  dirtyCount: number;
  dirtyName: string;
  title: string;
  closeConfirmed: boolean;
  ready: boolean;
  pendingFiles: OpenedFile[];
  /** A right-click menu job, held like pendingFiles until the page is listening. */
  pendingJobs: ShellJobRequest[];
  /** Combine requests, held like pendingFiles until the page is listening. */
  pendingCombines: CombineRequest[];
  /** Menu commands to run once the page is listening ("Open a PDF…" from the taskbar). */
  pendingMenu: string[];
  /** Quiet lines to say once the page is listening (last session's file is gone, say). */
  pendingNotices: Notice[];
  /**
   * What each document looked like on disk when this window last read or wrote
   * it. Per window, not per app: the same file open in two windows is two
   * documents, and a save in one of them is, from the other, another program
   * writing the file. A shared record would hide exactly that.
   */
  onDisk: Map<string, string>;
}

const windows = new Map<number, WindowContext>();

function contextFor(sender: Electron.WebContents): WindowContext {
  const ctx = windows.get(sender.id);
  if (!ctx) throw new Error(t('Unknown window'));
  return ctx;
}

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

// --- small settings & recent files --------------------------------------------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const recentFile = () => path.join(app.getPath('userData'), 'recent.json');

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    logCaught('main.ts readJson', err);
    return fallback;
  }
}

/**
 * Settings are the one small file whose loss a person will notice (theme,
 * language, their open-folder choice), so a failure to write it is said out
 * loud as well as logged. The rest are logged only: a toast per tab change
 * would be worse than the loss.
 */
const settingsWrite = (value: unknown) =>
  writeJson(settingsFile(), value, { tell: t('InkLeaf PDF could not save that setting. Your profile folder may be read-only or full.') });

/** Says something to every open window, for a failure the person will notice. */
function setNotice(message: string) {
  for (const ctx of windows.values()) {
    if (!ctx.win.isDestroyed()) ctx.win.webContents.send('app:notice', { message });
  }
}

// The frame follows the palette (styles.css --frame), so the native window
// buttons drawn over it change with it: dark symbols on the light chrome,
// light ones on the dark chrome.
const FRAME = { light: '#f2f4f7', dark: '#202329' };
const FRAME_SYMBOLS = { light: '#1e2329', dark: '#e7eaee' };
const TITLEBAR_HEIGHT = 40;

function frameColour() {
  return nativeTheme.shouldUseDarkColors ? FRAME.dark : FRAME.light;
}

function frameSymbols() {
  return nativeTheme.shouldUseDarkColors ? FRAME_SYMBOLS.dark : FRAME_SYMBOLS.light;
}

function applyTheme(setting: ThemeSetting) {
  nativeTheme.themeSource = setting;
  for (const ctx of windows.values()) {
    if (process.platform !== 'darwin' && !ctx.win.isDestroyed()) {
      ctx.win.setTitleBarOverlay({ color: frameColour(), symbolColor: frameSymbols(), height: TITLEBAR_HEIGHT });
    }
  }
}

const MAX_RECENT = 12;

/**
 * Where the Open dialog starts: the folder the last file was picked from in
 * it, or else the folder of the last file opened any way, if it's still there.
 */
function openFolder(): string | undefined {
  const saved = readJson<{ openFolder?: unknown }>(settingsFile(), {}).openFolder;
  const recent = recentList()[0]?.path;
  for (const folder of [saved, recent && path.dirname(recent)]) {
    if (typeof folder === 'string' && folder && existsSync(folder)) return folder;
  }
  return undefined;
}

function recentList(): RecentFile[] {
  return readJson<RecentFile[]>(recentFile(), []).filter((r) => r && typeof r.path === 'string');
}

function rememberRecent(filePath: string) {
  const previous = recentList();
  const old = previous.find((r) => r.path === filePath);
  const entry: RecentFile = { path: filePath, name: path.basename(filePath), openedAt: Date.now(), thumb: old?.thumb ?? null };
  writeJson(recentFile(), [entry, ...previous.filter((r) => r.path !== filePath)].slice(0, MAX_RECENT));
  app.addRecentDocument(filePath);
  // the taskbar button's list and the tray menu show recent files too
  refreshJumpList();
  refreshTray();
}

function loadBounds(): Electron.Rectangle | null {
  try {
    const saved = JSON.parse(readFileSync(stateFile(), 'utf8'));
    // only reuse it if it still fits on a connected display
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return saved.x >= a.x - 50 && saved.y >= a.y - 50 && saved.x < a.x + a.width && saved.y < a.y + a.height;
    });
    return visible ? saved : null;
  } catch (err) {
    logCaught('main.ts loadBounds', err);
    return null;
  }
}

function saveBounds(win: BrowserWindow) {
  if (win.isMinimized() || win.isFullScreen()) return;
  try {
    writeFileSync(stateFile(), JSON.stringify(win.getNormalBounds()));
  } catch (err) {
    logCaught('main.ts saveBounds', err);
    // not worth bothering anyone about
  }
}

function createWindow(fileToOpen?: OpenedFile): BrowserWindow {
  const saved = loadBounds();
  // cascade new windows slightly so they don't stack perfectly
  const offset = windows.size * 28;
  mainMark('window');
  const win = new BrowserWindow({
    width: saved?.width ?? 1280,
    height: saved?.height ?? 840,
    x: saved ? saved.x + offset : undefined,
    y: saved ? saved.y + offset : undefined,
    minWidth: 760,
    minHeight: 520,
    title: 'InkLeaf PDF',
    // the window and taskbar icon: the same picture the installer and the tray use
    ...(process.platform === 'darwin' ? {} : { icon: path.join(__dirname, 'icon.png') }),
    backgroundColor: frameColour(),
    show: false,
    // our own title bar: the app draws the tabs, the OS draws the window buttons
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarOverlay: { color: frameColour(), symbolColor: frameSymbols(), height: TITLEBAR_HEIGHT } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });

  const ctx: WindowContext = {
    win,
    allowedPaths: new Set(),
    hasDocument: false,
    dirty: false,
    dirtyCount: 0,
    dirtyName: '',
    title: 'InkLeaf PDF',
    closeConfirmed: false,
    ready: false,
    pendingFiles: fileToOpen ? [fileToOpen] : [],
    pendingJobs: [],
    pendingCombines: [],
    pendingMenu: [],
    pendingNotices: waitingNotices.splice(0),
    onDisk: new Map<string, string>(),
  };
  const id = win.webContents.id;
  windows.set(id, ctx);
  if (fileToOpen?.path) ctx.allowedPaths.add(fileToOpen.path);

  win.once('ready-to-show', () => win.show());
  void win.loadURL('app://inkleaf/index.html');

  // Links inside PDFs open in the real browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://inkleaf/')) event.preventDefault();
  });

  win.on('close', (event) => {
    saveBounds(win);
    if (!ctx.dirty || ctx.closeConfirmed) return;
    event.preventDefault();

    // The question is asked by the window itself, in the app's own dialog: a
    // native message box is drawn by the system and looks like it comes from
    // somewhere else. Main waits for the window's answer (window:close-answer).
    win.webContents.send('close-confirm', {
      count: ctx.dirtyCount,
      name: ctx.dirtyName || ctx.title,
    });
  });

  win.on('closed', () => {
    windows.delete(id);
    // a window closed on its own: its files no longer count as open. The
    // last one's are kept, so they come back next time.
    if (sessions.has(id) && windows.size > 0 && !quitting) {
      sessions.delete(id);
      saveSession();
    } else {
      sessions.delete(id);
    }
    if (windows.size === 0 && !quitting && keepsRunning()) {
      refreshTray(true);
      announceTray();
    }
  });
  return win;
}

// --- last session --------------------------------------------------------------------------

/** Something main has to say in a window: said once, when the page is listening. */
interface Notice {
  message: string;
  /** 'error' is something that went wrong; 'info' is a quiet line about something already dealt with. */
  kind: 'info' | 'error';
}

/** Notices waiting for the next window to open (a session's file that is gone, say). */
const waitingNotices: Notice[] = [];

const sessionFile = () => path.join(app.getPath('userData'), 'session.json');
/** The shape of session.json. Older files (no version) are read as they are. */
const SESSION_VERSION = 2;
/** Each open window's files, by window. */
const sessions = new Map<number, SessionState>();
let quitting = false;

/**
 * Writes the session as a whole file, replaced in one step: this is written
 * while the app is in use, so a crash or a power cut lands in the middle of a
 * write sooner or later, and a half-written session would lose every file at
 * once instead of one.
 */
function writeSessionFile(saved: SessionState[]) {
  writeJsonAtomic(sessionFile(), { version: SESSION_VERSION, windows: saved, savedAt: Date.now() });
}

function saveSession() {
  const open = [...windows.keys()].map((id) => sessions.get(id)).filter((s): s is SessionState => !!s && s.tabs.length > 0);
  writeSessionFile(open);
}

/** A place in a file: a page from 0 plus how far down it (2.4 is 40% down the third page). */
const placeIn = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0;
};

/**
 * Opens last session's files, a window for each window there was. False if
 * there was nothing to bring back.
 *
 * A file that has been moved or deleted since is not opened, and nothing is
 * opened in its place: the window it was in comes up on the home page. It is
 * named once, quietly, in the window that opens instead - never in a dialog,
 * which would stand in the way of the window the person is trying to use - and
 * then dropped from the session, so the next start has nothing to repeat. Only
 * the files that were actually open are here: a file that was opened and
 * closed again before the app quit was never in the session to begin with.
 */
async function restoreSession(): Promise<boolean> {
  const saved = readJson<{ version?: number; windows?: SessionState[] }>(sessionFile(), {});
  const savedWindows = Array.isArray(saved.windows) ? saved.windows : [];
  const keep: SessionState[] = [];
  const lost: string[] = [];
  for (const state of savedWindows) {
    const tabs = (Array.isArray(state?.tabs) ? state.tabs : [])
      .filter((tab) => typeof tab?.path === 'string' && /\.pdf$/i.test(tab.path))
      .map((tab) => ({ path: tab.path, page: placeIn(tab.page) }));
    const here = tabs.filter((tab) => existsSync(tab.path));
    for (const tab of tabs) if (!here.includes(tab)) lost.push(tab.path);
    if (here.length) keep.push({ tabs: here, active: typeof state.active === 'string' ? state.active : null });
  }
  if (lost.length) {
    // forgotten now rather than at the next start: this file is what the next
    // start reads, and a file that is gone has no place in it
    writeSessionFile(keep);
    logDebug(`last session: gone since then: ${lost.join(', ')}`);
    waitingNotices.push({ kind: 'info', message: goneMessage(lost) });
  }
  for (const state of keep) {
    // the window starts up while the files are read, rather than after
    const win = createWindow();
    const ctx = windows.get(win.webContents.id)!;
    const files: OpenedFile[] = [];
    for (const tab of state.tabs) {
      try {
        // the page reads the bytes itself, from this path
        readableFiles.add(tab.path);
        ctx.onDisk.set(tab.path, await stampOf(tab.path));
        files.push({ path: tab.path, name: path.basename(tab.path), stream: true, page: tab.page });
      } catch (err) {
        // unreadable since (a permissions change, a drive that came back empty): skip it
        logDebug(`could not reopen ${tab.path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const file of files) {
      ctx.allowedPaths.add(file.path!);
      deliver(ctx, file);
    }
    // the tab that was in front comes to the front again (opening a file that's already open just switches to it)
    const active = files.find((f) => f.path === state.active);
    if (active && active !== files[files.length - 1]) deliver(ctx, { path: active.path, name: active.name, data: new Uint8Array(0) });
  }
  return keep.length > 0;
}

/** The one quiet line about the files that could not be brought back, with where each was. */
function goneMessage(paths: string[]): string {
  return paths.length === 1
    ? t('InkLeaf PDF couldn’t find the PDF it had open last time: {path}. It may have been moved or deleted.', { path: paths[0] })
    : t('InkLeaf PDF couldn’t find {count} PDFs it had open last time: {paths}. They may have been moved or deleted.', { count: paths.length, paths: paths.join(', ') });
}

/** Inkleaf stays running without a window: in the tray. */
const keepsRunning = () => process.platform !== 'darwin' && (desktopSettings().keepInTray || startedHidden);
let startedHidden = false;

/** Brings a window forward: the last one used, or a new one (with last session's files, if that's on). */
async function showSomeWindow() {
  const ctx = [...windows.values()].find((c) => !c.win.isDestroyed());
  if (ctx) {
    if (ctx.win.isMinimized()) ctx.win.restore();
    ctx.win.show();
    ctx.win.focus();
    return;
  }
  if (desktopSettings().reopenSession && (await restoreSession())) return;
  createWindow();
}

/**
 * A file's bytes. `new Uint8Array(buffer)` would copy them, which for a big
 * scan is hundreds of megabytes for nothing; this just looks at the same memory.
 */
const PICTURE_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
};

/** Files copied in the system's file manager, as paths. */
async function copiedFiles(items: Electron.ClipboardItem[]): Promise<string[]> {
  const found: string[] = [];
  const fromText = (text: string) => {
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      try {
        if (line.startsWith('file://')) found.push(fileURLToPath(line));
        else if (path.isAbsolute(line) && !line.includes('\0')) found.push(line);
      } catch { /* not a local file */ }
    }
  };
  const read = async (item: Electron.ClipboardItem, type: string) => {
    try {
      const blob = await item.getType(type) as Blob;
      return type.includes('FileNameW')
        ? Buffer.from(await blob.arrayBuffer()).toString('utf16le').replace(/\0[\s\S]*$/, '')
        : await blob.text();
    } catch {
      return '';
    }
  };
  for (const item of items) {
    for (const type of item.types) {
      // Linux file managers (text/uri-list, GNOME's own list), macOS Finder
      // (public.file-url) and Windows Explorer (FileNameW)
      if (/uri-list|copied-files|file-url|FileNameW/i.test(type)) fromText(await read(item, type));
    }
  }
  return [...new Set(found)];
}

async function readBytes(file: string): Promise<Uint8Array> {
  const buf = await fs.readFile(file);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function readPdf(filePath: string, ctx?: WindowContext): Promise<OpenedFile> {
  const resolved = path.resolve(filePath);
  // A window can name any path with one of these extensions (a drop, the
  // command line, a recent file). The extension is the gate; this line is
  // what makes a surprising open visible in a report afterwards.
  if (!recentList().some((r) => r.path === resolved)) logDebug(`opening ${resolved} (not in Recents)`);
  const ext = path.extname(resolved).toLowerCase().slice(1);
  if (ext !== 'pdf' && !CONVERTIBLE.includes(ext)) {
    throw new Error(t('InkLeaf PDF opens PDFs, and documents, spreadsheets, slides, text and pictures it can turn into PDFs.'));
  }
  if (ext === 'pdf') {
    // the page reads a PDF for itself: the file goes from disk into the page
    // once, instead of into this process, through the message to the page,
    // and then into pdf.js as well
    readableFiles.add(resolved);
    rememberRecent(resolved);
    ctx?.onDisk.set(resolved, await stampOf(resolved));
    return { path: resolved, name: path.basename(resolved), stream: true };
  }
  // converted files open as new, unsaved PDFs: the original is never written
  // to, so it doesn't get a path or a place in recent files
  const data = await readBytes(resolved);
  return { path: null, name: path.basename(resolved), data };
}

/** A file sent from a paired phone: opens as a new, unsaved tab in the last window used. */
function openFromPhone(file: OpenedFile) {
  const focused = BrowserWindow.getFocusedWindow();
  const target = (focused && windows.get(focused.webContents.id)) ?? [...windows.values()].find((c) => !c.win.isDestroyed());
  if (target) {
    deliver(target, file);
    target.win.flashFrame(!target.win.isFocused());
  } else {
    createWindow(file);
  }
}

/** Opens a file from the OS (double-click, command line, dock, a download), then prints or compresses it if asked. */
async function openFromSystem(filePath: string, then?: 'print' | 'compress') {
  // Open it as a new tab in the window you were last using. That window
  // comes first, so a new one starts up while the file is being read.
  const target = targetWindow();
  let file: OpenedFile;
  try {
    file = await readPdf(filePath, target);
  } catch (err) {
    dialog.showErrorBox(t('Couldn’t open file'), `${filePath}\n\n${(err as Error).message}`);
    return;
  }
  if (then) file.then = then;
  if (file.path) target.allowedPaths.add(file.path);
  deliver(target, file);
  if (!target.win.isFocused()) target.win.flashFrame(true);
}

function deliver(ctx: WindowContext, file: OpenedFile) {
  if (ctx.ready) ctx.win.webContents.send('open-file', file);
  else ctx.pendingFiles.push(file);
}

/** The window to open something in: the one in use, or a new one. */
function targetWindow(): WindowContext {
  const focused = BrowserWindow.getFocusedWindow();
  const found = (focused && windows.get(focused.webContents.id)) ?? [...windows.values()].find((c) => !c.win.isDestroyed());
  if (found) {
    if (found.win.isMinimized()) found.win.restore();
    found.win.show();
    found.win.focus();
    return found;
  }
  return windows.get(createWindow().webContents.id)!;
}

/**
 * One of the right-click menu's actions: make a single PDF out of these files
 * and ask where to put it. The files are handed over by path, not by value:
 * the page reads each one itself, so a hundred scans are not copied through
 * this process and then through the message as well.
 */
async function shellJob(verb: ShellVerb, paths: string[]) {
  const files = byName(paths);
  const usable = files.filter(isOpenable);
  const skipped = files.filter((f) => !isOpenable(f)).map((f) => path.basename(f));
  const ctx = targetWindow();
  if (!usable.length) {
    await dialog.showMessageBox(ctx.win, {
      type: 'info',
      title: t('Nothing to make a PDF from'),
      message: t('None of those files is a PDF, a picture or a document InkLeaf PDF can turn into one.'),
      detail: names(skipped),
    });
    return;
  }
  for (const f of usable) readableFiles.add(path.resolve(f));
  const request: ShellJobRequest = {
    verb,
    files: usable.map((f) => ({ path: path.resolve(f), name: path.basename(f) })),
    skipped,
    name: suggestedName(verb, usable),
  };
  if (ctx.ready) ctx.win.webContents.send('shell-job', request);
  else ctx.pendingJobs.push(request);
}

/** Up to ten names, and how many more there were. */
function names(list: string[]): string {
  return list.length > 10 ? `${list.slice(0, 10).join('\n')}\n… ${list.length - 10}` : list.join('\n');
}

/**
 * "Convert to PDF" is one file. Explorer starts the app once per selected file,
 * so several arriving together means several were selected; that is a mistake
 * to explain once, not a row of Save dialogs.
 */
async function convertFiles(paths: string[]) {
  if (paths.length > 1) {
    await dialog.showMessageBox(targetWindow().win, {
      type: 'info',
      title: t('One file at a time'),
      message: t('“Convert to PDF” turns one file into a PDF. To put several files into one PDF, use “Combine into one PDF”.'),
      detail: names(byName(paths).map((f) => path.basename(f))),
    });
    return;
  }
  await shellJob('convert', paths);
}

// File Explorer starts Inkleaf once per selected file; these gather each lot
// back up. The wait is a quiet gap, not a fixed window: a hundred files take a
// while to start, and a fixed one would cut the selection in two.
/** "Combine into one PDF" from the menu: the PDF is made and saved where the dialog says. */
const combining = new Batcher(600, (files) => void shellJob('combine', files), 8000);
const converting = new Batcher(600, (files) => void convertFiles(files), 8000);
// The app's own two gestures keep the behaviour they had: one combined document,
// opened and unsaved, so it can be looked at before it is kept. --merge is what an
// older install's menu key still passes, and several pictures dropped on the icon
// mean the same thing.
const opening = new Batcher(900, (files) => void combine(files));
const pictures = new Batcher(600, (files) => (files.length > 1 ? void combine(files) : files.forEach((f) => void openFromSystem(f))));

/** Makes one new PDF out of several files (PDFs, pictures, documents), in name order, and opens it. */
async function combine(paths: string[]) {
  const files: OpenedFile[] = [];
  for (const p of byName(paths)) {
    try {
      files.push({ path: null, name: path.basename(p), data: await readBytes(p) });
    } catch (err) {
      dialog.showErrorBox(t('Couldn’t open file'), `${p}\n\n${(err as Error).message}`);
    }
  }
  if (!files.length) return;
  const allPictures = paths.every(isImage);
  const request: CombineRequest = { name: allPictures ? t('Pictures.pdf') : t('Combined.pdf'), files };
  const ctx = targetWindow();
  if (ctx.ready) ctx.win.webContents.send('combine-files', request);
  else ctx.pendingCombines.push(request);
}

/** Files handed to Inkleaf that it has no way to open: said once, by name. */
function reportUnopenable(paths: string[]) {
  const said = t('InkLeaf PDF opens PDFs, and documents, spreadsheets, slides, text and pictures it can turn into PDFs.');
  dialog.showErrorBox(t('Couldn’t open these files'), `${said}\n\n${names(paths.map((p) => path.basename(p)))}`);
}

/** Does what Inkleaf was started (or started again) with. */
async function handleLaunch(launch: Launch, firstStart: boolean) {
  if (launch.newWindow) createWindow();
  if (launch.openDialog) {
    const ctx = targetWindow();
    if (ctx.ready) ctx.win.webContents.send('menu', 'open');
    else ctx.pendingMenu.push('open');
  }
  const { intent, files } = launch;
  if (intent === 'combine') {
    if (files.length) combining.add(files);
    return;
  }
  if (intent === 'merge') {
    if (files.length) opening.add(files);
    return;
  }
  if (intent === 'convert') {
    if (files.length) converting.add(files);
    return;
  }
  if (intent === 'print' || intent === 'compress') {
    for (const f of files) void openFromSystem(f, intent);
    return;
  }
  // several pictures at once (dropped on Inkleaf's icon, say) become one PDF
  const images = files.filter(isImage);
  if (images.length) pictures.add(images);
  // a file of a kind Inkleaf cannot open says so, instead of vanishing
  const unopenable = files.filter((f) => !isImage(f) && !isOpenable(f));
  if (unopenable.length) reportUnopenable(unopenable);
  for (const f of files.filter((f) => !isImage(f) && isOpenable(f))) await openFromSystem(f);
  if (firstStart && !files.length && !launch.newWindow && !launch.openDialog) {
    if (startedAtLogin(launch)) {
      // signed in: wait quietly in the tray
      startedHidden = true;
      refreshTray(true);
      return;
    }
    await showSomeWindow();
  } else if (!firstStart && !files.length && !launch.newWindow && !launch.openDialog) {
    // started again with nothing to open (clicking its shortcut): show it
    await showSomeWindow();
  }
}

/** Inkleaf's own arguments start after the program (and, from source, after the app's folder). */
const argStart = () => (app.isPackaged ? 1 : 2);

/** What a save into a file another program has changed since fails with. */
const CHANGED_ON_DISK = 'inkleaf:changed-on-disk';

/**
 * What a document looked like on disk: its size, its write time, its inode.
 * A save compares the one its window recorded with what is there now: if
 * another program has written the file in between - or another window of this
 * app, which is the same thing to the document that is about to be replaced -
 * the save stops and asks instead of replacing work that isn't ours. One stat,
 * once per save, is the whole cost.
 */
async function stampOf(file: string): Promise<string> {
  try {
    const s = await fs.stat(file);
    return `${s.size}:${s.mtimeMs}:${s.ino}`;
  } catch (err) {
    // gone is a change too: something removed the file under us
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : '';
  }
}

/**
 * Writes a document to `target` without ever leaving half of one there. The
 * work itself is in safe-write.ts, where a save that runs out of room can be
 * made to fail on purpose and the file checked afterwards.
 */
const writeFileSafely = (target: string, data: Uint8Array) => {
  // so a PDF saved into Downloads isn't taken for a new download
  markOwnWrite(target);
  return writePdfSafely(target, data);
};

const backupsDir = () => path.join(app.getPath('userData'), 'Backups');
const recoveryDir = () => path.join(app.getPath('userData'), 'Recovery');
const backedUp = new Set<string>();
let recoveryListed = false;
const MAX_BACKUPS = 40;

/** Recovery ids come from the renderer: keep them to safe file names. */
function recoveryId(id: string): string | null {
  const s = String(id);
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null;
}

/** Keeps the newest backups only, so the folder can't grow forever. */
async function pruneBackups(dir: string) {
  const files = await Promise.all((await fs.readdir(dir)).filter((n) => n.endsWith('.pdf')).map(async (n) => ({ n, t: (await fs.stat(path.join(dir, n))).mtimeMs })));
  files.sort((a, b) => b.t - a.t);
  for (const f of files.slice(MAX_BACKUPS)) await fs.rm(path.join(dir, f.n), { force: true });
}

function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().slice(0, 180);
  return cleaned || 'document.pdf';
}

function runWindowCommand(command: WindowCommand, win: BrowserWindow | null) {
  if (command === 'new-window') createWindow();
  else if (command === 'quit') app.quit();
  else if (!win) return;
  else if (command === 'fullscreen') win.setFullScreen(!win.isFullScreen());
  else if (command === 'devtools' && !app.isPackaged) win.webContents.toggleDevTools();
}

// --- IPC -------------------------------------------------------------------

// --- terms ------------------------------------------------------------------
// The Windows installer and the macOS disk image show the terms before
// installing. The portable and Linux builds have no such page, so the app
// asks once on first start instead. Bump this when the terms change.
const TERMS_VERSION = '2026-11-13';
const legalFile = () => path.join(app.getPath('userData'), 'legal.json');

function needsAgreement(): boolean {
  if (!app.isPackaged) return false;
  const installed = (process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_FILE) || process.platform === 'darwin';
  if (installed) return false;
  try {
    return JSON.parse(readFileSync(legalFile(), 'utf8')).agreed !== TERMS_VERSION;
  } catch (err) {
    logCaught('main.ts needsAgreement', err);
    return true;
  }
}

function registerIpc() {
  ipcMain.handle('packs:status', () => packStatus());
  ipcMain.handle('packs:ensure', (event, names: unknown) => {
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) throw new Error(t('Bad request.'));
    return ensurePacks(names, event.sender);
  });
  ipcMain.handle('packs:remove', (_event, prefix: unknown) => removePacks(typeof prefix === 'string' ? prefix : ''));
  ipcMain.handle('app:agree-terms', async () => {
    await fs.writeFile(legalFile(), JSON.stringify({ agreed: TERMS_VERSION, at: new Date().toISOString() }));
  });
  // A background save that could not write: said on the desktop, so it does
  // not depend on the window being watched. The renderer decides when that is
  // worth doing (see app.ts); this only asks the system to show it.
  ipcMain.handle('app:notify', (_event, title: unknown, body: unknown) => {
    const wanted = { title: String(title ?? ''), body: String(body ?? '') };
    // what the last request asked for, so a test can see it arrived
    (globalThis as { lastNotify?: typeof wanted }).lastNotify = wanted;
    if (!Notification.isSupported()) return false;
    new Notification({ title: wanted.title, body: wanted.body, silent: false }).show();
    return true;
  });

  ipcMain.handle('app:info', (event) => ({
    needsAgreement: needsAgreement(),
    // a window that was handed a document has it queued until the page says
    // it is listening, and the home screen must not come up in the meantime
    pendingFiles: (windows.get(event.sender.id)?.pendingFiles.length ?? 0) > 0,
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    packaged: app.isPackaged,
    store: storeVersion(),
    userName: (() => {
      try {
        return os.userInfo().username;
      } catch {
        return '';
      }
    })(),
  }));

  ipcMain.handle('file:open-dialog', async (event) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: t('Open'),
      // Ctrl-click or Shift-click picks several, and each opens in its own tab
      properties: ['openFile', 'multiSelections'],
      defaultPath: openFolder(),
      filters: [
        { name: t('PDFs and files InkLeaf PDF can convert'), extensions: ['pdf', ...CONVERTIBLE] },
        { name: t('PDF documents'), extensions: ['pdf'] },
      ],
    });
    const files: OpenedFile[] = [];
    const failed: { name: string; message: string }[] = [];
    if (result.canceled || !result.filePaths.length) return { files, failed };
    // next time, the dialog starts here (even after a restart)
    settingsWrite({ ...readJson(settingsFile(), {}), openFolder: path.dirname(result.filePaths[0]) });
    for (const filePath of result.filePaths) {
      try {
        const file = await readPdf(filePath, ctx);
        if (file.path) ctx.allowedPaths.add(file.path);
        files.push(file);
      } catch (err) {
        failed.push({ name: path.basename(filePath), message: err instanceof Error ? err.message : String(err) });
      }
    }
    return { files, failed };
  });

  /**
   * The PDFs in a folder, subfolders included, with their paths made readable so
   * the page can stream each one itself through @open (see readableFiles).
   */
  const listFolder = async (folder: string) => {
    const files: { path: string; name: string; size: number; mtime: number }[] = [];
    const walk = async (dir: string, depth: number) => {
      if (depth > 12 || files.length >= 5000) return;
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return; // a folder it may not read is skipped, not fatal
      }
      for (const entry of entries) {
        if (files.length >= 5000) return;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') || /^(node_modules|\$RECYCLE\.BIN|System Volume Information)$/i.test(entry.name)) continue;
          await walk(full, depth + 1);
        } else if (entry.isFile() && /\.pdf$/i.test(entry.name)) {
          try {
            const stat = await fs.stat(full);
            readableFiles.add(full);
            files.push({ path: full, name: entry.name, size: stat.size, mtime: Math.round(stat.mtimeMs) });
          } catch {
            // vanished between the listing and the stat
          }
        }
      }
    };
    const exists = await fs.stat(folder).then((s) => s.isDirectory()).catch(() => false);
    if (exists) await walk(folder, 0);
    return { folder, files, exists };
  };

  ipcMain.handle('folder:list', async (event) => {
    const ctx = contextFor(event.sender);
    const picked = await dialog.showOpenDialog(ctx.win, {
      title: t('Choose a folder to search'),
      properties: ['openDirectory'],
      defaultPath: openFolder(),
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    settingsWrite({ ...readJson(settingsFile(), {}), openFolder: picked.filePaths[0] });
    return listFolder(picked.filePaths[0]);
  });

  // the same listing for a folder named by the page, with no dialog
  ipcMain.handle('folder:scan', async (_event, folder: unknown) => listFolder(String(folder)));

  /**
   * The search index of a folder: the text of its pages, so a second search of
   * the same folder does not read every file again. One file per folder, in the
   * app's own data folder, kept to the newest 20 folders.
   */
  const searchIndexDir = () => path.join(app.getPath('userData'), 'Folder Index');
  const searchIndexFile = (folder: string) => path.join(searchIndexDir(), `${createHash('sha1').update(folder).digest('hex').slice(0, 16)}.json`);
  const pruneSearchIndex = async () => {
    try {
      const names = (await fs.readdir(searchIndexDir())).filter((n) => n.endsWith('.json'));
      if (names.length <= 20) return;
      const stats = await Promise.all(names.map(async (n) => ({ n, t: (await fs.stat(path.join(searchIndexDir(), n))).mtimeMs })));
      stats.sort((a, b) => b.t - a.t);
      for (const old of stats.slice(20)) await fs.rm(path.join(searchIndexDir(), old.n), { force: true });
    } catch (err) {
      logCaught('main.ts pruneSearchIndex', err);
      // a cache it cannot prune is still a cache it can read
    }
  };
  ipcMain.handle('search:index-read', async (_event, folder: unknown) => {
    try {
      return await fs.readFile(searchIndexFile(String(folder)), 'utf8');
    } catch {
      return null;
    }
  });
  ipcMain.handle('search:index-write', async (_event, folder: unknown, json: unknown) => {
    const text = String(json);
    if (text.length > 40 * 1024 * 1024) return; // a folder too big to keep, not an error
    try {
      await fs.mkdir(searchIndexDir(), { recursive: true });
      await fs.writeFile(searchIndexFile(String(folder)), text);
      await pruneSearchIndex();
    } catch (err) {
      logCaught('main.ts writeSearchIndex', err);
      // the index is a shortcut; losing it costs time, not answers
    }
  });

  /**
   * Macros: one JSON file per macro in the app's own data folder, beside
   * Backups and the folder index, so a macro can be copied to another machine
   * or sent to someone. The app reads and writes the text; what a macro means
   * is decided in the renderer (src/renderer/macros.ts).
   */
  const macrosDir = () => path.join(app.getPath('userData'), 'Macros');
  const macroFile = (name: unknown) => path.join(macrosDir(), path.basename(String(name)).replace(/[^\w.-]+/g, '_'));
  ipcMain.handle('macros:list', async () => {
    try {
      const names = (await fs.readdir(macrosDir())).filter((n) => n.endsWith('.json')).sort();
      const out: { file: string; name: string }[] = [];
      for (const file of names) {
        try {
          const text = await fs.readFile(path.join(macrosDir(), file), 'utf8');
          out.push({ file, name: String(JSON.parse(text)?.name ?? file.replace(/\.json$/, '')) });
        } catch (err) {
          logCaught('main.ts listMacros', err);
          // a macro file that cannot be read is left where it is, not deleted
        }
      }
      return out;
    } catch (err) {
      logCaught('main.ts listMacros', err);
      return [];
    }
  });
  ipcMain.handle('macros:read', async (_event, file: unknown) => {
    try {
      return await fs.readFile(macroFile(file), 'utf8');
    } catch (err) {
      logCaught('main.ts readMacro', err);
      return null;
    }
  });
  ipcMain.handle('macros:write', async (_event, file: unknown, json: unknown) => {
    const text = String(json);
    if (text.length > 1024 * 1024) throw new Error(t('That macro is too large to keep.'));
    await fs.mkdir(macrosDir(), { recursive: true });
    await writeFileSafely(macroFile(file), Buffer.from(text, 'utf8'));
    return path.basename(String(file));
  });
  ipcMain.handle('macros:delete', async (_event, file: unknown) => {
    await fs.rm(macroFile(file), { force: true });
  });
  // the folder a macro runs over: the same listing the folder search uses
  ipcMain.handle('macros:pick-folder', async (event) => {
    const ctx = contextFor(event.sender);
    const picked = await dialog.showOpenDialog(ctx.win, {
      title: t('Choose a folder to run the macro over'),
      properties: ['openDirectory'],
      defaultPath: openFolder(),
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    settingsWrite({ ...readJson(settingsFile(), {}), openFolder: picked.filePaths[0] });
    return listFolder(picked.filePaths[0]);
  });
  /**
   * One output file of a run. The target is refused when it is one of the
   * inputs, which is the rule that keeps a run from ever writing over the files
   * it was given - the same rule file:save-copy applies to the open document.
   */
  ipcMain.handle('macros:write-output', async (_event, dir: unknown, name: unknown, data: unknown, inputs: unknown) => {
    const folder = String(dir);
    const target = path.join(folder, path.basename(String(name)));
    const guarded = Array.isArray(inputs) ? inputs.map((p) => path.resolve(String(p))) : [];
    if (guarded.includes(path.resolve(target))) {
      throw new Error(t('A run never writes over one of its own files.'));
    }
    await fs.mkdir(folder, { recursive: true });
    await writeFileSafely(target, data as Uint8Array);
    return target;
  });

  /**
   * A hold between the moment a save takes its snapshot and the moment it
   * writes, so a test can type an answer in that window and prove the document
   * is still dirty afterwards. It exists only in a build that is not packaged:
   * a shipped installer has no such channel at all, which is why it cannot be
   * turned on from outside.
   */
  // the preload decides what to expose from this, so it is set before any
  // window exists: a packaged build exposes no test hook at all
  process.env.INKLEAF_PACKAGED = app.isPackaged ? '1' : '';
  if (!app.isPackaged) {
    let release: (() => void) | null = null;
    let armed = false;
    // the hold is off until a test arms it: a save must never wait for a test
    // that is not there
    ipcMain.handle('dev:save-hold-arm', async () => { armed = true; return true; });
    ipcMain.handle('dev:save-hold', async () => {
      if (!armed) return false;
      armed = false;
      await new Promise<void>((resolve) => {
        release = resolve;
        // a hold nobody releases must never hang a save
        setTimeout(() => { if (release === resolve) { release = null; resolve(); } }, 15000);
      });
      return true;
    });
    ipcMain.handle('dev:save-release', async () => {
      const go = release;
      release = null;
      go?.();
      return true;
    });
  }

  ipcMain.handle('file:open-path', async (event, filePath: string) => {
    const ctx = contextFor(event.sender);
    const file = await readPdf(String(filePath), ctx);
    if (file.path) ctx.allowedPaths.add(file.path);
    return file;
  });

  ipcMain.handle('file:pick-convertible', async (event) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: t('Choose files to convert to PDF'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: t('Documents, spreadsheets, slides, text and pictures'), extensions: CONVERTIBLE },
        { name: 'Word', extensions: ['docx', 'doc', 'odt', 'rtf'] },
        { name: 'Excel', extensions: ['xlsx', 'xls', 'ods', 'csv'] },
        { name: 'PowerPoint', extensions: ['pptx', 'ppt', 'odp'] },
        { name: t('Text and web pages'), extensions: ['txt', 'md', 'markdown', 'html', 'htm'] },
        { name: t('Pictures'), extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] },
      ],
    });
    if (result.canceled) return [];
    return Promise.all(result.filePaths.map(async (p) => ({ name: path.basename(p), data: await readBytes(p) })));
  });

  ipcMain.handle('file:pick-form-data', async (event) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: t('Choose a file with form data'),
      properties: ['openFile'],
      filters: [{ name: t('Form data (XML, XDP)'), extensions: ['xml', 'xdp'] }],
    });
    if (result.canceled || !result.filePaths[0]) return [];
    const p = result.filePaths[0];
    return [{ name: path.basename(p), data: await readBytes(p) }];
  });

  ipcMain.handle('file:pick-certificate', async (event) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: t('Choose your certificate file'),
      properties: ['openFile'],
      filters: [{ name: t('Certificate with private key (PFX, P12)'), extensions: ['pfx', 'p12'] }],
    });
    if (result.canceled || !result.filePaths[0]) return [];
    const p = result.filePaths[0];
    return [{ name: path.basename(p), data: await readBytes(p) }];
  });

  // the roots InkLeaf trusts when checking who signed a PDF: Node's list
  // (Mozilla's), and the system's own where Node can read it
  ipcMain.handle('sign:trusted-roots', () => {
    const system = (tls as unknown as { getCACertificates?: (kind: string) => string[] }).getCACertificates;
    let own: string[] = [];
    try {
      own = system?.('system') ?? [];
    } catch {
      own = [];
    }
    return [...new Set([...tls.rootCertificates, ...own])];
  });

  ipcMain.handle('convert:office-available', () => !!findOffice());
  ipcMain.handle('convert:office', (_event, name: string, data: Uint8Array) => officeToPdf(String(name), data));
  ipcMain.handle('convert:html', (_event, html: string, page) => htmlToPdf(String(html), page ?? {}));
  ipcMain.handle('convert:url', (_event, address: string) => urlToPdf(String(address)));

  ipcMain.handle('link:status', () => linkStatus());
  ipcMain.handle('link:pair', () => startPairing());
  ipcMain.handle('link:send', (_event, id: unknown, name: unknown, data: unknown) => {
    if (typeof id !== 'string' || typeof name !== 'string' || !(data instanceof Uint8Array)) throw new Error(t('Bad request.'));
    sendToDevice(id, name, data);
  });
  ipcMain.handle('link:forget', (_event, id: unknown) => forgetDevice(String(id)));
  ipcMain.handle('ai:status', () => aiStatus());
  ipcMain.handle('ai:save', (_event, config) => saveConfig(config ?? {}));
  ipcMain.handle('ai:models', (_event, config) => listModels(config ?? {}));
  ipcMain.handle('ai:remove-key', (_event, provider) => removeKey(provider));
  // answers being written, by window, so Stop can end the right one
  const answering = new Map<number, AbortController>();
  ipcMain.handle('ai:ask', async (event, request, streamId?: string) => {
    const sender = event.sender;
    const stop = new AbortController();
    answering.get(sender.id)?.abort();
    answering.set(sender.id, stop);
    const chunk = streamId ? (text: string) => { if (!sender.isDestroyed()) sender.send('ai:chunk', streamId, text); } : undefined;
    try {
      return await ask(request, chunk, stop.signal);
    } finally {
      if (answering.get(sender.id) === stop) answering.delete(sender.id);
    }
  });
  ipcMain.handle('ai:stop', (event) => answering.get(event.sender.id)?.abort());
  ipcMain.handle('local-ai:download', (_event, id: string) => {
    // the download carries on in the background; progress and the result arrive as events
    void downloadModel(String(id), (e) => {
      for (const win of BrowserWindow.getAllWindows()) if (!win.webContents.isDestroyed()) win.webContents.send('local-ai:event', e);
    }).catch(() => { /* reported through the 'failed' event */ });
  });
  ipcMain.handle('local-ai:cancel-download', () => cancelDownload());
  ipcMain.handle('local-ai:remove', (_event, id: string) => removeModel(String(id)));

  // scanners: errors come back as a sentence to show, not as a failed call
  ipcMain.handle('scan:list', async () => {
    if (!scanningSupported()) return { ok: false, unsupported: true };
    try {
      return { ok: true, scanners: await listScanners(t) };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  });
  ipcMain.handle('scan:pages', async (_event, id: unknown, options: Partial<ScanOptions> | undefined) => {
    try {
      return { ok: true, ...(await scanPages(String(id), options ?? {}, t)) };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  });

  /**
   * The files a combine can be built from: PDFs, pictures and the documents
   * Inkleaf turns into PDFs, picked in one dialog. Paths come back too, so a
   * file added twice is recognised rather than listed twice.
   */
  ipcMain.handle('file:pick-combine', async (event) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: t('Add files to combine'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: t('PDFs, pictures and documents'), extensions: ['pdf', ...CONVERTIBLE.filter((e) => e !== 'pdf')] },
        { name: t('All files'), extensions: ['*'] },
      ],
    });
    if (result.canceled) return [];
    return Promise.all(result.filePaths.map(async (p) => ({ name: path.basename(p), path: p, data: await readBytes(p) })));
  });

  ipcMain.handle('file:pick-pdfs', async (event, title?: unknown) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: typeof title === 'string' && title.length < 120 ? title : t('Choose PDFs to insert'),
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: t('PDF documents'), extensions: ['pdf'] }],
    });
    if (result.canceled) return [];
    return Promise.all(
      result.filePaths.map(async (p) => ({ name: path.basename(p), data: await readBytes(p) })),
    );
  });

  // any file, for attaching to the PDF: a PDF can carry a file of any kind, so
  // this dialog has no filter of its own
  ipcMain.handle('file:pick-files', async (event, title?: unknown) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: typeof title === 'string' && title.length < 120 ? title : t('Choose a file to attach'),
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled) return [];
    return Promise.all(
      result.filePaths.map(async (p) => ({ name: path.basename(p), data: await readBytes(p) })),
    );
  });

  ipcMain.handle('file:save', async (event, target: string, data: Uint8Array, overwrite?: boolean) => {
    const ctx = contextFor(event.sender);
    const resolved = path.resolve(String(target));
    if (!ctx.allowedPaths.has(resolved)) {
      throw new Error(t('This window isn’t allowed to write to that location. Use Save As instead.'));
    }
    // the file as this window last left it, against the file as it is now
    const seen = ctx.onDisk.get(resolved);
    if (!overwrite && seen !== undefined && seen !== '') {
      const now = await stampOf(resolved);
      if (now !== '' && now !== seen) throw new Error(CHANGED_ON_DISK);
    }
    await writeFileSafely(resolved, data);
    ctx.onDisk.set(resolved, await stampOf(resolved));
    rememberRecent(resolved);
  });

  ipcMain.handle('file:save-as', async (event, data: Uint8Array, suggestedName: string) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showSaveDialog(ctx.win, {
      title: t('Save PDF'),
      defaultPath: safeFileName(suggestedName),
      filters: [{ name: t('PDF document'), extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePath) return null;
    let target = result.filePath;
    if (!target.toLowerCase().endsWith('.pdf')) target += '.pdf';
    await writeFileSafely(target, data);
    ctx.allowedPaths.add(target);
    ctx.onDisk.set(path.resolve(target), await stampOf(target));
    rememberRecent(target);
    return target;
  });

  ipcMain.handle('file:save-many', async (event, files: { name: string; data: Uint8Array }[]) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: t('Choose a folder for the new files'),
      buttonLabel: 'Save Here',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const folder = result.filePaths[0];

    for (const file of files) {
      // pictures from "PDF to images" keep their type; anything else is a PDF
      const ext = /\.(png|jpe?g)$/i.exec(file.name)?.[0].toLowerCase() ?? '.pdf';
      const base = safeFileName(file.name).replace(/\.(pdf|png|jpe?g)$/i, '');
      let target = path.join(folder, `${base}${ext}`);
      for (let n = 2; existsSync(target); n++) target = path.join(folder, `${base} (${n})${ext}`);
      await writeFileSafely(target, file.data);
    }
    return folder;
  });

  ipcMain.handle('file:save-copy', async (event, data: Uint8Array, suggestedName: string, kind: string, beside?: string, guard?: string[]) => {
    const ctx = contextFor(event.sender);
    const kinds: Record<string, [string, string, string]> = {
      pdf: [t('PDF document'), 'pdf', t('Save a copy')], docx: [t('Word document'), 'docx', t('Save Word document')],
      xlsx: [t('Excel workbook'), 'xlsx', t('Save Excel workbook')], pptx: [t('PowerPoint presentation'), 'pptx', t('Save PowerPoint presentation')],
      txt: [t('Plain text'), 'txt', t('Save text file')], png: [t('PNG picture'), 'png', t('Save picture')], md: [t('Markdown'), 'md', t('Save Markdown file')], html: [t('Web page'), 'html', t('Save web page')],
      xml: [t('Form data (XML)'), 'xml', t('Save form data')],
    };
    const [label, ext, title] = kinds[kind] ?? kinds.pdf;
    // a copy that belongs where the original is starts the dialog there
    const here = beside ? path.join(path.dirname(beside), safeFileName(suggestedName)) : safeFileName(suggestedName);
    // a test that drives the copy end to end cannot answer a native save
    // dialog; unpackaged builds may name a folder to write into instead
    const auto = !app.isPackaged ? process.env.INKLEAF_SAVE_COPY_TO : undefined;
    if (auto) {
      const target = path.join(auto, safeFileName(suggestedName).replace(/\.pdf$/i, '') + `.${ext}`);
      await writeFileSafely(target, data);
      return target;
    }
    const result = await dialog.showSaveDialog(ctx.win, {
      title,
      defaultPath: here,
      filters: [{ name: label, extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return null;
    let target = result.filePath;
    if (!target.toLowerCase().endsWith(`.${ext}`)) target += `.${ext}`;
    // refuse to overwrite the document that's open in this window: a copy
    // should never silently replace the original
    if (ctx.allowedPaths.has(path.resolve(target)) && ext === 'pdf') {
      throw new Error(t('That’s the file you’re editing. Choose a different name for the copy.'));
    }
    // and never over one of the files a right-click job was made from:
    // "combine a.pdf and b.pdf, save as a.pdf" would eat a.pdf without a word
    if (Array.isArray(guard) && guard.some((f) => path.resolve(String(f)) === path.resolve(target))) {
      throw new Error(t('That’s one of the files this was made from. Choose a different name.'));
    }
    await writeFileSafely(target, data);
    // the copy is this window's file now: a document that went on with it
    // saves over it the way it saves over anything it opened or wrote itself
    ctx.allowedPaths.add(target);
    ctx.onDisk.set(path.resolve(target), await stampOf(target));
    if (ext === 'pdf') rememberRecent(target);
    return target;
  });

  ipcMain.handle('file:pick-images', async (event) => {
    const ctx = contextFor(event.sender);
    const result = await dialog.showOpenDialog(ctx.win, {
      title: t('Choose pictures'),
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: t('Pictures'), extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }],
    });
    if (result.canceled) return [];
    return Promise.all(
      result.filePaths.map(async (p) => ({ name: path.basename(p), data: await readBytes(p) })),
    );
  });

  // `paper` is the sheet size InkLeaf laid the pages out on (several pages
  // per sheet, booklets, a chosen paper), so the dialog starts on that paper
  // the printers this machine really has, so the window can list them
  // --- the page clipboard ------------------------------------------------------
  // Pages copied out of a document, kept here rather than in the window: the
  // window is rebuilt on a reload and a second window has its own copy of the
  // renderer, while the pages belong to the app. It is a clipboard, so it lives
  // as long as the app does and no longer.
  // `after` is where the copy goes back: the page index just past the last page
  // that was copied, so a paste lands after the page it came from rather than
  // after whatever page happens to be on screen. It belongs to the clipboard,
  // not to the window, for the same reason the pages do.
  let pageClipboard: { data: Uint8Array; count: number; name: string; after: number } | null = null;
  ipcMain.handle('pages:copy', (_event, data: Uint8Array, count: number, after: number) => {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data ?? []);
    if (!bytes.length) return { ok: false };
    pageClipboard = {
      data: bytes,
      count: Math.max(1, Math.round(Number(count) || 1)),
      name: 'Copied pages.pdf',
      after: Math.max(0, Math.round(Number(after) || 0)),
    };
    return { ok: true };
  });
  ipcMain.handle('pages:clipboard', () => (pageClipboard ? { count: pageClipboard.count, after: pageClipboard.after } : null));
  ipcMain.handle('pages:paste', () => (pageClipboard
    ? { data: pageClipboard.data, name: pageClipboard.name, count: pageClipboard.count, after: pageClipboard.after }
    : null));

  // A printer that records the job instead of printing it, for the tests. It
  // answers the same questions a real one does - which printers there are and
  // what reached the printer - so a job can be read back without paper. Only
  // in a build that is not packaged, and only when the variable is set.
  const fakePrinterFile = () => (app.isPackaged ? '' : String(process.env.INKLEAF_FAKE_PRINTER ?? '').trim());
  // the status a fake printer reports, so a test can hand the window an
  // offline, paused or out-of-paper printer without one being plugged in
  const fakeStatus = () => {
    const asked = Number(process.env.INKLEAF_FAKE_PRINTER_STATUS ?? 0);
    return Number.isFinite(asked) && asked > 0 ? Math.floor(asked) : 0;
  };
  const fakePrinters = () => ['Inkleaf Fake Printer', 'Inkleaf Fake Printer 2'].map((name, i) => ({
    name, displayName: name, description: '', status: fakeStatus(), isDefault: i === 0,
  }));
  // The spooler's answer, kept for a few seconds: the window asks again while
  // it is open, and one PowerShell for every ask is a cost with nothing gained.
  let spoolerCache: { at: number; list: SpoolerPrinter[] } | null = null;
  const spoolerState = async () => {
    const now = Date.now();
    if (spoolerCache && now - spoolerCache.at < 8000) return spoolerCache.list;
    const list = await spoolerPrinters();
    spoolerCache = { at: now, list };
    return list;
  };

  ipcMain.handle('print:printers', async (event) => {
    if (fakePrinterFile()) return { printers: fakePrinters() };
    try {
      const printers = await event.sender.getPrintersAsync();
      // Electron's own list carries the names and nothing else: no state and no
      // default. The spooler has both, asked once for every printer on the
      // machine, and its answer becomes the flags the window already reads.
      const spool = await spoolerState();
      const byName = new Map(spool.map((one) => [one.name.toLowerCase(), one]));
      return {
        printers: printers.map((p) => {
          const one = byName.get(String(p.name).toLowerCase());
          return {
            name: p.name,
            displayName: p.displayName || p.name,
            description: p.description ?? '',
            status: one ? statusFromSpooler(one) : 0,
            isDefault: one?.isDefault === true,
          };
        }),
      };
    } catch (err) {
      logCaught('main.ts listPrinters', err);
      // an empty list and a question that failed are two different answers: the
      // window says which, so a printer that is installed but could not be
      // asked about is never reported as missing
      return { printers: [], error: err instanceof Error ? err.message : String(err) };
    }
  });

  // The driver's own two windows. What a person printing a document wants is
  // the printing preferences - the paper size, both sides, the quality - and
  // what a person setting a printer up wants is its properties. Both come from
  // the driver, not from a copy of them here. Windows only, which is the only
  // system this build ships for; elsewhere the window says so.
  const openPrinterSheet = async (sheet: PrinterSheet, name: string) => {
    if (process.platform !== 'win32') return { ok: false, reason: 'not-windows' };
    const printer = String(name ?? '').trim();
    if (!printer) return { ok: false, reason: 'no-printer' };
    try {
      spawn('rundll32.exe', printerSheetArgs(sheet, printer), { detached: true, stdio: 'ignore' }).unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  };
  ipcMain.handle('print:preferences', (_event, name: string) => openPrinterSheet('preferences', name));
  ipcMain.handle('print:properties', (_event, name: string) => openPrinterSheet('properties', name));

  // A printer's own print settings, kept per printer. The window opens on the
  // values last used with that printer and writes every change back, so copies,
  // the duplex edge and the paper are not chosen again for each job. It lives
  // here rather than in the window because the window closes and the app
  // restarts between jobs, and the values belong to the machine's printer.
  const printSettingsFile = () => path.join(app.getPath('userData'), 'print-settings.json');
  const printSettingsKey = (name: unknown) => String(name ?? '').trim().slice(0, 200);
  ipcMain.handle('print:settings', (_event, name: string) => {
    const all = readJson<Record<string, unknown>>(printSettingsFile(), {});
    const one = all[printSettingsKey(name)];
    return one && typeof one === 'object' ? one : null;
  });
  ipcMain.handle('print:settings:save', (_event, name: string, settings: unknown) => {
    const key = printSettingsKey(name);
    if (!key || !settings || typeof settings !== 'object') return { ok: false };
    const all = readJson<Record<string, unknown>>(printSettingsFile(), {});
    all[key] = settings;
    try {
      writeJson(printSettingsFile(), all);
      return { ok: true };
    } catch (err) {
      logCaught('main.ts savePrintSettings', err);
      return { ok: false };
    }
  });

  /** A print job as the window sends it: the paper, the printer, the copies. */
  type PrintJob = {
    widthMm: number; heightMm: number; deviceName?: string; copies?: number;
    marginType?: 'default' | 'fit' | 'none'; duplexMode?: 'simplex' | 'long' | 'short';
    collate?: boolean; name?: string;
  };
  const paperMm = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 50 && v <= 1500 ? Math.round(v * 1000) : 0);

  ipcMain.handle('window:print', (event, job?: PrintJob) => new Promise((resolve) => {
    const width = paperMm(job?.widthMm);
    const height = paperMm(job?.heightMm);
    const copies = Math.max(1, Math.min(999, Math.round(Number(job?.copies) || 1)));
    // The window's page scaling: the sheets are drawn at the paper's size with
    // no margins of their own, so "none" keeps them as they are, "fit" shrinks
    // them into the area the printer can reach, and "default" hands the edges
    // to the printer driver.
    const marginType = job?.marginType === 'fit' ? 'printableArea' : job?.marginType === 'default' ? 'default' : 'none';
    const duplexMode = job?.duplexMode === 'long' ? 'longEdge' : job?.duplexMode === 'short' ? 'shortEdge' : job?.duplexMode === 'simplex' ? 'simplex' : undefined;
    const options: Electron.WebContentsPrintOptions = {
      printBackground: true,
      // straight to the printer: the window that asked for the job is the one
      // that chose the printer and the settings, so a second dialog from
      // Windows would only ask the same questions again
      silent: true,
      margins: { marginType },
      // the printer chosen in the window, and how many copies of each page,
      // whole pages together (collated) or all of page 1 then all of page 2
      ...(job?.deviceName ? { deviceName: String(job.deviceName) } : {}),
      ...(copies > 1 ? { copies, ...(job?.collate === false ? { collate: false } : { collate: true }) } : {}),
      ...(duplexMode ? { duplexMode } : {}),
      // a wide sheet is given as upright paper turned sideways, as printers expect
      ...(width && height ? { pageSize: { width: Math.min(width, height), height: Math.max(width, height) }, landscape: width > height } : {}),
    };
    // A fake printer that refuses the job, so the window's own answer to a
    // printer that did not print can be driven without a printer: the reason is
    // whatever the variable holds.
    const fakeFailure = !app.isPackaged ? String(process.env.INKLEAF_FAKE_PRINTER_FAIL ?? '').trim() : '';
    if (fakeFailure) {
      resolve({ ok: false, reason: fakeFailure });
      return;
    }
    const fake = fakePrinterFile();
    if (fake) {
      // what reached the printer, page by page: the sheets the window drew are
      // what would come out, so their count is part of the job
      void event.sender.executeJavaScript("[...document.querySelectorAll('#print-root img')].map((i) => i.dataset.pages || '')")
        .catch(() => [])
        .then((sheets: string[]) => {
          try {
            appendFileSync(fake, `${JSON.stringify({ ...options, sheets: sheets.length, pages: sheets, at: new Date().toISOString() })}\n`);
          } catch (err) {
            logCaught('main.ts fakePrinter', err);
          }
          resolve({ ok: true });
        });
      return;
    }
    try {
      event.sender.print(options, (ok, reason) => resolve({ ok, reason }));
    } catch (err) {
      // the call itself can refuse - no such printer, no driver for it - and
      // that refusal is the reason the job did not print
      logCaught('main.ts print', err);
      resolve({ ok: false, reason: err instanceof Error ? err.message : String(err) });
    }
  }));

  // Print to file: the same pages, the same paper and the same layout, written
  // to a PDF instead of sent to a printer. The window repeats the pages for
  // each copy, because a PDF has no copies of its own.
  ipcMain.handle('print:to-file', async (event, job?: PrintJob) => {
    const ctx = contextFor(event.sender);
    const width = paperMm(job?.widthMm);
    const height = paperMm(job?.heightMm);
    const base = safeFileName(String(job?.name ?? '')).replace(/\.pdf$/i, '') || t('Document');
    // a test that drives this end to end cannot answer a native save dialog;
    // unpackaged builds may name a folder to write into instead
    const auto = !app.isPackaged ? process.env.INKLEAF_PRINT_TO : undefined;
    let target: string;
    if (auto) {
      target = path.join(auto, `${base}.pdf`);
    } else {
      const suggested = path.join(openFolder() ?? app.getPath('documents'), `${base} (printed).pdf`);
      const picked = await dialog.showSaveDialog(ctx.win, {
        title: t('Print to file'),
        defaultPath: suggested,
        filters: [{ name: t('PDF document'), extensions: ['pdf'] }],
      });
      if (picked.canceled || !picked.filePath) return { ok: false, reason: 'cancelled' };
      target = picked.filePath.toLowerCase().endsWith('.pdf') ? picked.filePath : `${picked.filePath}.pdf`;
    }
    // The folder is made before a page is printed: a destination that cannot be
    // written to is said now, with the reason, instead of after the whole job
    // has been drawn and then thrown away.
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
    } catch (err) {
      logCaught('main.ts printToFile folder', err);
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
    try {
      const data = await event.sender.printToPDF({
        printBackground: true,
        // no unprintable edge on paper that is not going to a printer
        margins: { top: 0, right: 0, bottom: 0, left: 0 },
        // the sheet the window laid the pages out on, in inches as this asks
        ...(width && height
          ? { pageSize: { width: Math.min(width, height) / 25400, height: Math.max(width, height) / 25400 }, landscape: width > height }
          : {}),
        // the window's own @page rule is the paper it drew on
        preferCSSPageSize: true,
      });
      await fs.writeFile(target, data);
      return { ok: true, path: target };
    } catch (err) {
      logCaught('main.ts printToFile', err);
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  });

  // --- auto-save safety nets ---------------------------------------------------
  // Backups: the first time a file is auto-saved over in a session, the
  // original is copied here, so trying something out never costs the file.
  ipcMain.handle('backup:original', async (event, target: string) => {
    const ctx = contextFor(event.sender);
    const resolved = path.resolve(String(target));
    if (!ctx.allowedPaths.has(resolved) || backedUp.has(resolved) || !existsSync(resolved)) return;
    backedUp.add(resolved);
    const dir = backupsDir();
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    await fs.copyFile(resolved, path.join(dir, `${path.basename(resolved, '.pdf')} (${stamp}).pdf`));
    await pruneBackups(dir);
  });
  ipcMain.on('backup:open', async () => {
    await fs.mkdir(backupsDir(), { recursive: true });
    void shell.openPath(backupsDir());
  });

  // Diagnostic: the renderer's input events, for a machine where a drag does
  // nothing. One file in the user data folder, rotated once at 256 KB, so it
  // can be left on. Nothing is written unless the renderer asks for it.
  ipcMain.on('gesture:log', (_event, text: string) => {
    logDebug(String(text ?? ''));
  });

  // Diagnostic: where that file is. Asking for it from the Help menu is how
  // someone finds it without a console, so it is created and shown here.
  ipcMain.handle('gesture:file', async () => {
    const file = path.join(app.getPath('userData'), 'gesture.log');
    await fs.mkdir(app.getPath('userData'), { recursive: true }).catch(() => undefined);
    await fs.appendFile(file, '').catch(() => undefined);
    shell.showItemInFolder(file);
    return file;
  });

  // Recovery: copies of unsaved work, written every minute or so, deleted
  // once the work is saved or the tab is closed. Anything left at start-up
  // means the app didn't close normally.
  ipcMain.handle('recovery:write', async (_event, id: string, name: string, filePath: string | null, data: Uint8Array) => {
    const safe = recoveryId(id);
    if (!safe) return;
    const dir = recoveryDir();
    await fs.mkdir(dir, { recursive: true });
    await writeFileSafely(path.join(dir, `${safe}.pdf`), data);
    await fs.writeFile(path.join(dir, `${safe}.json`), JSON.stringify({ id: safe, name: String(name), path: filePath ? String(filePath) : null, savedAt: Date.now() }));
  });
  ipcMain.on('recovery:clear', (_event, id: string) => {
    const safe = recoveryId(id);
    if (!safe) return;
    for (const ext of ['.pdf', '.json']) fs.rm(path.join(recoveryDir(), `${safe}${ext}`), { force: true }).catch(() => {});
  });
  ipcMain.handle('recovery:list', async () => {
    // only once per run: files written by this session aren't "left behind"
    if (recoveryListed) return [];
    recoveryListed = true;
    try {
      const names = (await fs.readdir(recoveryDir())).filter((n) => n.endsWith('.json'));
      const list = await Promise.all(names.map(async (n) => {
        try {
          return JSON.parse(await fs.readFile(path.join(recoveryDir(), n), 'utf8'));
        } catch {
          return null;
        }
      }));
      return list.filter((r) => r && existsSync(path.join(recoveryDir(), `${r.id}.pdf`)));
    } catch (err) {
      logCaught('main.ts listRecoveries', err);
      return [];
    }
  });
  ipcMain.handle('recovery:read', async (_event, id: string) => {
    const safe = recoveryId(id);
    if (!safe) throw new Error(t('Unknown recovered file'));
    const data = await readBytes(path.join(recoveryDir(), `${safe}.pdf`));
    return data;
  });

  ipcMain.on('update:check', () => checkForUpdates(true));
  ipcMain.on('update:download', () => downloadUpdate());
  ipcMain.on('update:dismiss', () => dismissUpdate());
  ipcMain.handle('update:state', () => updatesState());
  ipcMain.on('update:install', () => installUpdate());

  ipcMain.on('file:show-in-folder', (event, target: string) => {
    const ctx = contextFor(event.sender);
    const resolved = path.resolve(String(target));
    // A window may point at the files it has open and the ones in its recent
    // list, and nothing else. Taking any path that happens to exist let a page
    // inside the app ask whether a file is there, and open a window on it.
    if (ctx.allowedPaths.has(resolved) || recentList().some((r) => path.resolve(r.path) === resolved)) {
      shell.showItemInFolder(resolved);
    }
  });

  ipcMain.on('window:document-state', (event, state: { title: string; dirty: boolean; path: string | null; dirtyCount?: number; dirtyName?: string }) => {
    const ctx = contextFor(event.sender);
    ctx.dirtyCount = state.dirtyCount ?? (state.dirty ? 1 : 0);
    ctx.dirtyName = state.dirtyName ?? '';
    ctx.dirty = ctx.dirtyCount > 0;
    ctx.hasDocument = !!state.title;
    ctx.title = state.title || 'InkLeaf PDF';
    ctx.win.setTitle(state.title ? `${state.title}${state.dirty ? ' •' : ''} — InkLeaf PDF` : 'InkLeaf PDF');
    ctx.win.setDocumentEdited(!!state.dirty);
    if (process.platform === 'darwin') ctx.win.setRepresentedFilename(state.path ?? '');
  });

  ipcMain.handle('recent:list', () => recentList().filter((r) => existsSync(r.path)));
  ipcMain.handle('recent:open', async (event, filePath: string) => {
    const ctx = contextFor(event.sender);
    const known = recentList().some((r) => r.path === filePath);
    if (!known) throw new Error(t('That file isn’t in your recent list.'));
    const file = await readPdf(filePath, ctx);
    ctx.allowedPaths.add(file.path!);
    return file;
  });
  ipcMain.on('recent:thumb', (_event, filePath: string, thumb: string) => {
    if (typeof thumb !== 'string' || !thumb.startsWith('data:image/') || thumb.length > 200_000) return;
    const list = recentList();
    const entry = list.find((r) => r.path === filePath);
    if (!entry) return;
    entry.thumb = thumb;
    writeJson(recentFile(), list);
  });
  ipcMain.handle('recent:forget', (_event, filePath: string) => {
    writeJson(recentFile(), recentList().filter((r) => r.path !== filePath));
  });

  // the renderer needs its words before any of its code runs, hence sync
  ipcMain.on('i18n:catalog', (event) => {
    event.returnValue = catalog();
  });
  ipcMain.handle('i18n:choice', () => readJson<{ language?: string }>(settingsFile(), {}).language ?? 'system');
  ipcMain.handle('i18n:set', (_event, choice: unknown) => {
    if (typeof choice !== 'string' || !/^(system|[a-z]{2}(-[A-Z]{2})?)$/.test(choice)) return false;
    settingsWrite({ ...readJson(settingsFile(), {}), language: choice });
    // a clean restart, so every window and the menu switch together; the
    // usual "save your changes?" questions still come first
    app.relaunch();
    app.quit();
    return true;
  });
  // "Make Inkleaf my default PDF app": whether it is, and whether the start
  // screen should still offer it (not once someone has said "Not now")
  ipcMain.handle('default-app:state', async () => {
    const state = await defaultAppState();
    // just made the default: make sure File Explorer can still preview PDFs, without waiting for a restart
    if (state === 'default') void keepPdfPreviews().catch((err) => { logCaught('main.ts keepPdfPreviews', err); });
    return { state, dismissed: !!readJson<{ defaultAppDismissed?: boolean }>(settingsFile(), {}).defaultAppDismissed };
  });
  ipcMain.handle('default-app:make', () => makeDefaultApp());
  // PDFs locked to this computer (shared/lock.ts)
  ipcMain.handle('lock:receive-code', () => receiveCode());
  // files sent with a pickup code (already encrypted by the window)
  ipcMain.handle('pickup:send', (event, id: unknown, check: unknown, data: unknown) => {
    if (typeof id !== 'string' || typeof check !== 'string' || !(data instanceof Uint8Array)) throw new Error(t('Nothing to send.'));
    const sender = event.sender;
    return startSending(id, check, data, (e) => { if (!sender.isDestroyed()) sender.send('pickup:event', e); });
  });
  ipcMain.on('pickup:stop', (_event, id: unknown) => stopSending(String(id)));
  ipcMain.handle('pickup:fetch', (_event, id: unknown, check: unknown, nearby: unknown) =>
    fetchPickup(String(id), String(check), Array.isArray(nearby) ? nearby.map(String) : []));
  ipcMain.handle('pickup:forget', (_event, id: unknown, token: unknown) => forgetPickup(String(id), String(token)));
  ipcMain.handle('lock:open', (_event, data: unknown) => {
    if (!(data instanceof Uint8Array)) throw new Error(t('That isn’t a locked PDF.'));
    return openForThisDevice(data);
  });
  ipcMain.on('default-app:dismiss', () => {
    settingsWrite({ ...readJson(settingsFile(), {}), defaultAppDismissed: true });
  });
  ipcMain.handle('theme:get', () => readJson<{ theme?: ThemeSetting }>(settingsFile(), {}).theme ?? 'system');
  ipcMain.on('theme:set', (_event, theme: ThemeSetting) => {
    if (!['system', 'light', 'dark'].includes(theme)) return;
    settingsWrite({ ...readJson(settingsFile(), {}), theme });
    applyTheme(theme);
  });
  ipcMain.on('window:command', (event, command: WindowCommand) => {
    runWindowCommand(command, contextFor(event.sender).win);
  });

  ipcMain.on('app:open-external', (_event, url: string) => {
    const link = String(url);
    // InkLeaf's own review page in the Store app (Store version), and a new
    // email in the person's email app (a share, or a form's "email this form"
    // button they agreed to): only ever a draft, which they send themselves
    const review = storeVersion() && /^ms-windows-store:\/\/review\/\?ProductId=[A-Z0-9]{12}$/.test(link);
    const email = link.length < 2000 && /^mailto:[A-Za-z0-9._%+@,-]*\?subject=[^&\s"<>]*&body=[^&\s"<>]*$/i.test(link);
    if (review || email) {
      void shell.openExternal(link);
      return;
    }
    // anything else is a link in a PDF: a web page or a new email, nothing
    // else, however the document phrases it (safe-link.ts)
    const safe = safeLink(link);
    if (safe) void shell.openExternal(safe);
  });

  // A picture on the system clipboard, for pasting onto a page: a copied
  // picture or screenshot, or a picture file copied in File Explorer, Finder
  // or a Linux file manager. Only picture files are read, and only on paste.
  ipcMain.handle('clipboard:picture', async () => {
    const items = await clipboard.read().catch(() => []);
    // a copied picture or screenshot
    for (const item of items) {
      const type = item.types.find((ty) => /^image\/(png|jpeg|webp|gif|bmp)$/.test(ty));
      if (!type) continue;
      try {
        const blob = await item.getType(type) as Blob;
        return { name: 'pasted', type, data: new Uint8Array(await blob.arrayBuffer()) };
      } catch {
        // not readable after all: try the next
      }
    }
    // a picture file copied in the file manager
    for (const file of await copiedFiles(items)) {
      const type = PICTURE_TYPES[path.extname(file).toLowerCase()];
      if (!type) continue;
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > 60 * 1024 * 1024) continue;
        if (type === 'image/bmp') {
          // not every part of Chromium draws BMP: Electron turns it into a PNG
          const bmp = nativeImage.createFromPath(file);
          if (!bmp.isEmpty()) return { name: path.basename(file), type: 'image/png', data: new Uint8Array(bmp.toPNG()) };
          continue;
        }
        return { name: path.basename(file), type, data: await readBytes(file) };
      } catch {
        // gone or unreadable: try the next one
      }
    }
    return null;
  });
  // Snapshot: a piece of a page, as a picture, on the system clipboard. The
  // renderer sends PNG bytes; nothing but a picture can arrive this way, and a
  // buffer that isn't one is refused instead of emptying what was there.
  ipcMain.handle('clipboard:image', async (_event, data: unknown) => {
    if (!(data instanceof Uint8Array) || !data.byteLength || data.byteLength > 40 * 1024 * 1024) return false;
    const image = nativeImage.createFromBuffer(Buffer.from(data));
    if (image.isEmpty()) return null;
    // this Electron's clipboard takes items by MIME type rather than a { image }
    // record, and write() is a promise: the size comes back only after the
    // picture is really on the clipboard, so the window can say what it copied
    await clipboard.write([new ElectronClipboardItem({ 'image/png': new Blob([Buffer.from(data)], { type: 'image/png' }) })]);
    return image.getSize();
  });

  // copying a mark inside InkLeaf: an older picture on the clipboard
  // shouldn't be what Ctrl+V pastes next
  ipcMain.on('clipboard:forget-picture', async () => {
    const items = await clipboard.read().catch(() => []);
    const picture = items.some((item) => item.types.some((ty) => ty.startsWith('image/')));
    if (picture || (await copiedFiles(items)).some((f) => PICTURE_TYPES[path.extname(f).toLowerCase()])) clipboard.clear();
  });

  ipcMain.on('edit:native', (event, command: string) => {
    const wc = event.sender;
    if (command === 'undo') wc.undo();
    else if (command === 'redo') wc.redo();
    else if (command === 'copy') wc.copy();
    else if (command === 'cut') wc.cut();
    else if (command === 'paste') wc.paste();
    else if (command === 'selectAll') wc.selectAll();
  });

  // keys you've changed, for the Mac's menu bar (elsewhere there's no menu bar)
  ipcMain.on('menu:shortcuts', (_event, keys: unknown) => {
    if (process.platform !== 'darwin' || !keys || typeof keys !== 'object') return;
    const clean: Record<string, string | null> = {};
    for (const [command, key] of Object.entries(keys as Record<string, unknown>)) {
      if (typeof command !== 'string' || command.length > 40) continue;
      if (key === null || (typeof key === 'string' && key.length < 40 && /^[\w+=\-,./\\;'`[\]]+$/.test(key))) clean[command] = key as string | null;
    }
    buildMenu((command, win) => runWindowCommand(command, win), clean);
  });

  ipcMain.on('window:ready', (event) => {
    const ctx = contextFor(event.sender);
    ctx.ready = true;
    for (const file of ctx.pendingFiles.splice(0)) ctx.win.webContents.send('open-file', file);
    for (const request of ctx.pendingJobs.splice(0)) ctx.win.webContents.send('shell-job', request);
    for (const request of ctx.pendingCombines.splice(0)) ctx.win.webContents.send('combine-files', request);
    for (const command of ctx.pendingMenu.splice(0)) ctx.win.webContents.send('menu', command);
    for (const notice of ctx.pendingNotices.splice(0)) ctx.win.webContents.send('app:notice', notice);
  });

  // which files each window has open, so they can come back next time
  ipcMain.on('session:report', (event, state: unknown) => {
    const ctx = windows.get(event.sender.id);
    if (!ctx || !state || typeof state !== 'object') return;
    const s = state as SessionState;
    const tabs = Array.isArray(s.tabs)
      ? s.tabs.filter((tab) => typeof tab?.path === 'string' && ctx.allowedPaths.has(tab.path)).map((tab) => ({ path: tab.path, page: placeIn(tab.page) }))
      : [];
    sessions.set(event.sender.id, { tabs, active: typeof s.active === 'string' ? s.active : null });
    saveSession();
  });

  ipcMain.handle('desktop:get', () => desktopState());
  ipcMain.handle('desktop:set', (_event, change: Partial<DesktopSettings>) => applyDesktopSettings(change ?? {}));

  ipcMain.on('window:close-answer', (event, answer: 'save' | 'dont-save' | 'cancel') => {
    const ctx = contextFor(event.sender);
    if (answer === 'dont-save') {
      ctx.closeConfirmed = true;
      ctx.win.close();
    } else if (answer === 'save') {
      ctx.win.webContents.send('save-before-close');
    }
  });

  ipcMain.on('window:save-before-close-done', (event, saved: boolean) => {
    const ctx = contextFor(event.sender);
    if (saved) {
      ctx.closeConfirmed = true;
      ctx.win.close();
    }
  });
}

// --- app lifecycle ---------------------------------------------------------

const openQueue: string[] = [];

// macOS delivers double-clicked files through this event, possibly before ready
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (app.isReady()) void openFromSystem(filePath);
  else openQueue.push(filePath);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    void handleLaunch(parseLaunch(argv, argStart()), false);
  });

  void app.whenReady().then(async () => {
    useLogDirectory(app.getPath('userData'));
    mainMark('ready');
    setNoticeSink(setNotice);
    // tests on a Linux box without a keychain still need to store AI keys
    if (!app.isPackaged && process.env.INKLEAF_TEST_PLAIN_KEYS && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true);
    protocol.handle('app', serveAppFile);
    // the installer's shortcuts carry this id; Windows needs it to show Inkleaf's notifications
    if (process.platform === 'win32' && !process.windowsStore) app.setAppUserModelId('io.github.priyanshdas.inkleaf');
    // File Explorer's preview pane for PDFs, which needs a nudge once Inkleaf is the default.
    // It runs a handful of small programs, so it waits until the window is up.
    setTimeout(() => void keepPdfPreviews().catch((err) => { logCaught('main.ts keepPdfPreviews', err); }), 8000);
    // Our own pages may list the fonts installed on this computer (for the
    // font picker); nothing else gets a browser permission.
    // camera only, for Scan to PDF; it asks the system the first time
    const allowed = new Set(['local-fonts', 'clipboard-sanitized-write', 'media']);
    const ours = (url: string) => url.startsWith('app://');
    session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
      const audio = permission === 'media' && (details as { mediaTypes?: string[] }).mediaTypes?.includes('audio');
      done(allowed.has(permission) && !audio && ours(wc.getURL()));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => allowed.has(permission) && ours(origin || wc?.getURL() || ''));
    mainMark('session');
    applyTheme(readJson<{ theme?: ThemeSetting }>(settingsFile(), {}).theme ?? 'system');
    loadLocale(readJson<{ language?: string }>(settingsFile(), {}).language);
    mainMark('locale');
    nativeTheme.on('updated', () => applyTheme(nativeTheme.themeSource as ThemeSetting));
    registerIpc();
    buildMenu((command, win) => runWindowCommand(command, win));
    mainMark('ipc');

    startLink({
      onEvent: (event) => {
        for (const ctx of windows.values()) if (!ctx.win.isDestroyed()) ctx.win.webContents.send('link:event', event);
      },
      onFile: (file) => openFromPhone({ path: null, name: file.name, data: file.data }),
    });

    startUpdates((state) => {
      for (const ctx of windows.values()) if (!ctx.win.isDestroyed()) ctx.win.webContents.send('update', state);
    });

    startDesktop({
      read: () => readJson<Record<string, unknown>>(settingsFile(), {}),
      write: (values) => settingsWrite({ ...readJson(settingsFile(), {}), ...values }),
      show: () => void showSomeWindow(),
      openDialog: () => void handleLaunch({ hidden: false, newWindow: false, openDialog: true, intent: 'open', files: [] }, false),
      newWindow: () => createWindow(),
      openFiles: (paths) => paths.forEach((p) => void openFromSystem(p)),
      recent: () => recentList().filter((r) => existsSync(r.path)),
      windowCount: () => windows.size,
    });

    mainMark('starts');
    const launch = parseLaunch(process.argv, argStart());
    launch.files.unshift(...openQueue.splice(0));
    await handleLaunch(launch, true);
    if (desktopSettings().keepInTray) refreshTray();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void showSomeWindow();
    });
  });

  app.on('before-quit', () => {
    quitting = true;
  });

  app.on('window-all-closed', () => {
    // in the tray: PDFs opened later open straight away
    if (process.platform !== 'darwin' && !keepsRunning()) app.quit();
  });
  // let llama.cpp release the model before the process ends
  app.on('will-quit', () => void shutdownLocalAi());
}
