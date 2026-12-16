// SPDX-License-Identifier: GPL-3.0-or-later
// A stand-in for electron, so a main-process module that imports it can be
// bundled and run under plain node in a test. Only what the module touches at
// import time is here: the tests call the pure functions, never a window.

export const app = {
  getPath: () => '/tmp',
  isPackaged: false,
  getVersion: () => '0.0.0',
  whenReady: () => Promise.resolve(),
};

export class BrowserWindow {
  webContents = { on() {}, setWindowOpenHandler() {}, printToPDF: () => Promise.resolve(Buffer.alloc(0)) };
  isDestroyed() { return true; }
  loadURL() { return Promise.resolve(); }
  destroy() {}
}

export const session = {
  fromPartition: () => ({
    setPermissionRequestHandler() {},
    clearStorageData: () => Promise.resolve(),
  }),
};

export const shell = { openExternal() {}, openPath() {} };
export const clipboard = { read: () => Promise.resolve([]) };
export const dialog = {};
export const nativeImage = {};
export const nativeTheme = {};
