// SPDX-License-Identifier: GPL-3.0-or-later
// How many bytes an update will actually pull. electron-updater patches the
// installer it already has: it keeps the blocks whose checksum is unchanged
// and fetches only the rest. That arithmetic lives here, apart from the
// updater and the network, so it can be checked with numbers.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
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

export type EstimateDeps = {
  /** Where electron-updater keeps the installer it downloaded last time. */
  cacheDir: string;
  /** The release's blockmap URLs: the old one and the new one. */
  blockMapUrls: () => Promise<[URL, URL]>;
  /** Reads a URL, so a test can answer without a network. */
  fetchBytes: (url: URL) => Promise<Uint8Array>;
};

/**
 * What the update will really fetch: the blocks whose checksum changed since
 * the installer the app already has, plus the blockmap it has to read to know
 * that. Null when it cannot tell, and then the offer shows the whole file's
 * size, which is what will be downloaded.
 *
 * The old blockmap is on disk after an in-app update, and only then; without
 * it, it is read from the release like the new one. Both reads are the same
 * files the download itself reads to plan its ranges, so an update he accepts
 * pays nothing extra for knowing this.
 */
export async function estimateDownload(deps: EstimateDeps): Promise<number | null> {
  // nothing cached to patch: the whole file is the honest number
  let cached: string[] = [];
  try {
    cached = readdirSync(deps.cacheDir).filter((name) => name.toLowerCase().endsWith('.exe'));
  } catch {
    return null;
  }
  if (!cached.length) return null;
  let urls: [URL, URL];
  try {
    urls = await deps.blockMapUrls();
  } catch {
    return null;
  }
  try {
    const newBytes = await deps.fetchBytes(urls[1]);
    const next = readBlockMap(newBytes);
    if (!next) return null;
    let cachedMap: Uint8Array | null = null;
    try {
      cachedMap = readFileSync(path.join(deps.cacheDir, 'current.blockmap'));
    } catch {
      cachedMap = null;
    }
    let prev = cachedMap ? readBlockMap(cachedMap) : null;
    let oldLength = 0;
    if (!prev) {
      // no usable blockmap on disk: read the old one from the release, which
      // costs its own bytes and is why the offer waits until it has them
      const oldBytes = await deps.fetchBytes(urls[0]);
      prev = readBlockMap(oldBytes);
      if (!prev) return null;
      oldLength = oldBytes.length;
    }
    return changedBytes(prev, next) + newBytes.length + oldLength;
  } catch {
    return null;
  }
}
