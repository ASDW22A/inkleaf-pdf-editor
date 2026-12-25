// SPDX-License-Identifier: GPL-3.0-or-later
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { InkleafApi, MenuCommand, OpenedFile, PickupEvent } from '../shared/api';
import type { LocalAiEvent } from '../shared/local-models';
import { DESKTOP_UNSUPPORTED } from '../shared/platform';

const api: InkleafApi = {
  info: () => ipcRenderer.invoke('app:info'),
  // a desktop notification, for a background save that could not write
  notify: (title: string, body: string) => ipcRenderer.invoke('app:notify', title, body),
  gestureLogFile: () => ipcRenderer.invoke('gesture:file'),
  agreeToTerms: () => ipcRenderer.invoke('app:agree-terms'),
  packStatus: () => ipcRenderer.invoke('packs:status'),
  ensurePacks: (names: string[]) => ipcRenderer.invoke('packs:ensure', names),
  removePacks: (prefix: string) => ipcRenderer.invoke('packs:remove', prefix),
  onPackProgress: (fn: (p: { received: number; total: number }) => void) => {
    ipcRenderer.on('packs:progress', (_e, p) => fn(p));
  },
  openDialog: () => ipcRenderer.invoke('file:open-dialog'),
  openPath: (path) => ipcRenderer.invoke('file:open-path', path),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  pickPdfs: (title?: string) => ipcRenderer.invoke('file:pick-pdfs', title),
  pickCombine: () => ipcRenderer.invoke('file:pick-combine'),
  pickFiles: (title?: string) => ipcRenderer.invoke('file:pick-files', title),
  pickFolder: () => ipcRenderer.invoke('folder:list'),
  // a hold between a save's snapshot and its write, for tests only: absent from
  // a packaged build, because the main process registers no such channel there
  ...(process.env.INKLEAF_PACKAGED ? {} : {
    devSaveHoldArm: () => ipcRenderer.invoke('dev:save-hold-arm'),
    devSaveHold: () => ipcRenderer.invoke('dev:save-hold'),
    devSaveRelease: () => ipcRenderer.invoke('dev:save-release'),
  }),
  listMacros: () => ipcRenderer.invoke('macros:list'),
  readMacro: (file: string) => ipcRenderer.invoke('macros:read', file),
  writeMacro: (file: string, json: string) => ipcRenderer.invoke('macros:write', file, json),
  deleteMacro: (file: string) => ipcRenderer.invoke('macros:delete', file),
  pickMacroFolder: () => ipcRenderer.invoke('macros:pick-folder'),
  writeMacroOutput: (dir: string, name: string, data: Uint8Array, inputs: string[]) =>
    ipcRenderer.invoke('macros:write-output', dir, name, data, inputs),
  scanFolder: (folder: string) => ipcRenderer.invoke('folder:scan', folder),
  readSearchIndex: (folder: string) => ipcRenderer.invoke('search:index-read', folder),
  writeSearchIndex: (folder: string, json: string) => ipcRenderer.invoke('search:index-write', folder, json),
  save: (path, data, overwrite) => ipcRenderer.invoke('file:save', path, data, !!overwrite),
  saveAs: (data, suggestedName) => ipcRenderer.invoke('file:save-as', data, suggestedName),
  saveMany: (files) => ipcRenderer.invoke('file:save-many', files),
  saveCopy: (data, suggestedName, kind, beside, guard) => ipcRenderer.invoke('file:save-copy', data, suggestedName, kind, beside, guard),
  pickImages: () => ipcRenderer.invoke('file:pick-images'),
  pickConvertible: () => ipcRenderer.invoke('file:pick-convertible'),
  pickFormData: () => ipcRenderer.invoke('file:pick-form-data'),
  pickCertificate: () => ipcRenderer.invoke('file:pick-certificate'),
  trustedRoots: () => ipcRenderer.invoke('sign:trusted-roots'),
  officeAvailable: () => ipcRenderer.invoke('convert:office-available'),
  officeToPdf: (name, data) => ipcRenderer.invoke('convert:office', name, data),
  htmlToPdf: (html, page) => ipcRenderer.invoke('convert:html', html, page),
  urlToPdf: (address) => ipcRenderer.invoke('convert:url', address),
  aiStatus: () => ipcRenderer.invoke('ai:status'),
  aiSave: (config) => ipcRenderer.invoke('ai:save', config),
  aiModels: (config) => ipcRenderer.invoke('ai:models', config),
  aiRemoveKey: (provider) => ipcRenderer.invoke('ai:remove-key', provider),
  aiAsk: async (request, onChunk) => {
    if (!onChunk) return ipcRenderer.invoke('ai:ask', request);
    const id = Math.random().toString(36).slice(2);
    const listener = (_event: Electron.IpcRendererEvent, streamId: string, text: string) => {
      if (streamId === id) onChunk(text);
    };
    ipcRenderer.on('ai:chunk', listener);
    try {
      return await ipcRenderer.invoke('ai:ask', request, id);
    } finally {
      ipcRenderer.removeListener('ai:chunk', listener);
    }
  },
  aiStop: () => ipcRenderer.invoke('ai:stop'),
  localAiDownload: (id) => ipcRenderer.invoke('local-ai:download', id),
  localAiCancelDownload: () => ipcRenderer.invoke('local-ai:cancel-download'),
  localAiRemove: (id) => ipcRenderer.invoke('local-ai:remove', id),
  listScanners: () => ipcRenderer.invoke('scan:list'),
  scanPages: (id, options) => ipcRenderer.invoke('scan:pages', id, options),
  onLocalAiEvent: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, e: LocalAiEvent) => handler(e);
    ipcRenderer.on('local-ai:event', listener);
    return () => ipcRenderer.removeListener('local-ai:event', listener);
  },
  print: (job?: { widthMm?: number; heightMm?: number; deviceName?: string; copies?: number; collate?: boolean; marginType?: 'default' | 'fit' | 'none'; duplexMode?: 'simplex' | 'long' | 'short' }) => ipcRenderer.invoke('window:print', job),
  printToFile: (job?: { widthMm?: number; heightMm?: number; copies?: number; name?: string; marginType?: 'default' | 'fit' | 'none'; duplexMode?: 'simplex' | 'long' | 'short' }) => ipcRenderer.invoke('print:to-file', job),
  printers: () => ipcRenderer.invoke('print:printers'),
  copyPages: (data: Uint8Array, count: number, after: number) => ipcRenderer.invoke('pages:copy', data, count, after),
  pageClipboard: () => ipcRenderer.invoke('pages:clipboard'),
  pastePages: () => ipcRenderer.invoke('pages:paste'),
  printerSettings: (name: string) => ipcRenderer.invoke('print:settings', name),
  savePrinterSettings: (name: string, settings: unknown) => ipcRenderer.invoke('print:settings:save', name, settings),
  printerProperties: (name: string) => ipcRenderer.invoke('print:properties', name),
  printerPreferences: (name: string) => ipcRenderer.invoke('print:preferences', name),
  backupOriginal: (path) => ipcRenderer.invoke('backup:original', path),
  openBackups: () => ipcRenderer.send('backup:open'),
  writeRecovery: (id, name, path, data) => ipcRenderer.invoke('recovery:write', id, name, path, data),
  gestureLog: (lines) => ipcRenderer.send('gesture:log', lines),
  clearRecovery: (id) => ipcRenderer.send('recovery:clear', id),
  recoveries: () => ipcRenderer.invoke('recovery:list'),
  readRecovery: (id) => ipcRenderer.invoke('recovery:read', id),
  onNotice: (handler) => {
    ipcRenderer.on('app:notice', (_event, notice: { message: string; kind?: 'info' | 'error' }) => handler(notice));
  },
  checkForUpdates: () => ipcRenderer.send('update:check'),
  downloadUpdate: () => ipcRenderer.send('update:download'),
  dismissUpdate: () => ipcRenderer.send('update:dismiss'),
  updateState: () => ipcRenderer.invoke('update:state'),
  defaultAppState: () => ipcRenderer.invoke('default-app:state'),
  makeDefaultApp: () => ipcRenderer.invoke('default-app:make'),
  dismissDefaultApp: () => ipcRenderer.send('default-app:dismiss'),
  receiveCode: () => ipcRenderer.invoke('lock:receive-code'),
  openLocked: (data: Uint8Array) => ipcRenderer.invoke('lock:open', data),
  sendPickup: (id: string, check: string, data: Uint8Array) => ipcRenderer.invoke('pickup:send', id, check, data),
  stopPickup: (id: string) => ipcRenderer.send('pickup:stop', id),
  onPickupEvent: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, e: PickupEvent) => handler(e);
    ipcRenderer.on('pickup:event', listener);
    return () => ipcRenderer.removeListener('pickup:event', listener);
  },
  fetchPickup: (id: string, check: string, nearby: string[]) => ipcRenderer.invoke('pickup:fetch', id, check, nearby),
  forgetPickup: (id: string, token: string) => ipcRenderer.invoke('pickup:forget', id, token),
  installUpdate: () => ipcRenderer.send('update:install'),
  onUpdate: (handler) => {
    ipcRenderer.on('update', (_event, state) => handler(state));
  },
  showInFolder: (path) => ipcRenderer.send('file:show-in-folder', path),
  openExternal: (url) => ipcRenderer.send('app:open-external', url),
  nativeEdit: (command) => ipcRenderer.send('edit:native', command),
  setMenuShortcuts: (keys) => ipcRenderer.send('menu:shortcuts', keys),
  clipboardPicture: () => ipcRenderer.invoke('clipboard:picture'),
  copyImage: (data: Uint8Array) => ipcRenderer.invoke('clipboard:image', data),
  forgetClipboardPicture: () => ipcRenderer.send('clipboard:forget-picture'),
  setDocumentState: (state) => ipcRenderer.send('window:document-state', state),
  recentFiles: () => ipcRenderer.invoke('recent:list'),
  openRecent: (path) => ipcRenderer.invoke('recent:open', path),
  setRecentThumb: (path, thumb) => ipcRenderer.send('recent:thumb', path, thumb),
  forgetRecent: (path) => ipcRenderer.invoke('recent:forget', path),
  i18n: (() => {
    try {
      return ipcRenderer.sendSync('i18n:catalog');
    } catch {
      return { locale: 'en', strings: {} };
    }
  })(),
  languageChoice: () => ipcRenderer.invoke('i18n:choice'),
  setLanguage: (choice) => ipcRenderer.invoke('i18n:set', choice),
  theme: () => ipcRenderer.invoke('theme:get'),
  setTheme: (theme) => ipcRenderer.send('theme:set', theme),
  windowCommand: (command) => ipcRenderer.send('window:command', command),

  onMenu: (handler) => {
    ipcRenderer.on('menu', (_event, command: MenuCommand) => handler(command));
  },
  // the system share sheet is a phone thing (shared/platform.ts)
  unsupported: [...DESKTOP_UNSUPPORTED],
  linkStatus: () => ipcRenderer.invoke('link:status'),
  linkPair: () => ipcRenderer.invoke('link:pair'),
  linkJoin: async () => {
    throw new Error('Only the phone app scans a pairing code.');
  },
  linkSend: (id, name, data) => ipcRenderer.invoke('link:send', id, name, data),
  linkForget: (id) => ipcRenderer.invoke('link:forget', id),
  onLinkEvent: (handler) => {
    ipcRenderer.on('link:event', (_event, e) => handler(e));
  },
  onCombine: (handler) => {
    ipcRenderer.on('combine-files', (_event, request) => handler(request));
  },
  onShellJob: (handler) => {
    ipcRenderer.on('shell-job', (_event, request) => handler(request));
  },
  reportSession: (state) => ipcRenderer.send('session:report', state),
  getDesktopSettings: () => ipcRenderer.invoke('desktop:get'),
  setDesktopSettings: (change) => ipcRenderer.invoke('desktop:set', change),
  onOpenFile: (handler) => {
    ipcRenderer.on('open-file', (_event, file: OpenedFile) => handler(file));
    // Main holds on to files from the command line or Finder until the page
    // is listening, so tell it we're ready for them now.
    ipcRenderer.send('window:ready');
  },
  onCloseConfirm: (handler) => {
    ipcRenderer.on('close-confirm', (_event, info) => handler(info));
  },
  closeAnswer: (answer) => ipcRenderer.send('window:close-answer', answer),
  onSaveBeforeClose: (handler) => {
    ipcRenderer.on('save-before-close', async () => {
      let saved = false;
      try {
        saved = await handler();
      } finally {
        ipcRenderer.send('window:save-before-close-done', saved);
      }
    });
  },
};

contextBridge.exposeInMainWorld('inkleaf', api);
