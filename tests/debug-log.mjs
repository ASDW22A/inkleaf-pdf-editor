// SPDX-License-Identifier: GPL-3.0-or-later
// Checks the two failures that used to be silent: a settings file that cannot
// be written, and a switch the profile refuses to keep. Both are made to fail
// on purpose, and both have to leave a line in the debug log.
//
//   npm run test:debuglog

import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logDebug, logFile, setNoticeSink, useLogDirectory, writeJson } from '../src/main/debug-log.ts';
import { rememberSwitch } from '../src/shared/switch-memory.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  if (ok) return;
  failures++;
  console.log(`  FAIL ${label}${extra ? `: ${extra}` : ''}`);
};
const ok = (label) => console.log(`  ok   ${label}`);

const logDir = mkdtempSync(path.join(os.tmpdir(), 'inkleaf-log-'));
useLogDirectory(logDir);

// --- a settings write that cannot happen -----------------------------------
const readOnly = mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ro-'));
chmodSync(readOnly, 0o555);
const told = [];
setNoticeSink((message) => told.push(message));

const settings = path.join(readOnly, 'settings.json');
const wrote = writeJson(settings, { theme: 'dark' }, { tell: 'could not save that setting' });
check('a write into a read-only folder is reported as failed', wrote === false);
check('nothing was written', !existsSync(settings));
check('the person is told', told.length === 1 && told[0] === 'could not save that setting', JSON.stringify(told));
const first = existsSync(logFile()) ? readFileSync(logFile(), 'utf8') : '';
check('the log names the file that could not be written', /could not write settings\.json/.test(first), first);
check('the log keeps the reason the write failed', /EACCES|permission denied/i.test(first), first);
ok('a settings write that fails leaves a line and tells the person');

// --- a write that works stays quiet ---------------------------------------
const quiet = path.join(logDir, 'ok.json');
const before = existsSync(logFile()) ? readFileSync(logFile(), 'utf8').length : 0;
check('a good write succeeds', writeJson(quiet, { a: 1 }) === true);
check('a good write writes', JSON.parse(readFileSync(quiet, 'utf8')).a === 1);
check('a good write says nothing in the log', (existsSync(logFile()) ? readFileSync(logFile(), 'utf8').length : 0) === before);
check('a good write does not nag', told.length === 1);
ok('a settings write that works says nothing');

// --- a switch the profile refuses to keep ---------------------------------
const reported = [];
const refused = rememberSwitch({ setItem() { throw new Error('QuotaExceededError'); }, removeItem() {} }, 'inkleaf.gestureLog', true, (line) => reported.push(line));
check('a refused switch is reported as not kept', refused === false);
check('the reason is handed on', reported.length === 1 && /QuotaExceededError/.test(reported[0]), JSON.stringify(reported));
const kept = [];
const stored = {};
const worked = rememberSwitch({ setItem(k, v) { stored[k] = v; }, removeItem(k) { delete stored[k]; } }, 'inkleaf.gestureLog', true, (line) => kept.push(line));
check('a switch the profile keeps reports success', worked === true && stored['inkleaf.gestureLog'] === '1');
check('a kept switch says nothing', kept.length === 0);
ok('the input-log switch reports a profile that will not keep it');

// --- the log survives its own failure -------------------------------------
const badLog = mkdtempSync(path.join(os.tmpdir(), 'inkleaf-badlog-'));
chmodSync(badLog, 0o555);
useLogDirectory(badLog);
let threw = false;
try { logDebug('this cannot be written'); } catch { threw = true; }
check('a log that cannot be written does not throw', !threw);
ok('the log failing to write does not break the caller');

chmodSync(readOnly, 0o755);
chmodSync(badLog, 0o755);
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
