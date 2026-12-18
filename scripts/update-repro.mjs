// SPDX-License-Identifier: GPL-3.0-or-later
// Reproduce the update on a Windows machine the way a person has it: install
// the previous release silently, launch the installed exe, let it find the new
// version and download it, press the bar's own Restart button, and then read
// the version back from the installed files and the exe's version resource.
//
// Everything the app decided is in its own log, which is printed at the end.
//
//   node scripts/update-repro.mjs --from 3.4.82 --to 3.4.85 --press
//   node scripts/update-repro.mjs --from 3.4.82 --to 3.4.85 --no-press
//
// Windows only: the installer is an NSIS per-user one.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (name, fallback = '') => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const press = process.argv.includes('--press');
const from = arg('from', '3.4.82');
const to = arg('to', '3.4.85');
const repo = arg('repo', 'ASDW22A/inkleaf-pdf-editor');
const waitMinutes = Number(arg('wait', '8'));

const say = (line) => console.log(`[repro] ${line}`);
const run = (file, args, options = {}) => execFileSync(file, args, { encoding: 'utf8', ...options });

if (process.platform !== 'win32') {
  console.error('this reproduces a Windows install; run it on windows-latest');
  process.exit(2);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-repro-'));
const setup = path.join(work, 'Inkleaf-Setup.exe');
const url = `https://github.com/${repo}/releases/download/v${from}-fork4/Inkleaf-Setup.exe`;

say(`downloading ${url}`);
run('curl', ['-sSL', '-o', setup, url]);
say(`installer ${fs.statSync(setup).size} bytes`);

// a person installs it by running it: per-user, no elevation, no prompts
say('installing silently, per-user');
run(setup, ['/S'], { stdio: 'inherit' });

const installed = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'inkleaf', 'Inkleaf.exe');
if (!fs.existsSync(installed)) {
  say(`NOT INSTALLED at ${installed}`);
  process.exit(1);
}
const versionOf = (exe) => {
  const out = run('powershell', ['-NoProfile', '-Command',
    `(Get-Item '${exe}').VersionInfo.FileVersion`]).trim();
  return out;
};
say(`installed at ${installed}, version ${versionOf(installed)}`);
say(`package.json inside the install: ${(() => {
  const p = path.join(path.dirname(installed), 'resources', 'app', 'package.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')).version : '(packed in the asar)';
})()}`);

// two logs, and the one that matters for an update is updater.log: the update
// path writes there (src/main/updates.ts), while gesture.log holds what the rest
// of the app could not do
const logDir = path.join(process.env.APPDATA ?? '', 'Inkleaf');
const logPath = path.join(logDir, 'gesture.log');
const updaterLog = path.join(logDir, 'updater.log');
for (const f of [logPath, updaterLog]) { try { fs.rmSync(f, { force: true }); } catch {} }

// the installed app, with its own updater, and a debugging port so the bar can
// be pressed exactly as the button presses it
say('launching the installed app');
const app = spawn(installed, ['--remote-debugging-port=9222'], { detached: false, stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = async () => {
  try {
    const res = await fetch('http://127.0.0.1:9222/json');
    return await res.json();
  } catch { return []; }
};
let page = null;
for (let i = 0; i < 120 && !page; i++) {
  await sleep(1000);
  const list = await targets();
  page = list.find((t) => t.type === 'page') ?? null;
}
if (!page) { say('the app never opened a debugging page'); }
say(page ? `page ${page.url}` : 'no page');

// read the bar's state out of the page, the way the window renders it
const evaluate = async (expression) => {
  if (!page) return null;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const answer = await new Promise((resolve) => {
    ws.onmessage = (event) => resolve(JSON.parse(event.data));
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  ws.close();
  return answer?.result?.result?.value ?? null;
};

const state = () => evaluate(`(() => {
  const strip = document.querySelector('#update-strip');
  const text = document.querySelector('#update-strip-text')?.textContent ?? '';
  const buttons = [...(strip?.querySelectorAll('button') ?? [])].map((b) => b.textContent.trim());
  return JSON.stringify({ shown: !!strip && !strip.hidden, text, buttons });
})()`);

let ready = false;
let pressedDownload = false;
const deadline = Date.now() + waitMinutes * 60 * 1000;
while (Date.now() < deadline) {
  await sleep(5000);
  const s = await state();
  say(`bar: ${s}`);
  if (s && /ready to install/i.test(s)) { ready = true; break; }
  // an older build waits for a Download click before it fetches anything, and
  // that is the step a person takes too
  if (s && !pressedDownload && /"Download"/.test(s)) {
    pressedDownload = true;
    const answer = await evaluate(`(() => {
      const strip = document.querySelector('#update-strip');
      const button = [...(strip?.querySelectorAll('button') ?? [])].find((b) => /download/i.test(b.textContent));
      if (!button) return 'no download button';
      button.click();
      return 'pressed download';
    })()`);
    say(`download: ${answer}`);
  }
}
say(ready ? 'the bar reached the ready state' : 'the bar never reached the ready state');

if (press && ready) {
  say('pressing Restart, through the button the person presses');
  await evaluate(`(() => {
    const strip = document.querySelector('#update-strip');
    const button = [...(strip?.querySelectorAll('button') ?? [])].find((b) => /restart/i.test(b.textContent));
    if (!button) return 'no restart button';
    button.click();
    return 'pressed';
  })()`);
  await sleep(30000);
} else if (!press) {
  say('not pressing anything; quitting the app instead');
  await evaluate('window.close()');
  await sleep(5000);
}

try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}

// what is on disk now, read from the files rather than from a window
const after = versionOf(installed);
say(`after: ${installed} reports ${after}`);

for (const [label, file] of [['updater.log', updaterLog], ['gesture.log', logPath]]) {
  say(`--- ${label} (${file}) ---`);
  try {
    console.log(fs.readFileSync(file, 'utf8'));
  } catch {
    console.log('(no file)');
  }
  say('--- end ---');
}
say(`RESULT from=${from} to=${to} pressed=${press} ready=${ready} before=${versionOf(installed)} after=${after}`);
