// SPDX-License-Identifier: GPL-3.0-or-later
import { open, readFile, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { logDebug } from './debug-log';

/** What a save into a folder InkLeaf can only read fails with. */
export const READ_ONLY_FOLDER = 'inkleaf:read-only-folder';

/** The filesystem calls a save makes. A test hands in its own to make one of them fail. */
export type SaveIo = {
  open: typeof open;
  readFile: typeof readFile;
  rename: typeof rename;
  rm: typeof rm;
  statfs: typeof statfs;
};

const realIo: SaveIo = { open, readFile, rename, rm, statfs };

/** A folder that will not take a new file, but may let the file itself change. */
const NO_NEW_FILES_HERE = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOTSUP', 'EOPNOTSUPP']);

const codeOf = (err: unknown) => String((err as NodeJS.ErrnoException)?.code ?? '');

/** An error shaped like the one a full disk gives, so the window treats it the same. */
function noSpaceLeft(target: string) {
  const err = new Error(`ENOSPC: no space left on device, write '${target}'`) as NodeJS.ErrnoException;
  err.code = 'ENOSPC';
  return err;
}

/** What the window turns into Save As, with its own message. */
function cannotWriteHere(target: string) {
  const err = new Error(READ_ONLY_FOLDER) as NodeJS.ErrnoException;
  err.code = 'EACCES';
  err.path = target;
  return err;
}

/** Room left, in bytes, on the disk that holds `folder`, or null when we can't tell. */
async function freeBytes(io: SaveIo, folder: string): Promise<number | null> {
  try {
    const s = await io.statfs(folder);
    const free = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(free) ? free : null;
  } catch {
    return null;
  }
}

/**
 * Saves `data` to `target` so that a save that fails leaves the document that
 * was there before, byte for byte.
 *
 * The bytes go into a new file beside the target, which is then renamed over
 * it. Until that rename the file on disk is the one that was there before, and
 * the rename either happens or it doesn't, so a full disk or a crash can't
 * leave half a document where the document used to be. Nothing is ever written
 * into the target on the way: a save that can't be completed puts nothing at
 * all on disk.
 *
 * Some folders let a program change a file but not add one beside it: a file
 * handed over by the Flatpak file chooser, or a sandboxed folder that only
 * grants the file. There the bytes go into the file itself, but only once the
 * disk has been asked whether it has room, and with the old bytes kept in
 * memory so a failure part way through puts them back.
 */
export async function writeFileSafely(target: string, data: Uint8Array, io: SaveIo = realIo): Promise<void> {
  const temp = `${target}.inkleaf-${process.pid}.tmp`;
  let handle: Awaited<ReturnType<SaveIo['open']>>;
  try {
    // 'wx' so an old temp file left by a killed save is an error here rather than something to overwrite
    handle = await io.open(temp, 'wx');
  } catch (err) {
    // Only "this folder won't take a new file" is worth writing in place.
    // No room (ENOSPC) is not: that is the case where writing into the file
    // would truncate it before the write could fail.
    if (NO_NEW_FILES_HERE.has(codeOf(err))) {
      await writeInPlace(target, data, io);
      return;
    }
    throw err;
  }
  try {
    await handle.writeFile(data);
    // the bytes on the disk, not just in the page cache, before they take the document's place
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => {});
    await io.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
  await handle.close().catch(() => {});
  try {
    await io.rename(temp, target);
  } catch (err) {
    await io.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
}

/** The fallback for a folder that won't take a new file: change the file, keeping a way back. */
async function writeInPlace(target: string, data: Uint8Array, io: SaveIo): Promise<void> {
  let before: Uint8Array | null = null;
  try {
    before = await io.readFile(target);
  } catch (err) {
    // nothing there yet: nothing to lose. Anything else means we can't keep a
    // copy to put back, so we don't start.
    if (codeOf(err) !== 'ENOENT') {
      if (NO_NEW_FILES_HERE.has(codeOf(err))) throw cannotWriteHere(target);
      throw err;
    }
  }

  // an overwrite only needs room for the part that grows
  const room = await freeBytes(io, path.dirname(target));
  if (room !== null && room < Math.max(0, data.byteLength - (before?.byteLength ?? 0))) throw noSpaceLeft(target);

  let handle: Awaited<ReturnType<SaveIo['open']>>;
  try {
    handle = await io.open(target, 'r+');
  } catch (err) {
    if (NO_NEW_FILES_HERE.has(codeOf(err))) throw cannotWriteHere(target);
    throw err;
  }
  try {
    await handle.writeFile(data);
    await handle.truncate(data.byteLength);
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => {});
    await putBack(target, before, io);
    throw err;
  }
  await handle.close().catch(() => {});
}

/** Writes the bytes that were there before back over a half-done in-place save. */
async function putBack(target: string, before: Uint8Array | null, io: SaveIo): Promise<void> {
  if (!before) return;
  try {
    const handle = await io.open(target, 'r+');
    try {
      await handle.writeFile(before);
      await handle.truncate(before.byteLength);
      await handle.sync();
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (err) {
    // the save's own error is the one the person sees; this one only goes to the log
    logDebug(`could not put ${path.basename(target)} back after a failed save: ${(err as Error).message}`);
  }
}
