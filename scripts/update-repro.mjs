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
  // what the press did to the processes: the app has to exit for the installer
  // to be allowed to replace it, and the installer has to actually run
  const alive = () => {
    try {
      const out = run('tasklist', ['/FI', `PID eq ${app.pid}`, '/NH', '/FO', 'CSV']);
      return out.includes(String(app.pid));
    } catch { return false; }
  };
  const installer = () => {
    try {
      const out = run('tasklist', ['/FI', 'IMAGENAME eq Inkleaf-Setup.exe', '/NH', '/FO', 'CSV']);
      return /Inkleaf-Setup\.exe/i.test(out);
    } catch { return false; }
  };
  let waited = 0;
  for (const at of [5, 15, 30]) {
    await sleep((at - waited) * 1000);
    waited = at;
    say(`at ${at}s: app alive=${alive()} installer running=${installer()} version now=${versionOf(installed)}`);
  }
} else if (!press) {
  say('not pressing anything; quitting the app instead');
  await evaluate('window.close()');
  await sleep(5000);
}

// Only the app, and only if it is still there: killing its whole tree would
// take the installer with it, because the installer is a child of the app. A
// run that kills the thing it is measuring cannot say what happened.
try {
  const out = run('tasklist', ['/FI', `PID eq ${app.pid}`, '/NH', '/FO', 'CSV']);
  if (out.includes(String(app.pid))) {
    say('the app was still running; stopping only the app, not its children');
    execFileSync('taskkill', ['/PID', String(app.pid), '/F'], { stdio: 'ignore' });
  } else {
    say('the app had already exited by itself');
  }
} catch {}

// what is on disk now, read from the files rather than from a window. Give the
// installer the time it needs after the app is gone: a version read the instant
// the process dies says nothing about whether the install was going to happen.
const before = versionOf(installed);
let after = before;
for (let i = 0; i < 24 && after === before; i += 1) {
  await sleep(5000);
  after = versionOf(installed);
  if (after !== before) say(`installed version changed to ${after} after ${(i + 1) * 5}s of waiting`);
}
say(`after: ${installed} reports ${after}`);
const pending = path.join(process.env.LOCALAPPDATA ?? '', 'inkleaf-updater', 'pending');
say(`pending folder still holds: ${fs.existsSync(pending) ? fs.readdirSync(pending).join(', ') || '(empty)' : '(no folder)'}`);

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
