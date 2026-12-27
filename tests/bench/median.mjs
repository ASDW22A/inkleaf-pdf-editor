// SPDX-License-Identifier: GPL-3.0-or-later
// Turns several bench runs into one baseline: the median of each metric.
//
//   node tests/bench/median.mjs tests/bench/baseline.json tests/bench/results-before1.json tests/bench/results-before2.json tests/bench/results-before3.json
//
// A single run is one sample of a runner that moves: the same commit measured
// 3006, 4268 and 654 ms to a usable window. The baseline the gate compares
// against is the median of three, so it is the code's number and not the
// runner's mood.

import fs from 'node:fs';

const [outFile, ...inFiles] = process.argv.slice(2);
if (!outFile || inFiles.length < 3) {
  console.error('usage: node tests/bench/median.mjs <out.json> <run1.json> <run2.json> <run3.json> [...]');
  process.exit(2);
}

const runs = inFiles.map((file) => {
  if (!fs.existsSync(file)) {
    console.error(`${file} does not exist.`);
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
});

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const out = {};
const keys = new Set(runs.flatMap((run) => Object.entries(run).filter(([, v]) => typeof v === 'number').map(([k]) => k)));
for (const key of keys) {
  const values = runs.map((run) => run[key]).filter((v) => typeof v === 'number');
  if (values.length < runs.length) {
    console.error(`${key} is missing from ${runs.length - values.length} of the runs: record the baseline again rather than averaging a gap.`);
    process.exit(2);
  }
  out[key] = Math.round(median(values));
}
if (!Object.keys(out).length) {
  console.error('the runs hold no numbers.');
  process.exit(2);
}
fs.writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`);
console.log(`wrote ${outFile} from ${runs.length} runs: ${Object.keys(out).length} metrics, each a median.`);
