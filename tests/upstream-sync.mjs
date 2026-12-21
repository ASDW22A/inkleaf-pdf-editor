// SPDX-License-Identifier: GPL-3.0-or-later
// The upstream sync, which must never be quietly green.
//
// It reported success on 21 December while bringing nothing: upstream 3.5.0
// conflicted with this fork, the workflow warned, aborted and exited 0. This
// runs scripts/upstream-sync.sh against real throwaway git repositories, each
// one a base commit that both the fork and upstream then change, and checks
// what it does with every kind of divergence.
//
//   node tests/upstream-sync.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/upstream-sync.sh');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
const WASM_OURS = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 2, 3]);
const WASM_THEIRS = Buffer.from([0, 97, 115, 109, 9, 9, 9, 9, 7, 7, 7]);

function base() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-base-'));
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src/renderer'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'core/prebuilt'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/renderer/app.ts'), 'base\n');
  fs.writeFileSync(path.join(dir, 'core/prebuilt/inkleaf_core.wasm'), WASM_OURS);
  fs.writeFileSync(path.join(dir, '.github/workflows/build-snap.yml'), 'snap\n');
  fs.writeFileSync(path.join(dir, 'snapcraft.yaml'), 'name: x\n');
  fs.writeFileSync(path.join(dir, 'exclude.txt'), 'snapcraft.yaml\n.github/workflows/build-snap.yml\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return dir;
}

/** A fork and an upstream that both moved on from the same base commit. */
function pair(forkChanges = {}, upstreamChanges = {}) {
  const b = base();
  const fork = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-fork-'));
  fs.cpSync(b, fork, { recursive: true });
  const upstream = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-upstream-'));
  fs.cpSync(b, upstream, { recursive: true });
  const commit = (dir, changes, message) => {
    for (const [file, text] of Object.entries(changes)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', message);
  };
  // this fork ships Windows only: the excluded paths are already gone from it
  for (const file of ['snapcraft.yaml', '.github/workflows/build-snap.yml']) fs.rmSync(path.join(fork, file), { force: true });
  git(fork, 'add', '-A');
  git(fork, 'commit', '-qm', 'Windows only');
  if (Object.keys(forkChanges).length) commit(fork, forkChanges, 'ours');
  commit(upstream, upstreamChanges, 'upstream');
  return { fork, upstream };
}

function run({ fork, upstream }, env = {}) {
  git(fork, 'fetch', '-q', upstream, 'main:refs/remotes/up/main');
  const sha = git(fork, 'rev-parse', 'refs/remotes/up/main');
  const r = spawnSync('bash', [script, sha, 'exclude.txt', 'upstream-sync'], {
    cwd: fork, env: { ...GIT_ENV, ...env }, encoding: 'utf8',
  });
  return { ...r, branch: git(fork, 'branch', '--list', 'upstream-sync') };
}

// --- a change that merges cleanly -------------------------------------------------
{
  const p = pair({}, { 'docs/NEW.md': 'upstream notes\n' });
  const r = run(p);
  check('a clean upstream change merges and exits 0', r.status === 0, r.stderr);
  check('and it lands on the sync branch', r.branch !== '' && fs.existsSync(path.join(p.fork, 'docs/NEW.md')), r.branch);
}

// --- upstream touching a path this fork keeps out ---------------------------------
{
  const p = pair({}, { 'snapcraft.yaml': 'name: upstream\n' });
  const r = run(p);
  check('a path we exclude is not a conflict', r.status === 0, r.stderr);
  check('and it stays out of the tree', !fs.existsSync(path.join(p.fork, 'snapcraft.yaml')), 'snapcraft.yaml came back');
}

// --- upstream changing a file we also changed -------------------------------------
{
  const p = pair({ 'src/renderer/app.ts': 'ours\n' }, { 'src/renderer/app.ts': 'theirs\n' });
  const r = run(p);
  check('a conflict on a file we own fails the run', r.status === 1, `exit ${r.status}`);
  check('and it names the file', /src\/renderer\/app\.ts/.test(r.stderr), r.stderr.slice(0, 200));
  check('and leaves no sync branch behind', r.branch === '', r.branch);
  check('and the fork is as it was', fs.readFileSync(path.join(p.fork, 'src/renderer/app.ts'), 'utf8') === 'ours\n');
}

// --- the core wasm, which is a binary ---------------------------------------------
{
  const p = pair({ 'core/prebuilt/inkleaf_core.wasm': Buffer.from([0, 97, 115, 109, 5, 5, 5]) }, { 'core/prebuilt/inkleaf_core.wasm': WASM_THEIRS });
  const r = run(p, { UPSTREAM_SYNC_REBUILD: "printf 'rebuilt\\n' > core/prebuilt/inkleaf_core.wasm" });
  check('a wasm conflict is rebuilt, not taken from upstream', r.status === 0, r.stderr);
  check('and the rebuilt file is the one on the branch', fs.readFileSync(path.join(p.fork, 'core/prebuilt/inkleaf_core.wasm'), 'utf8') === 'rebuilt\n', fs.readFileSync(path.join(p.fork, 'core/prebuilt/inkleaf_core.wasm'), 'utf8'));
}

{
  const p = pair({ 'core/prebuilt/inkleaf_core.wasm': Buffer.from([0, 97, 115, 109, 5, 5, 5]) }, { 'core/prebuilt/inkleaf_core.wasm': WASM_THEIRS });
  const r = run(p, { UPSTREAM_SYNC_REBUILD: 'false' });
  check('a wasm that cannot be rebuilt fails the run', r.status === 1, `exit ${r.status}`);
  check('and says why', /could not be rebuilt/.test(r.stderr), r.stderr.slice(0, 200));
  check('and it is not upstream\'s copy', fs.readFileSync(path.join(p.fork, 'core/prebuilt/inkleaf_core.wasm')).equals(Buffer.from([0, 97, 115, 109, 5, 5, 5])), 'the wasm changed');
}

// --- the wasm conflicted, and so did the script that rebuilds it ------------------
// The real run on 21 December had both: scripts/build.mjs conflicted, so the
// rebuild died on its conflict markers, and the run answered "the core wasm
// conflicted and could not be rebuilt" while 69 paths conflicted and none of them
// was named. The rebuild here fails the way the real one does when the script it
// runs is conflicted, and the paths must come first.
{
  const p = pair(
    { 'core/prebuilt/inkleaf_core.wasm': Buffer.from([0, 97, 115, 109, 5, 5, 5]), 'scripts/build.mjs': 'ours\n' },
    { 'core/prebuilt/inkleaf_core.wasm': WASM_THEIRS, 'scripts/build.mjs': 'theirs\n' },
  );
  const r = run(p, {
    // fails the way node does on a file full of conflict markers: a non-zero
    // status, not an exit that would take the whole script with it
    UPSTREAM_SYNC_REBUILD: "if grep -q '^<<<<<<<' scripts/build.mjs; then false; else touch rebuilt.marker; fi",
  });
  check('a conflicted build script fails the run', r.status === 1, `exit ${r.status}`);
  check(
    'and it is listed as a conflict to resolve by hand',
    /Upstream conflicts this fork must resolve by hand/.test(r.stderr) && /^ {2}scripts\/build\.mjs$/m.test(r.stderr),
    r.stderr.slice(0, 300),
  );
  check('and the wasm is not blamed for it', !/could not be rebuilt/.test(r.stderr), r.stderr.slice(0, 300));
  check('and the rebuild is never attempted', !fs.existsSync(path.join(p.fork, 'rebuilt.marker')), 'the rebuild ran with a conflicted script');
  check('and it leaves no sync branch behind', r.branch === '', r.branch);
}

// --- nothing new upstream ---------------------------------------------------------
{
  const p = pair({ 'docs/ours.md': 'x\n' }, { 'docs/theirs.md': 'y\n' });
  const r = run({ fork: p.fork, upstream: p.fork });
  check('nothing new upstream exits 0 and touches nothing', r.status === 0 && r.branch === '', `${r.status} ${r.branch}`);
}

// --- the workflow runs this script, and no longer merges by itself -----------------
{
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/upstream-sync.yml'), 'utf8');
  check('the workflow calls the script', /scripts\/upstream-sync\.sh/.test(workflow), 'no call to the script');
  check('and does not merge on its own', !/git merge/.test(workflow), 'the workflow still merges by itself');
  check('and has no conflict branch of its own', !/conflicts=true/.test(workflow), 'the workflow still has its own conflict branch');
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
