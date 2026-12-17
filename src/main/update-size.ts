// SPDX-License-Identifier: GPL-3.0-or-later
// How many bytes an update will actually pull. electron-updater patches the
// installer it already has: it keeps the blocks whose checksum is unchanged
// and fetches only the rest. That arithmetic lives here, apart from the
// updater and the network, so it can be checked with numbers.

import { gunzipSync } from 'node:zlib';

export type BlockMap = { files: { checksums: string[]; sizes: number[] }[] };

/**
 * A blockmap as electron-updater stores and serves it: gzipped JSON. Plain
 * JSON is accepted too, because a hand-made one is easier to read in a test.
 */
export function readBlockMap(bytes: Uint8Array): BlockMap | null {
  let text: string;
  try {
    text = gunzipSync(bytes).toString('utf8');
  } catch {
    text = Buffer.from(bytes).toString('utf8');
  }
  try {
    const parsed = JSON.parse(text) as BlockMap;
    const file = parsed?.files?.[0];
    if (!file || !Array.isArray(file.checksums) || !Array.isArray(file.sizes)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Bytes in `next` that are not already in `prev`: the blocks a patch fetches. */
export function changedBytes(prev: BlockMap, next: BlockMap): number {
  const have = new Set(prev.files[0].checksums);
  const file = next.files[0];
  let total = 0;
  for (let i = 0; i < file.checksums.length; i++) {
    if (!have.has(file.checksums[i])) total += file.sizes[i] ?? 0;
  }
  return total;
}
