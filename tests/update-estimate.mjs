// SPDX-License-Identifier: GPL-3.0-or-later
// The estimate the update offer shows, driven through the code the app runs:
// a real cache directory with a real cached installer, real blockmaps served
// over a local HTTP server, and the same estimateDownload() that updates.ts
// calls. What is stubbed is only the release: two files on 127.0.0.1.
//
//   node --experimental-strip-types tests/update-estimate.mjs

import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { estimateDownload } from '../src/main/update-size.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${!ok && extra ? `: ${extra}` : ''}`);
  if (!ok) failures++;
};

// the app's installer is a few big blocks; this pair changes one and adds one
const oldMap = { version: '2', files: [{ name: 'file', offset: 0, checksums: ['aaa', 'bbb', 'ccc'], sizes: [100, 200, 300] }] };
const newMap = { version: '2', files: [{ name: 'file', offset: 0, checksums: ['aaa', 'zzz', 'ccc', 'ddd'], sizes: [100, 200, 300, 400] }] };
const oldBytes = gzipSync(JSON.stringify(oldMap));
const newBytes = gzipSync(JSON.stringify(newMap));
const CHANGED = 200 + 400;

const files = {
  '/old.blockmap': oldBytes,
  '/new.blockmap': newBytes,
  '/rubbish.blockmap': Buffer.from('not a blockmap at all'),
};
const server = createServer((req, res) => {
  const body = files[req.url];
  if (!body) {
    res.writeHead(404).end('no');
    return;
  }
  res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(body);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

/** A cache directory as electron-updater leaves it after an in-app update. */
function cache({ installer = true, blockmap = 'good', size = 600, name = 'installer.exe' } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'inkleaf-estimate-'));
  mkdirSync(dir, { recursive: true });
  if (installer) writeFileSync(path.join(dir, name), Buffer.alloc(size, 7));
  if (blockmap === 'good') writeFileSync(path.join(dir, 'current.blockmap'), oldBytes);
  if (blockmap === 'rubbish') writeFileSync(path.join(dir, 'current.blockmap'), Buffer.from('not a blockmap'));
  return dir;
}
const urls = (oldPath = '/old.blockmap', newPath = '/new.blockmap') =>
  async () => [new URL(`${base}${oldPath}`), new URL(`${base}${newPath}`)];
const overHttp = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(String(res.status));
  return new Uint8Array(await res.arrayBuffer());
};

{
  const got = await estimateDownload({ cacheDir: cache(), blockMapUrls: urls(), fetchBytes: overHttp });
  check('a cached installer gives the patched size', got === CHANGED + newBytes.length, JSON.stringify({ got, want: CHANGED + newBytes.length }));
  check('and it is far smaller than the whole file', got !== null && got < 2000, String(got));
}
{
  const got = await estimateDownload({ cacheDir: cache({ blockmap: 'none' }), blockMapUrls: urls(), fetchBytes: overHttp });
  check('without the cached blockmap there is no estimate, because the patch cannot be planned', got === null, JSON.stringify({ got }));
}
{
  const got = await estimateDownload({ cacheDir: cache({ blockmap: 'rubbish' }), blockMapUrls: urls(), fetchBytes: overHttp });
  check('a corrupt cached blockmap is no estimate', got === null, JSON.stringify({ got }));

  // the installer the blockmap describes, or nothing: a Setup.exe dropped in by
  // hand is not the file electron-updater patches, and a cache whose installer
  // is another size than its blockmap describes cannot be patched either
  const hand = await estimateDownload({ cacheDir: cache({ name: 'Inkleaf-Setup.exe' }), blockMapUrls: urls(), fetchBytes: overHttp });
  check('a hand-installed Setup.exe in the cache is not a patchable installer', hand === null, JSON.stringify(hand));
  const wrongSize = await estimateDownload({ cacheDir: cache({ size: 5000 }), blockMapUrls: urls(), fetchBytes: overHttp });
  check('an installer the blockmap does not describe is no estimate', wrongSize === null, JSON.stringify(wrongSize));
}
{
  const got = await estimateDownload({ cacheDir: cache({ installer: false }), blockMapUrls: urls(), fetchBytes: overHttp });
  check('with no cached installer there is no estimate', got === null, JSON.stringify(got));
  const missing = await estimateDownload({ cacheDir: path.join(os.tmpdir(), 'inkleaf-no-such-dir'), blockMapUrls: urls(), fetchBytes: overHttp });
  check('a cache directory that does not exist is no estimate either', missing === null, JSON.stringify(missing));
}
{
  const got = await estimateDownload({ cacheDir: cache(), blockMapUrls: urls('/old.blockmap', '/nothing-here.blockmap'), fetchBytes: overHttp });
  check('a blockmap the release does not have is no estimate', got === null, JSON.stringify(got));
  const rubbish = await estimateDownload({ cacheDir: cache(), blockMapUrls: urls('/old.blockmap', '/rubbish.blockmap'), fetchBytes: overHttp });
  check('a blockmap that does not parse is no estimate', rubbish === null, JSON.stringify(rubbish));
  const offline = await estimateDownload({ cacheDir: cache(), blockMapUrls: urls(), fetchBytes: async () => { throw new Error('offline'); } });
  check('a network that fails is no estimate', offline === null, JSON.stringify(offline));
}
{
  const got = await estimateDownload({ cacheDir: cache(), blockMapUrls: async () => { throw new Error('no feed'); }, fetchBytes: overHttp });
  check('a provider that cannot answer is no estimate', got === null, JSON.stringify(got));
}

server.close();
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
