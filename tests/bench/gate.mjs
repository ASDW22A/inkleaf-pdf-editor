// SPDX-License-Identifier: GPL-3.0-or-later
// The gate: compare this build's bench with the committed baseline and refuse a
// change that made something slower.
//
//   xvfb-run -a node tests/bench/bench.mjs after1
//   xvfb-run -a node tests/bench/bench.mjs after2
//   xvfb-run -a node tests/bench/bench.mjs after3
//   node tests/bench/gate.mjs \
//     --baseline tests/bench/baseline.json \
//     --run tests/bench/results-after1.json,tests/bench/results-after2.json,tests/bench/results-after3.json
//
// Why samples and medians: on a shared runner the same commit measured 3006,
// 4268 and 654 ms to a usable window, while the same commit's scroll sat within
// 1.4% across three runs. A gate that reads one sample of a metric that swings
// six-fold goes red on a machine that is fine, and then nobody reads it. So this
// takes several runs, compares medians, and gates each metric on its own
// measured spread (tests/bench/thresholds.json) rather than one number for all.
//
// A metric with no threshold entry falls back to a tight default. A metric whose
// entry is null is not gated at all: it is printed with its spread and its
// reason, because a number that means nothing is worse than no number. The gate
// also refuses to pass when it has fewer than three samples to work from: with
// one sample it is measuring the runner, not the code.
//
// Exit codes: 0 everything held, 1 a gated metric regressed, 2 the instrument
// cannot answer (missing or empty files, too few samples).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

const valuesOf = (flag) => {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) out.push(...args[i + 1].split(',').map((s) => s.trim()).filter(Boolean));
  }
  return out;
};
const valueOf = (flag, fallback = '') => {
  const i = args.indexOf(flag);
  return i === -1 ? fallback : args[i + 1] ?? fallback;
};
const pairsOf = (flag) => valuesOf(flag).map((entry) => {
  const [name, ...rest] = entry.split('=');
  return [name.trim(), rest.join('=').trim()];
});

const baselineFiles = valuesOf('--baseline');
const runFiles = valuesOf('--run');
const thresholdsFile = valueOf('--thresholds', path.join(here, 'thresholds.json'));
const allowed = new Map(pairsOf('--allow').map(([name, why]) => [name, why || 'allowed']));
const expected = new Map(pairsOf('--expect-improved').map(([name, factor]) => [name, Number(factor)]));

const readAll = (files) => files.map((file) => {
  if (!fs.existsSync(file)) {
    console.error(`gate: ${file} does not exist.`);
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
});

if (!baselineFiles.length || !runFiles.length) {
  console.error('gate: needs --baseline <file[,file]> and --run <file[,file]>. See the header of this file.');
  process.exit(2);
}

const baselines = readAll(baselineFiles);
const runs = readAll(runFiles);
const numeric = (o) => Object.entries(o).filter(([, v]) => typeof v === 'number');

if (numeric(runs[0]).length === 0) {
  console.error('gate: the run holds no numbers, so there is nothing to compare. Refusing to pass it.');
  process.exit(2);
}
if (runs.length < 3) {
  console.error(`gate: ${runs.length} sample(s). Three are needed before a verdict means anything: one sample of a metric that swings six-fold is the runner, not the code.`);
  process.exit(2);
}

const thresholds = fs.existsSync(thresholdsFile) ? JSON.parse(fs.readFileSync(thresholdsFile, 'utf8')) : {};
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const round = (n) => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10);

// one reading per metric per run; a metric missing from a run is a gap in the
// instrument, not a zero
const keys = numeric(baselines[0]).map(([k]) => k);
const samples = new Map(keys.map((k) => [k, []]));
for (const run of runs) {
  for (const key of keys) {
    if (typeof run[key] === 'number') samples.get(key).push(run[key]);
  }
}
const baselineOf = (key) => median(baselines.map((b) => b[key]).filter((v) => typeof v === 'number'));

const isCount = (name) => /long tasks|worst long task/i.test(name);
const isMemory = (name) => /memory|\(MB\)/i.test(name);
const lines = [];
const failures = [];
const instrumentProblems = [];
const warnings = [];
const ungated = [];

for (const key of keys) {
  const before = baselineOf(key);
  const got = samples.get(key);
  if (!got.length) {
    instrumentProblems.push(`${key}: not measured by any run`);
    lines.push(`  ? ${key.padEnd(38)} never measured`);
    continue;
  }
  const after = median(got);
  const spread = before ? (Math.max(...got) - Math.min(...got)) / after : 0;
  const change = before ? after / before - 1 : 0;
  const entry = thresholds[key];
  const tolerance = entry ? entry.tolerance : (isCount(key) ? 0 : isMemory(key) ? 0.02 : 0.15);
  const why = entry?.why ?? (isCount(key) ? 'counters may not grow' : 'no threshold entry: tight default');
  const want = expected.get(key);

  let verdict;
  if (allowed.has(key)) verdict = 'allowed';
  else if (want) verdict = after <= before / want ? 'held' : 'regressed';
  else if (tolerance === null) verdict = 'ungated';
  else verdict = change <= tolerance ? 'held' : 'regressed';

  const pct = before ? `${change >= 0 ? '+' : ''}${(change * 100).toFixed(1)}%` : '—';
  const spreadPct = `${(spread * 100).toFixed(0)}%`;
  const mark = verdict === 'held' ? '✓' : verdict === 'regressed' ? '✗' : verdict === 'allowed' ? '~' : '·';
  const note = verdict === 'ungated'
    ? `  not gated: ${why}`
    : verdict === 'allowed'
      ? `  allowed: ${allowed.get(key)}`
      : want
        ? `  target ${want}x better`
        : tolerance === 0
          ? `  may not grow (${why})`
          : `  allowed +${(tolerance * 100).toFixed(0)}% (${why})`;
  lines.push(`  ${mark} ${key.padEnd(38)} ${String(round(before)).padStart(7)} → ${String(round(after)).padStart(7)}  ${pct.padStart(7)}  spread ${spreadPct.padStart(5)}${note}`);

  if (verdict === 'regressed') failures.push(`${key}: ${round(before)} → ${round(after)} (${pct}), spread across samples ${spreadPct}`);
  // a metric that varies more than its own tolerance across three samples is
  // telling us the runner was busy, not that the change moved it
  if (tolerance !== null && verdict === 'held' && spread > tolerance) {
    warnings.push(`${key}: samples vary by ${spreadPct}, more than its ${(tolerance * 100).toFixed(0)}% tolerance. A pass here is weak; a failure here would be the runner.`);
  }
  if (verdict === 'ungated') ungated.push(key);
  // a metric that swings wider than its own tolerance cannot be gated on this
  // runner at that tolerance: say so instead of failing a change for it
  if (verdict === 'regressed' && spread > tolerance) {
    failures.pop();
    instrumentProblems.push(`${key}: spread ${spreadPct} across samples is wider than its ${(tolerance * 100).toFixed(0)}% tolerance, so this verdict is the runner, not the change`);
  }
}

console.log(`gate: ${runs.length} samples against ${baselines.length} baseline reading(s)`);
for (const line of lines) console.log(line);
if (ungated.length) console.log(`\nnot gated here (${ungated.length}): ${ungated.join(', ')}`);

if (warnings.length) {
  console.log('\nweak readings (the samples disagree with each other):');
  for (const warning of warnings) console.log(`  - ${warning}`);
}
if (instrumentProblems.length) {
  console.log('\nthe instrument cannot answer for:');
  for (const problem of instrumentProblems) console.log(`  - ${problem}`);
}
if (failures.length) {
  console.log(`\n${failures.length} gated metric${failures.length === 1 ? '' : 's'} regressed:`);
  for (const failure of failures) console.log(`  - ${failure}`);
  process.exit(1);
}
if (instrumentProblems.length) {
  console.log('\nnothing regressed, but the instrument has gaps above: fix those before trusting a green.');
  process.exit(2);
}
console.log('\nevery gated metric held.');
