// SPDX-License-Identifier: GPL-3.0-or-later
// Saves that fail must not cost the person the document they already had.
// Every case here is a real folder with a real file in it, and the failure is
// made to happen on purpose: no room to add the temporary file, a disk that
// fills part way through the write, a rename that won't happen, a folder that
// takes no new file at all. After each one the file on disk is read back and
// compared byte for byte with what was there before.
//
//   npm run test:safewrite

import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { READ_ONLY_FOLDER, writeFileSafely } from '../src/main/safe-write.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${label}${extra ? `: ${extra}` : ''}`);
  }
};
const ok = (label) => console.log(`  ok   ${label}`);

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const errno = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });

/** A document that looks like the one the audit lost, and a bigger version of it. */
const original = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(8477 - 9, 0x41), Buffer.from('\n%%EOF\n')]);
const bigger = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(12834 - 9, 0x42), Buffer.from('\n%%EOF\n')]);

const folder = () => mkdtempSync(path.join(os.tmpdir(), 'inkleaf-save-'));
const leftBehind = (dir) => readdirSync(dir).filter((name) => name.includes('.inkleaf-'));

/** The real filesystem, with one call replaced so it fails the way a full disk does. */
const io = (overrides = {}) => ({
  open: fs.open,
  readFile: fs.readFile,
  rename: fs.rename,
  rm: fs.rm,
  statfs: fs.statfs,
  ...overrides,
});

/** A handle that takes `keep` bytes and then reports a full disk, like a disk filling mid-write. */
const fillsUpAfter = (real, keep) => ({
  writeFile: async (data) => {
    await real.write(data.subarray(0, Math.min(keep, data.byteLength)));
    throw errno('ENOSPC', 'no space left on device, write');
  },
  sync: () => real.sync(),
  close: () => real.close(),
  truncate: (n) => real.truncate(n),
});

async function attempt(label, target, data, saveIo) {
  try {
    await writeFileSafely(target, data, saveIo);
    return { ok: true, label };
  } catch (err) {
    return { ok: false, label, err };
  }
}

// --- a save that works ------------------------------------------------------
{
  const dir = folder();
  const file = path.join(dir, 'invoice.pdf');
  writeFileSync(file, original);
  const before = sha(readFileSync(file));
  const result = await attempt('save', file, bigger, io());
  check('an ordinary save succeeds', result.ok, result.err?.message);
  check('an ordinary save puts the new document on disk', sha(readFileSync(file)) === sha(bigger));
  check('an ordinary save changes the file it was given', before !== sha(bigger));
  check('an ordinary save leaves no temporary file behind', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('a save that works replaces the document and leaves nothing else');
}

// --- the disk fills while the temporary file is being written ---------------
// This is the audit's repro: the bytes that don't fit are the new version's.
{
  const dir = folder();
  const file = path.join(dir, 'invoice.pdf');
  writeFileSync(file, original);
  const before = sha(readFileSync(file));
  const full = io({
    open: async (p, flags) => {
      const handle = await fs.open(p, flags);
      return p.endsWith('.tmp') ? fillsUpAfter(handle, 4096) : handle;
    },
  });
  const result = await attempt('full-disk', file, bigger, full);
  check('a disk that fills during the save fails the save', !result.ok && result.err?.code === 'ENOSPC', result.err?.message);
  check('the document on disk is byte for byte what it was', sha(readFileSync(file)) === before);
  check('the document on disk is still the old size', readFileSync(file).length === original.length);
  check('the half-written temporary file is gone', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('a full disk during the save leaves the original document untouched');

  // and once there is room again, saving the same document works
  const retry = await attempt('retry', file, bigger, io());
  check('a retry once there is room succeeds', retry.ok, retry.err?.message);
  check('the retry writes the new document', sha(readFileSync(file)) === sha(bigger));
  check('the retry leaves no temporary file behind', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('saving again after the disk is freed works');
}

// --- the disk is too full to add the temporary file at all -----------------
{
  const dir = folder();
  const file = path.join(dir, 'invoice.pdf');
  writeFileSync(file, original);
  const before = sha(readFileSync(file));
  const result = await attempt('no-temp', file, bigger, io({ open: async () => { throw errno('ENOSPC', 'no space left on device, open'); } }));
  check('no room for the temporary file fails the save', !result.ok && result.err?.code === 'ENOSPC', result.err?.message);
  check('no room for the temporary file leaves the document alone', sha(readFileSync(file)) === before);
  check('no room for the temporary file leaves nothing behind', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('a disk with no room even for the temporary file leaves the document untouched');
}

// --- the rename onto the document will not happen --------------------------
{
  const dir = folder();
  const file = path.join(dir, 'invoice.pdf');
  writeFileSync(file, original);
  const before = sha(readFileSync(file));
  const result = await attempt('rename', file, bigger, io({ rename: async () => { throw errno('EBUSY', 'resource busy or locked'); } }));
  check('a rename that fails fails the save', !result.ok && result.err?.code === 'EBUSY', result.err?.message);
  check('a rename that fails leaves the document alone', sha(readFileSync(file)) === before);
  check('a rename that fails does not write into the document', readFileSync(file).length === original.length);
  check('a rename that fails leaves no temporary file behind', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('a save that cannot put the new file in place leaves the document untouched');
}

// --- a folder that takes no new file, but lets the file itself change -------
// The Flatpak file chooser hands over a file, not the folder around it.
{
  const dir = folder();
  const file = path.join(dir, 'handover.pdf');
  writeFileSync(file, original);
  chmodSync(file, 0o666);
  chmodSync(dir, 0o555);
  const result = await attempt('handover', file, bigger, io());
  chmodSync(dir, 0o755);
  check('a file whose folder takes no new file can still be saved', result.ok, result.err?.message);
  check('that save writes the new document', sha(readFileSync(file)) === sha(bigger));
  check('that save leaves no temporary file behind', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('a file handed over without its folder can still be saved');
}

// --- that same in-place save, with a disk that has no room ------------------
{
  const dir = folder();
  const file = path.join(dir, 'handover.pdf');
  writeFileSync(file, original);
  chmodSync(file, 0o666);
  chmodSync(dir, 0o555);
  const before = sha(readFileSync(file));
  const noRoom = io({ statfs: async () => ({ bavail: 0, bsize: 4096, blocks: 0, bfree: 0, ffree: 0, files: 0, type: 0 }) });
  const result = await attempt('handover-full', file, bigger, noRoom);
  chmodSync(dir, 0o755);
  check('an in-place save with no room fails', !result.ok && result.err?.code === 'ENOSPC', result.err?.message);
  check('an in-place save with no room does not touch the document', sha(readFileSync(file)) === before);
  check('an in-place save with no room does not truncate it', readFileSync(file).length === original.length);
  ok('an in-place save that knows there is no room never touches the document');
}

// --- that same in-place save, failing part way through the write -----------
{
  const dir = folder();
  const file = path.join(dir, 'handover.pdf');
  writeFileSync(file, original);
  chmodSync(file, 0o666);
  chmodSync(dir, 0o555);
  const before = sha(readFileSync(file));
  const fillsUp = io({
    open: async (p, flags) => {
      const handle = await fs.open(p, flags);
      return flags === 'r+' ? fillsUpAfter(handle, 2000) : handle;
    },
  });
  const result = await attempt('handover-midwrite', file, bigger, fillsUp);
  chmodSync(dir, 0o755);
  check('an in-place save that fails part way fails', !result.ok && result.err?.code === 'ENOSPC', result.err?.message);
  check('the bytes that were there are put back', sha(readFileSync(file)) === before);
  check('the file is the size it was', readFileSync(file).length === original.length);
  ok('an in-place save that fails part way puts the old bytes back');
}

// --- a folder InkLeaf may only read ---------------------------------------
// Nothing can be written and nothing should be: the window turns this into Save As.
{
  const dir = folder();
  const file = path.join(dir, 'read-only.pdf');
  writeFileSync(file, original);
  // the folder takes no new file and the document itself is not writable
  chmodSync(file, 0o444);
  chmodSync(dir, 0o555);
  const before = sha(readFileSync(file));
  const result = await attempt('read-only', file, bigger, io());
  chmodSync(file, 0o644);
  chmodSync(dir, 0o755);
  check('a folder that can only be read reports the read-only folder', !result.ok && String(result.err?.message).includes(READ_ONLY_FOLDER), result.err?.message);
  check('a folder that can only be read leaves the document alone', sha(readFileSync(file)) === before);
  check('a folder that can only be read leaves nothing behind', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('a folder that can only be read asks for Save As and changes nothing');
}

// --- Save As onto a file that already exists, failing mid-write ------------
// An existing file at the chosen name must survive a Save As that can't finish.
{
  const dir = folder();
  const existing = path.join(dir, 'existing.pdf');
  writeFileSync(existing, original);
  const before = sha(readFileSync(existing));
  const fillsUp = io({
    open: async (p, flags) => {
      const handle = await fs.open(p, flags);
      return p.endsWith('.tmp') ? fillsUpAfter(handle, 3000) : handle;
    },
  });
  const result = await attempt('save-as', existing, bigger, fillsUp);
  check('a Save As that fails part way fails', !result.ok && result.err?.code === 'ENOSPC', result.err?.message);
  check('the file that was already at that name survives', sha(readFileSync(existing)) === before);
  check('the file at that name is not half-written', readFileSync(existing).length === original.length);
  check('a failed Save As leaves no temporary file behind', leftBehind(dir).length === 0, leftBehind(dir).join(','));
  ok('a Save As that cannot finish leaves an existing file at that name untouched');
}

// --- Save As onto a name that does not exist yet --------------------------
{
  const dir = folder();
  const fresh = path.join(dir, 'new.pdf');
  const fillsUp = io({
    open: async (p, flags) => {
      const handle = await fs.open(p, flags);
      return p.endsWith('.tmp') ? fillsUpAfter(handle, 1000) : handle;
    },
  });
  const result = await attempt('save-as-new', fresh, bigger, fillsUp);
  check('a Save As that fails part way fails', !result.ok && result.err?.code === 'ENOSPC', result.err?.message);
  check('a failed Save As leaves no half-written file at the new name', readdirSync(dir).length === 0, readdirSync(dir).join(','));
  ok('a Save As that cannot finish leaves no partial file at the new name');
}

console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
