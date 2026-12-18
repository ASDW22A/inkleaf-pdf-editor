// SPDX-License-Identifier: GPL-3.0-or-later
// What the app does about an update, kept apart from electron-updater so the
// whole path can be driven with fake events: offered, download agreed to,
// progress, ready, install, and "not now" going quiet until the next check.
//
// The installer is 170 MB and the person may be on a metered connection, so
// nothing here starts a transfer on its own. download() is the click.

import { t } from '../shared/i18n';
import type { UpdateState } from '../shared/api';

/** The part of electron-updater this uses, so a test can stand in for it. */
export type UpdaterLike = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  on(event: string, handler: (info: never) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(silent?: boolean, force?: boolean): void;
};

export type UpdateFlow = {
  /** What the chip should show now. */
  state(): UpdateState | null;
  check(byUser: boolean): void;
  download(): void;
  dismiss(): void;
  install(): void;
  /** The patch could not be applied, so the whole installer is being fetched. */
  differentialFailed(): void;
};

type Info = {
  version?: string;
  files?: { size?: number }[];
  message?: string;
  percent?: number;
  total?: number;
  bytesPerSecond?: number;
};

/** The size the feed states, when it states one. Never a guess. */
function statedSize(info: Info): number | undefined {
  const size = info.files?.[0]?.size;
  return typeof size === 'number' && size > 0 ? size : undefined;
}

export function createUpdateFlow(
  host: UpdaterLike,
  report: (state: UpdateState) => void,
  log: (line: string) => void,
  /** What the update will actually fetch, when that can be worked out. */
  estimate?: (info: Info) => Promise<number | null>,
): UpdateFlow {
  let manual = false;
  let ready = false;
  /** The version on offer or in the transfer. */
  let pending = '';
  /** The size the offer carried, so a retry offers the same number. */
  let offered: number | undefined;
  /** The version he put off, so it stays quiet until the next check. */
  let dismissed = '';
  /** A transfer is running: a check must not paint an offer over it. */
  let downloading = false;
  let last: UpdateState | null = null;
  /** The patch was tried and the whole installer is being fetched instead. */
  let fellBack = false;

  const say = (state: UpdateState) => {
    last = state;
    report(state);
  };

  /** Back to the offer, with the same number, after a download that did not start. */
  const offerAgain = (why: string) => {
    downloading = false;
    fellBack = false;
    if (!pending) return;
    log(`could not download ${pending}: ${why}`);
    say({ state: 'offered', version: pending, size: offered });
  };

  host.on('checking-for-update', (() => {
    log('checking for an update');
    if (manual) say({ state: 'checking' });
  }) as never);

  host.on('update-not-available', (() => {
    if (manual) say({ state: 'none' });
    // a check that works takes away the line a failed one left behind
    else if (last?.state === 'check-failed') say({ state: 'idle' });
    manual = false;
  }) as never);

  host.on('update-available', ((info: Info) => {
    log(`update available: ${info.version}`);
    pending = info.version ?? '';
    offered = statedSize(info);
    if (downloading) return;
    if (dismissed && dismissed === pending) {
      log(`${pending} was put off, so it stays quiet until the next check`);
      return;
    }
    say({ state: 'offered', version: pending, size: offered });
    // A patched update fetches a fraction of the installer, and he is paying
    // for every byte: refine the number once it is known, and only ever
    // downwards. Until then the offer shows the whole file, which is the worst
    // case and never a promise the app might break.
    const version = pending;
    const whole = offered;
    estimate?.(info)
      .then((bytes) => {
        if (typeof bytes !== 'number' || bytes <= 0) return;
        if (whole != null && bytes >= whole) return;
        if (pending !== version || downloading || ready || last?.state !== 'offered') return;
        log(`the update patches the copy already here: about ${bytes} bytes instead of ${whole ?? '?'}`);
        say({ state: 'offered', version, size: bytes, sizeKind: 'differential', fullSize: whole });
      })
      .catch(() => {
        // no estimate is not an error: the offer keeps the whole file's size
      });
  }) as never);

  host.on('download-progress', ((p: Info) => {
    log(`downloaded ${Math.round(p.percent ?? 0)}% of ${p.total ?? 0} bytes at ${Math.round((p.bytesPerSecond ?? 0) / 1024)} KB/s`);
    const total = typeof p.total === 'number' && p.total > 0 ? p.total : undefined;
    say({ state: 'downloading', version: pending, percent: Math.round(p.percent ?? 0), total, full: fellBack || undefined });
  }) as never);

  host.on('update-downloaded', ((info: Info) => {
    const version = info.version ?? pending;
    // This fork publishes plain versions; a pre-release in the feed came from
    // somewhere other than the release workflow, and allowPrerelease would
    // otherwise install it.
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      log(`refusing ${version}: the feed offered a version this fork does not publish`);
      host.autoInstallOnAppQuit = false;
      pending = '';
      say({
        state: 'error',
        message: t('Update {version} is a pre-release, and this build only installs the plain releases. You can install it from the releases page.', { version }),
      });
      return;
    }
    ready = true;
    downloading = false;
    pending = version;
    log(`downloaded ${version}, ready to install`);
    say({ state: 'ready', version });
  }) as never);

  host.on('error', ((err: Info) => {
    const message = String(err?.message ?? err).split('\n')[0];
    log(`error: ${message}`);
    downloading = false;
    // A download that failed goes back to the offer rather than sitting in a
    // dead state: the chip says the update is there, and he can try again.
    if (pending) {
      offerAgain(message);
      return;
    }
    // Nothing is on offer, so this was the check itself failing. It leaves one
    // quiet line in the chip rather than nothing: silence there cannot be told
    // apart from "no update", and that is how a copy can sit versions behind
    // without anyone noticing. Not a dialog, not a toast, said once - the same
    // failure does not paint a second time - and the next check that works
    // takes it away.
    const shown = last?.state === 'check-failed' ? last.message : null;
    if (manual) say({ state: 'error', message });
    else if (shown !== message) say({ state: 'check-failed', message });
    manual = false;
  }) as never);

  return {
    state: () => last,
    differentialFailed: () => {
      if (!downloading || fellBack) return;
      fellBack = true;
      log('the differential download was not possible, so the whole installer is being downloaded instead');
      if (last?.state === 'downloading') say({ ...last, full: true });
    },
    check(byUser: boolean) {
      // a new check is a new chance to be told: "not now" lasts until here
      dismissed = '';
      manual = byUser;
      void host.checkForUpdates().catch((err: unknown) => {
        log(`check failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    },
    download() {
      if (!pending || downloading || ready) return;
      downloading = true;
      log(`downloading ${pending} after he asked for it`);
      say({ state: 'downloading', version: pending, percent: 0 });
      void host.downloadUpdate().catch((err: unknown) => {
        offerAgain(err instanceof Error ? err.message : String(err));
      });
    },
    dismiss() {
      if (!pending) return;
      dismissed = pending;
      log(`update ${pending} put off`);
      say({ state: 'idle' });
    },
    install() {
      if (!ready) {
        log('asked to install with nothing downloaded');
        return;
      }
      log('quitting to install the update');
      // silent: an in-app Restart installs without a second wizard, and the
      // installer waits for this app to exit rather than asking questions in a
      // window nobody is looking at. With the UI on, the installer opened its
      // own wizard and the update never landed - the version was still the old
      // one thirty seconds later, on a machine where nothing else was happening.
      host.quitAndInstall(true, true);
    },
  };
}
