// SPDX-License-Identifier: GPL-3.0-or-later
// The gate: compare a fresh benchmark run with the committed baseline and fail
// the build when a number got worse. A change to a hot path has to move its own
// number and leave every other number alone, so this is what decides whether a
// change lands.
//
//   xvfb-run -a node tests/bench/bench.mjs after      # writes results-after.json
//   node tests/bench/gate.mjs tests/bench/baseline.json tests/bench/results-after.json
//
// Rules, per metric in the baseline:
//   - a timing (ms) may not grow by more than TOLERANCE (default 5%);
//   - a long-task count may not grow at all;
//   - a memory figure (MB) may not grow by more than MEMORY_TOLERANCE (2%).
// A metric named in --allow may move: the reason is printed, so an intended
// trade is visible in the log instead of being quietly tolerated. Everything in
// --expect-improved has to actually improve by its stated factor, so a plan item
// cannot claim a win the instrument does not show.
//
// Exit code 0 when everything holds, 1 when anything regressed or missed.

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const list = (name) => {
  const raw = flag(name, '');
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
};

const baselinePath = args[0];
const runPath = args[1];
if (!baselinePath || !runPath) {
  console.error('usage: node tests/bench/gate.mjs <baseline.json> <run.json> [--allow "metric=reason"] [--expect-improved "metric=factor"]');
  process.exit(2);
}

const tolerance = Number(flag('--tolerance', '5')) / 100;
const memoryTolerance = Number(flag('--memory-tolerance', '2')) / 100;
const allowed = new Map(list('--allow').map((entry) => {
  const [name, ...reason] = entry.split('=');
  return [name.trim(), reason.join('=').trim() || 'allowed'];
}));
const expected = new Map(list('--expect-improved').map((entry) => {
  const [name, factor] = entry.split('=');
  return [name.trim(), Number(factor)];
}));

const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
const run = JSON.parse(fs.readFileSync(runPath, 'utf8'));

// A gate over an empty run passes everything, which is the worst thing it can
// do. Refuse instead of reporting a green tick that measured nothing.
const measuredInRun = Object.values(run).filter((v) => typeof v === 'number').length;
const measuredInBaseline = Object.values(baseline).filter((v) => typeof v === 'number').length;
if (!measuredInRun) {
  console.error(`gate: ${runPath} holds no numbers, so there is nothing to compare. Refusing to pass it.`);
  process.exit(2);
}
if (!measuredInBaseline) {
  console.error(`gate: ${baselinePath} holds no numbers, so there is nothing to compare against. Refusing to pass it.`);
  process.exit(2);
}

const isCount = (name) => /long tasks|worst long task/i.test(name);
const isMemory = (name) => /memory/i.test(name) || /\(MB\)/i.test(name);

const failures = [];
const lines = [];
for (const [name, before] of Object.entries(baseline)) {
  if (typeof before !== 'number') continue;
  if (!(name in run)) {
    failures.push(`${name}: missing from this run`);
    lines.push(`  ✗ ${name.padEnd(38)} ${String(before).padStart(7)} → not measured`);
    continue;
  }
  const after = run[name];
  const ratio = before === 0 ? (after === 0 ? 1 : Infinity) : after / before;
  const pct = before === 0 ? '—' : `${((ratio - 1) * 100).toFixed(1)}%`;
  const want = expected.get(name);
  let ok;
  if (want) ok = ratio <= 1 / want;
  else if (allowed.has(name)) ok = true;
  else if (isCount(name)) ok = after <= before;
  else if (isMemory(name)) ok = ratio <= 1 + memoryTolerance;
  else ok = ratio <= 1 + tolerance;
  if (!ok) failures.push(`${name}: ${before} → ${after} (${pct})${want ? `, wanted ${want}× better` : ''}`);
  const mark = ok ? '✓' : '✗';
  const note = want ? `  target ${want}× better` : allowed.has(name) ? `  allowed: ${allowed.get(name)}` : '';
  lines.push(`  ${mark} ${name.padEnd(38)} ${String(before).padStart(7)} → ${String(after).padStart(7)}  ${pct.padStart(7)}${note}`);
}

for (const name of Object.keys(run)) {
  if (!(name in baseline) && !name.startsWith('  ')) lines.push(`  · ${name.padEnd(38)} new: ${run[name]}`);
}

console.log(`gate: ${path.basename(runPath)} against ${path.basename(baselinePath)}`);
for (const line of lines) console.log(line);
if (failures.length) {
  console.log(`\n${failures.length} metric${failures.length === 1 ? '' : 's'} regressed:`);
  for (const failure of failures) console.log(`  - ${failure}`);
  process.exit(1);
}
console.log('\nevery metric held.');
