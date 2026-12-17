// SPDX-License-Identifier: GPL-3.0-or-later
// The arithmetic behind the number on the update chip: which blocks of the
// installer the app already has, and which it has to fetch. Checked with
// hand-made blockmaps, and with two real ones when they are given:
//
//   node tests/differential-size.mjs [old.blockmap] [new.blockmap]
//
// The real pair is what proves the estimate against a published release; the
// hand-made ones are what keep it honest in a test that needs no network.

import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { changedBytes, readBlockMap } from '../src/main/update-size.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${!ok && extra ? `: ${extra}` : ''}`);
  if (!ok) failures++;
};

const map = (checksums, sizes) => ({ files: [{ checksums, sizes }] });

const a = map(['aaa', 'bbb', 'ccc'], [100, 200, 300]);
check('an unchanged installer fetches nothing', changedBytes(a, a) === 0);
check('one changed block is one block fetched', changedBytes(a, map(['aaa', 'zzz', 'ccc'], [100, 200, 300])) === 200);
check('the blockmap is a set, so the order does not matter', changedBytes(a, map(['ccc', 'aaa', 'bbb'], [300, 100, 200])) === 0);
// a block whose contents changed has a new checksum and is counted at its new size
check('a block that grew is counted at its new size', changedBytes(a, map(['aaa', 'zzz', 'ccc'], [100, 900, 300])) === 900);
check('an entirely new file fetches all of it', changedBytes(a, map(['xxx', 'yyy'], [10, 20])) === 30);

const gz = gzipSync(Buffer.from(JSON.stringify(a)));
check('a gzipped blockmap reads', readBlockMap(gz)?.files[0].checksums.length === 3);
check('plain JSON reads too', readBlockMap(Buffer.from(JSON.stringify(a)))?.files[0].checksums.length === 3);
check('rubbish reads as nothing', readBlockMap(Buffer.from('not a blockmap')) === null);
check('a blockmap with no files reads as nothing', readBlockMap(gzipSync(Buffer.from('{"files":[]}'))) === null);

const [oldFile, newFile] = process.argv.slice(2);
if (oldFile && newFile) {
  const prev = readBlockMap(readFileSync(oldFile));
  const next = readBlockMap(readFileSync(newFile));
  check('both published blockmaps read', !!prev && !!next);
  if (prev && next) {
    const changed = changedBytes(prev, next);
    const whole = next.files[0].sizes.reduce((sum, n) => sum + n, 0);
    // the same answer, counted a second way: every block of the new file whose
    // checksum is absent from the old one
    let byHand = 0;
    const have = new Set(prev.files[0].checksums);
    next.files[0].checksums.forEach((c, i) => { if (!have.has(c)) byHand += next.files[0].sizes[i]; });
    console.log(`    blocks: ${prev.files[0].checksums.length} old, ${next.files[0].checksums.length} new`);
    console.log(`    the patch fetches ${changed} bytes of ${whole} (${((changed / whole) * 100).toFixed(2)}%)`);
    check('the two ways of counting agree', changed === byHand);
    check('a patch is smaller than the whole file', changed > 0 && changed < whole);
  }
} else {
  console.log('  (no blockmap pair given: the real-release check did not run)');
}

console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
