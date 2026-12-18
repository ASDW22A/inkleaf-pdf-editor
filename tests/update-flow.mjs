// SPDX-License-Identifier: GPL-3.0-or-later
// Drives the update flow with fake events, so what the chip shows can be
// checked without an updater, a feed or a network:
//
//   offered -> download clicked -> progress -> ready -> install
//   offered -> Not now -> idle -> a new check offers again
//   offered with no size in the feed shows no size
//   a download that throws goes back to the offer, not to a dead state
//
//   npm run test:updateflow

import { createUpdateFlow } from '../src/main/update-flow.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${label}${extra ? `: ${extra}` : ''}`);
  }
};
const ok = (label) => console.log(`  ok   ${label}`);

/** Stands in for electron-updater: records what it was told, and can be made to fail. */
function fakeUpdater() {
  const handlers = new Map();
  const calls = { check: 0, download: 0, quitAndInstall: [] };
  let download = () => Promise.resolve();
  return {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    on(event, handler) {
      handlers.set(event, handler);
      return this;
    },
    emit(event, info) {
      handlers.get(event)?.(info);
    },
    checkForUpdates() {
      calls.check++;
      return Promise.resolve();
    },
    downloadUpdate() {
      calls.download++;
      return download();
    },
    quitAndInstall(silent, force) {
      calls.quitAndInstall.push([silent, force]);
    },
    calls,
    failDownloadWith(err) {
      download = () => Promise.reject(err);
    },
  };
}

function harness(estimate) {
  const host = fakeUpdater();
  const states = [];
  const lines = [];
  const flow = createUpdateFlow(host, (state) => states.push(state), (line) => lines.push(line), estimate);
  return { host, flow, states, lines, last: () => states[states.length - 1] };
}

// --- 1. the whole path, in order -------------------------------------------
{
  const { host, flow, states, lines } = harness();
  flow.check(false);
  check('a check asks the updater', host.calls.check === 1);
  host.emit('update-available', { version: '9.9.9', files: [{ size: 170442078 }] });
  check('finding a version offers it', states[0]?.state === 'offered', JSON.stringify(states[0]));
  check('the offer carries the version', states[0]?.version === '9.9.9');
  check('the offer carries the size the feed stated', states[0]?.size === 170442078);
  check('finding a version does not download anything', host.calls.download === 0);

  flow.download();
  check('the click starts the download', host.calls.download === 1);
  check('the click shows progress at once', states[states.length - 1].state === 'downloading');
  host.emit('download-progress', { percent: 12.4, total: 170442078, bytesPerSecond: 1024 * 1024 });
  check('progress carries a percentage', states[states.length - 1].percent === 12);
  check('progress carries the real total', states[states.length - 1].total === 170442078);
  host.emit('download-progress', { percent: 41.6, total: 170442078, bytesPerSecond: 900 * 1024 });
  check('a later percentage replaces the earlier one', states[states.length - 1].percent === 42);

  host.emit('update-downloaded', { version: '9.9.9' });
  check('a finished download is ready to install', states[states.length - 1].state === 'ready');
  flow.install();
  check('install asks the updater to quit and install', host.calls.quitAndInstall.length === 1);
  // silent, and the app comes back afterwards: an in-app Restart that opened
  // the installer's own wizard left the old version installed
  check('and asks for a silent install that runs the app again',
    host.calls.quitAndInstall[0][0] === true && host.calls.quitAndInstall[0][1] === true,
    JSON.stringify(host.calls.quitAndInstall[0]));
  check('the whole path is logged', lines.some((l) => l.includes('update available')) && lines.some((l) => l.includes('ready to install')));
  ok('offered, download, progress, ready, install');
}

// --- 2. not now, then a new check offers again ------------------------------
{
  const { host, flow, states, lines } = harness();
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: 1000 }] });
  flow.dismiss();
  check('Not now goes quiet', states[states.length - 1].state === 'idle');
  check('Not now does not download', host.calls.download === 0);
  // the same check answering again must not reopen it
  host.emit('update-available', { version: '9.9.9', files: [{ size: 1000 }] });
  check('a repeated offer stays quiet', states[states.length - 1].state === 'idle');
  check('and says why in the log', lines.some((l) => l.includes('put off')));
  // the next scheduled check clears it
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: 1000 }] });
  check('the next check offers again', states[states.length - 1].state === 'offered');
  ok('offered, Not now, idle, offered again on the next check');
}

// --- 3. a feed with no size -------------------------------------------------
{
  const { host, flow, states } = harness();
  flow.check(false);
  host.emit('update-available', { version: '9.9.9' });
  check('an offer without a size is still an offer', states[states.length - 1].state === 'offered');
  check('and carries no size at all', states[states.length - 1].size === undefined);
  host.emit('update-available', { version: '9.9.9', files: [{ size: 0 }] });
  check('a zero size is treated as no size', states[states.length - 1].size === undefined);
  ok('no size from the feed, no size on screen');
}

// --- 4. a download that fails goes back to the offer ------------------------
{
  const { host, flow, states, lines } = harness();
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: 170442078 }] });
  host.failDownloadWith(new Error('net::ERR_INTERNET_DISCONNECTED'));
  flow.download();
  await new Promise((resolve) => setTimeout(resolve, 10));
  check('a rejected download goes back to offering', states[states.length - 1].state === 'offered', JSON.stringify(states[states.length - 1]));
  check('the offer still has its version and size', states[states.length - 1].version === '9.9.9' && states[states.length - 1].size === 170442078);
  check('the failure is in the log', lines.some((l) => l.includes('could not download 9.9.9')), lines.join(' | '));
  // and the updater's own error event does the same
  flow.download();
  host.emit('error', { message: 'sha512 checksum mismatch' });
  check('an error event also goes back to offering', states[states.length - 1].state === 'offered');
  ok('a failed download offers again instead of going dead');
}

// --- 5. checking by hand says so, and a quiet check stays quiet ------------
{
  const { host, flow, states } = harness();
  flow.check(true);
  host.emit('checking-for-update');
  check('a check he asked for says it is checking', states[states.length - 1].state === 'checking');
  host.emit('update-not-available');
  check('and says there is nothing new', states[states.length - 1].state === 'none');

  const quiet = harness();
  quiet.flow.check(false);
  quiet.host.emit('checking-for-update');
  check('a scheduled check says nothing', quiet.states.length === 0);
  quiet.host.emit('update-not-available');
  check('and stays quiet when there is nothing new', quiet.states.length === 0);
  ok('a manual check talks, a scheduled one does not');
}


// --- 6. a patched update shows what it will really fetch --------------------
{
  const FULL = 166567029;
  const { host, flow, states, lines } = harness(async () => 712345);
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: FULL }] });
  check('the offer starts on the whole file, which is the worst case', states[0]?.size === FULL && !states[0]?.sizeKind, JSON.stringify(states[0]));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const shown = states[states.length - 1];
  check('then it refines to the blocks the patch fetches', shown.state === 'offered' && shown.size === 712345 && shown.sizeKind === 'differential', JSON.stringify(shown));
  check('and keeps the whole file\'s size to fall back on', shown.fullSize === FULL);
  check('the refinement is logged', lines.some((l) => l.includes('patches the copy already here')), lines.join(' | '));
  ok('an offer shows the patched size once it is known');
}

// --- 7. an estimate that is no smaller than the whole file is ignored -------
{
  const FULL = 1000;
  const { host, flow, states } = harness(async () => FULL + 1);
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: FULL }] });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const shown = states[states.length - 1];
  check('an estimate at or above the whole file is dropped', shown.size === FULL && !shown.sizeKind, JSON.stringify(shown));
  ok('never a smaller number than the download will be');
}

// --- 8. no estimate leaves the whole file's size ----------------------------
{
  const FULL = 500;
  const { host, flow, states } = harness(async () => null);
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: FULL }] });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const shown = states[states.length - 1];
  check('an unknown estimate leaves the full size alone', shown.size === FULL && !shown.sizeKind, JSON.stringify(shown));
  ok('the full size when the app cannot tell');
}

// --- 9. a patch that gives up says so while it downloads --------------------
{
  const { host, flow, states, lines } = harness(async () => 700);
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: 166567029 }] });
  await new Promise((resolve) => setTimeout(resolve, 10));
  flow.download();
  host.emit('download-progress', { percent: 5, total: 700 });
  check('a patched download starts without the full-file mark', states[states.length - 1].full !== true);
  flow.differentialFailed();
  check('a patch that gives up marks the download as the whole file', states[states.length - 1].full === true, JSON.stringify(states[states.length - 1]));
  check('and says so in the log', lines.some((l) => l.includes('whole installer is being downloaded')), lines.join(' | '));
  flow.differentialFailed();
  check('it says it once, not on every line', states.filter((s) => s.full === true).length === 1);
  ok('a fallback to the full installer is visible, once');
}

// --- 10. a retry after a failure offers the whole file again ----------------
{
  const { host, flow, states } = harness(async () => 700);
  flow.check(false);
  host.emit('update-available', { version: '9.9.9', files: [{ size: 166567029 }] });
  await new Promise((resolve) => setTimeout(resolve, 10));
  flow.download();
  flow.differentialFailed();
  host.emit('error', { message: 'net::ERR_INTERNET_DISCONNECTED' });
  check('a failed patched download goes back to the offer', states[states.length - 1].state === 'offered');
  check('and the offer is the whole file again, not the patch', states[states.length - 1].size === 166567029 && !states[states.length - 1].sizeKind, JSON.stringify(states[states.length - 1]));
  ok('after a failure the offer stops promising the smaller number');
}

// --- 11. a check that fails says so once, and a good one clears it ---------
{
  const { host, flow, states } = harness();
  flow.check(false);
  host.emit('error', { message: 'net::ERR_INTERNET_DISCONNECTED' });
  check('a scheduled check that fails leaves one quiet line', states.length === 1 && states[0].state === 'check-failed', JSON.stringify(states[0]));
  host.emit('error', { message: 'net::ERR_INTERNET_DISCONNECTED' });
  check('the same failure is not said twice', states.length === 1, JSON.stringify(states));
  host.emit('update-not-available');
  check('a check that works takes the line away', states[states.length - 1].state === 'idle', JSON.stringify(states[states.length - 1]));
  ok('a failed check is visible once and clears itself');
}

console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
