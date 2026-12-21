// SPDX-License-Identifier: GPL-3.0-or-later
// The parts of file conversion that need the main process:
//
// - LibreOffice. If it's installed, Word, Excel and PowerPoint files (and
//   their OpenDocument cousins) are converted with it, which keeps their
//   layout exactly. It runs headless with its own throwaway profile, so it
//   never disturbs a LibreOffice window the user has open.
// - HTML to PDF. The renderer turns documents into HTML when LibreOffice
//   isn't available; this prints that HTML to a PDF in a hidden window that
//   can't run scripts or reach the network.

import { t } from '../shared/i18n';
import { lookup } from 'node:dns/promises';
import { app, BrowserWindow, session } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { logCaught } from './debug-log';

/** Formats LibreOffice can turn into a PDF. */
export const OFFICE_FORMATS = ['doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp'];

let officePath: string | null | undefined;

function onPath(name: string): string | null {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of process.platform === 'win32' ? ['.exe', ''] : ['']) {
      const candidate = path.join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Where LibreOffice's command-line program is, or null if it isn't installed. */
export function findOffice(): string | null {
  if (officePath !== undefined) return officePath;
  // lets the tests try the built-in converters on a machine that has it
  if (!app.isPackaged && process.env.INKLEAF_NO_OFFICE) return (officePath = null);
  const candidates = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)']
        .filter(Boolean).map((dir) => path.join(dir!, 'LibreOffice', 'program', 'soffice.exe'))
    : process.platform === 'darwin'
      ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice', path.join(os.homedir(), 'Applications/LibreOffice.app/Contents/MacOS/soffice')]
      : ['/usr/bin/soffice', '/usr/bin/libreoffice', '/usr/lib/libreoffice/program/soffice', '/opt/libreoffice/program/soffice', '/snap/bin/libreoffice'];
  officePath = candidates.find((c) => existsSync(c)) ?? onPath('soffice') ?? onPath('libreoffice') ?? null;
  return officePath;
}

function run(file: string, args: string[], timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) reject(new Error((err as NodeJS.ErrnoException).code === 'ETIMEDOUT' || err.killed ? t('LibreOffice took too long.') : (stderr || err.message).trim()));
      else resolve();
    });
  });
}

/** Converts an office document to PDF with LibreOffice. */
export async function officeToPdf(name: string, data: Uint8Array): Promise<Uint8Array> {
  const soffice = findOffice();
  if (!soffice) throw new Error(t('LibreOffice isn’t installed.'));
  const ext = path.extname(name).toLowerCase().slice(1);
  if (!OFFICE_FORMATS.includes(ext)) throw new Error(t('.{ext} files can’t be converted with LibreOffice.', { ext }));
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'inkleaf-convert-'));
  try {
    // a plain file name: LibreOffice and some shells dislike unusual characters
    const input = path.join(work, `document.${ext}`);
    await fs.writeFile(input, data);
    const profile = pathToFileURL(path.join(app.getPath('userData'), 'LibreOfficeProfile')).href;
    await run(soffice, [
      `-env:UserInstallation=${profile}`,
      '--headless', '--norestore', '--nolockcheck', '--nodefault', '--nologo',
      '--convert-to', 'pdf', '--outdir', work, input,
    ], 180_000);
    const output = path.join(work, 'document.pdf');
    if (!existsSync(output)) throw new Error(t('LibreOffice didn’t produce a PDF. The file may be damaged or password-protected.'));
    return new Uint8Array(await fs.readFile(output));
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

export interface HtmlPage {
  /** Page size in inches; A4 when missing. */
  width?: number;
  height?: number;
  landscape?: boolean;
  /** Margins in inches; about 2 cm when missing. */
  margin?: number;
}

/**
 * Prints HTML to a PDF. The page can only show what's inside it: scripts are
 * off and every request other than the page itself and inline data is
 * refused, so a converted document can't phone home.
 */
export async function htmlToPdf(html: string, page: HtmlPage = {}): Promise<Uint8Array> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'inkleaf-html-'));
  const file = path.join(work, 'page.html');
  await fs.writeFile(file, html, 'utf8');
  const target = pathToFileURL(file).href;
  const ses = session.fromPartition('inkleaf-convert');
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !(details.url === target || details.url.startsWith('data:')) }));
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { javascript: false, sandbox: true, session: ses, images: true, spellcheck: false },
  });
  try {
    await win.loadURL(target);
    const margin = page.margin ?? 0.8;
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      landscape: !!page.landscape,
      pageSize: page.width && page.height ? { width: page.width, height: page.height } : 'A4',
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      preferCSSPageSize: true,
    });
    return new Uint8Array(pdf);
  } finally {
    win.destroy();
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Whether an address belongs to this computer or its own network: loopback,
 * link-local, the private ranges, and the names that resolve there. Printing
 * a web page has no business reading the router's admin page or a service
 * listening on localhost, so those addresses are refused before anything
 * loads.
 */
export function isLocalOrPrivate(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    // carrier-grade NAT, and everything from multicast up
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (host === '::1' || host === '::') return true;
  // IPv4 written the long way, and IPv6 unique-local and link-local
  if (host.startsWith('::ffff:')) return isLocalOrPrivate(host.slice('::ffff:'.length));
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true;
  return false;
}

/**
 * Whether the name resolves to somewhere on this computer or its own network.
 * A public name can point at 127.0.0.1 or at the router, so the address the
 * browser would actually connect to has to be looked at, not just the name.
 */
export async function resolvesLocal(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isLocalOrPrivate(host)) return true;
  try {
    const addresses = await lookup(host, { all: true, verbatim: true });
    return addresses.some((a) => isLocalOrPrivate(a.address));
  } catch {
    // a name that does not resolve reaches nothing: the load itself will say so
    return false;
  }
}

/**
 * Prints a web page from the internet to a PDF. It loads in its own private
 * session (no cookies or logins from anywhere else), with scripts on so
 * modern pages render, but it can't open windows or navigate away from
 * ordinary web addresses.
 */
export async function urlToPdf(address: string, page: HtmlPage = {}): Promise<{ pdf: Uint8Array; title: string }> {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`);
  } catch {
    throw new Error(t('That doesn’t look like a web address.'));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(t('Only web addresses (http or https) can be printed.'));
  if (await resolvesLocal(url.hostname)) throw new Error(t('That address is on this computer or your own network. Printing a web page is for pages on the internet.'));

  const ses = session.fromPartition(`inkleaf-web-${Date.now()}`);
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 1600,
    webPreferences: { javascript: true, sandbox: true, session: ses, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Every hop is checked the same way as the address he typed: a page that
  // redirects to 127.0.0.1 or to a name that resolves there is refused, and
  // the hop is only followed once its address is known to be on the internet.
  const verified = new Set([url.hostname]);
  const onHop = (event: Electron.Event, next: string) => {
    let target: URL;
    try {
      target = new URL(next);
    } catch {
      event.preventDefault();
      return;
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      event.preventDefault();
      return;
    }
    if (verified.has(target.hostname)) return;
    event.preventDefault();
    void resolvesLocal(target.hostname).then((local) => {
      if (local || win.isDestroyed()) return;
      verified.add(target.hostname);
      void win.loadURL(next).catch((err) => { logCaught('convert.ts loadUrl', err); return undefined; });
    });
  };
  win.webContents.on('will-navigate', onHop);
  win.webContents.on('will-redirect', onHop);
  try {
    await Promise.race([
      win.loadURL(url.href),
      new Promise((_, reject) => setTimeout(() => reject(new Error(t('The page took too long to load.'))), 45_000)),
    ]);
    // give late pictures and fonts a moment
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const margin = page.margin ?? 0.4;
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      landscape: !!page.landscape,
      pageSize: 'A4',
      margins: { top: margin, bottom: margin, left: margin, right: margin },
    });
    return { pdf: new Uint8Array(pdf), title: win.webContents.getTitle() || url.hostname };
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    if (/ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION/i.test(message)) throw new Error(t('Couldn’t reach that page. Check the address and your internet connection.'), { cause: err });
    throw err;
  } finally {
    win.destroy();
    await ses.clearStorageData().catch(() => {});
  }
}
