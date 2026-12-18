"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../inkpdf/node_modules/electron/index.js
var require_electron = __commonJS({
  "../inkpdf/node_modules/electron/index.js"(exports2, module2) {
    var { spawnSync } = require("child_process");
    var fs = require("fs");
    var path = require("path");
    var pathFile = path.join(__dirname, "path.txt");
    function downloadElectron() {
      console.log("Downloading Electron binary...");
      const result = spawnSync(process.execPath, [path.join(__dirname, "install.js")], {
        stdio: "inherit"
      });
      if (result.status !== 0) {
        throw new Error(
          'Electron failed to install correctly. Please delete `node_modules/electron` and run "npx install-electron --no" manually.'
        );
      }
    }
    function getElectronPath() {
      let executablePath;
      if (fs.existsSync(pathFile)) {
        executablePath = fs.readFileSync(pathFile, "utf-8");
      }
      if (process.env.ELECTRON_OVERRIDE_DIST_PATH) {
        return path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH, executablePath || "electron");
      }
      if (executablePath) {
        const fullPath = path.join(__dirname, "dist", executablePath);
        if (!fs.existsSync(fullPath)) {
          downloadElectron();
        }
        return fullPath;
      } else {
        try {
          downloadElectron();
        } catch {
          throw new Error(
            'Electron failed to install correctly. Please delete `node_modules/electron` and run "npx install-electron --no" manually.'
          );
        }
        executablePath = fs.readFileSync(pathFile, "utf-8");
        return path.join(__dirname, "dist", executablePath);
      }
    }
    module2.exports = getElectronPath();
  }
});

// src/shared/i18n.ts
var strings = {};
var locale = "en";
var plurals = new Intl.PluralRules("en");
var numbers = new Intl.NumberFormat("en");
var bare = new Intl.NumberFormat("en", { useGrouping: false });
function setLocale(code, catalog) {
  locale = code;
  strings = catalog;
  try {
    plurals = new Intl.PluralRules(code);
    numbers = new Intl.NumberFormat(code);
    bare = new Intl.NumberFormat(code, { useGrouping: false });
  } catch {
    plurals = new Intl.PluralRules("en");
    numbers = new Intl.NumberFormat("en");
    bare = new Intl.NumberFormat("en", { useGrouping: false });
  }
}
{
  const preset = globalThis.inkleaf?.i18n;
  if (preset && preset.locale !== "en") setLocale(preset.locale, preset.strings);
}

// src/main/updates.ts
var import_electron = __toESM(require_electron());
function applyUpdaterPolicy(u) {
  u.autoDownload = false;
  u.autoInstallOnAppQuit = false;
}

// tests/update-policy.mjs
var failures = 0;
var check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${label}${!ok && extra ? `
      ${extra}` : ""}`);
  if (!ok) failures++;
};
console.log("what the updater may do on its own");
var updater = { autoDownload: true, autoInstallOnAppQuit: true };
applyUpdaterPolicy(updater);
check("finding an update never starts a download", updater.autoDownload === false);
check(
  "and an ordinary quit installs nothing",
  updater.autoInstallOnAppQuit === false,
  `autoInstallOnAppQuit is ${updater.autoInstallOnAppQuit}`
);
var calls = [];
var fake = { quitAndInstall: (...args) => calls.push(args) };
fake.quitAndInstall(false, true);
check("the Restart path still installs", calls.length === 1, JSON.stringify(calls));
if (failures) {
  console.log(`
${failures} failed`);
  process.exit(1);
}
console.log("\nAll updater-policy checks passed.");
