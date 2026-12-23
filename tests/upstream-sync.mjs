// SPDX-License-Identifier: GPL-3.0-or-later
// The upstream sync, which must never be quietly green.
//
// It reported success on 21 December while bringing nothing: upstream 3.5.0
// conflicted with this fork, the workflow warned, aborted and exited 0. This
// runs scripts/upstream-sync.sh against real throwaway git repositories, each
// one a base commit that both the fork and upstream then change, and checks
// what it does with every kind of divergence. It then runs the workflow's own
// steps, with a stand-in `gh`, so the pull request that a conflict opens is
// checked as a payload and not just as YAML text.
//
//   node tests/upstream-sync.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/upstream-sync.sh');
const workflowFile = path.join(root, '.github/workflows/upstream-sync.yml');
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
  // the workflow runs these from the repository root
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  for (const name of ['upstream-sync.sh', 'upstream-sync-pr.sh']) {
    const to = path.join(dir, 'scripts', name);
    fs.copyFileSync(path.join(root, 'scripts', name), to);
    fs.chmodSync(to, 0o755);
  }
  fs.writeFileSync(path.join(dir, 'package.json'), '{\n  "version": "1.0.0"\n}\n');
  fs.writeFileSync(path.join(dir, 'src/renderer/app.ts'), 'base\n');
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs/old.md'), 'old\n');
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
  const conflicts = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sync-out-')), 'conflicts.txt');
  fs.writeFileSync(conflicts, '');
  const r = spawnSync('bash', [script, sha, 'exclude.txt', 'upstream-sync'], {
    cwd: fork, env: { ...GIT_ENV, ...env, UPSTREAM_SYNC_CONFLICTS_FILE: conflicts }, encoding: 'utf8',
  });
  return {
    ...r,
    sha,
    conflicts: fs.readFileSync(conflicts, 'utf8').split('\n').filter(Boolean),
    branch: git(fork, 'branch', '--list', 'upstream-sync'),
    show: (ref, file) => spawnSync('git', ['show', `${ref}:${file}`], { cwd: fork, env: GIT_ENV, encoding: 'utf8' }).stdout,
  };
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
// This used to throw the whole sync away. Now the branch keeps what applied
// cleanly, holds the conflicted path at this fork's version, and exits 2 so the
// workflow pushes it and opens the pull request before the run goes red.
{
  const p = pair({ 'src/renderer/app.ts': 'ours\n' }, { 'src/renderer/app.ts': 'theirs\n', 'docs/NEW.md': 'upstream notes\n' });
  const mainSha = git(p.fork, 'rev-parse', 'HEAD');
  const r = run(p);
  check('a conflict on a file we own exits 2, not 0', r.status === 2, `exit ${r.status}`);
  check('and it names the file', /src\/renderer\/app\.ts/.test(r.stderr), r.stderr.slice(0, 300));
  check('and it says what applied cleanly is on the branch', /applied cleanly/.test(r.stderr), r.stderr.slice(0, 300));
  check('and it leaves a sync branch to push', r.branch !== '', 'no branch');
  check('and the branch carries a merge commit', git(p.fork, 'rev-list', '--parents', '-n', '1', 'upstream-sync').split(' ').length === 3);
  check('and what applied cleanly is on it', r.show('upstream-sync', 'docs/NEW.md') === 'upstream notes\n', JSON.stringify(r.show('upstream-sync', 'docs/NEW.md')));
  check('and the conflicted path is this fork\'s version', r.show('upstream-sync', 'src/renderer/app.ts') === 'ours\n', JSON.stringify(r.show('upstream-sync', 'src/renderer/app.ts')));
  check('and the conflicted path is listed for the pull request', r.conflicts.join(',') === 'src/renderer/app.ts', r.conflicts.join(','));
  check('and main has not moved', git(p.fork, 'rev-parse', 'main') === mainSha && git(p.fork, 'rev-parse', 'upstream-sync') !== mainSha);
  check('and the worktree is clean', git(p.fork, 'status', '--porcelain') === '', git(p.fork, 'status', '--porcelain'));
}

// --- a path this fork deleted and upstream changed --------------------------------
// A delete/modify conflict is still a conflict, and the path stays deleted: the
// fork dropped it on purpose, so the branch must not bring it back.
{
  const p = pair({ 'docs/old.md': 'ours\n' }, { 'docs/old.md': 'theirs\n' });
  git(p.fork, 'rm', '-q', 'docs/old.md');
  git(p.fork, 'commit', '-qm', 'drop it');
  const r = run(p);
  check('a delete/modify conflict exits 2', r.status === 2, `exit ${r.status}`);
  check('and the path is listed', r.conflicts.includes('docs/old.md'), r.conflicts.join(','));
  check('and the path stays deleted on the branch', spawnSync('git', ['cat-file', '-e', 'upstream-sync:docs/old.md'], { cwd: p.fork, env: GIT_ENV }).status !== 0);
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
  check('and there is no branch to push', r.branch === '', r.branch);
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
  check('a conflicted build script exits 2', r.status === 2, `exit ${r.status}`);
  check(
    'and it is listed as a conflict to resolve by hand',
    /Upstream conflicts this fork must resolve by hand/.test(r.stderr) && /^ {2}scripts\/build\.mjs$/m.test(r.stderr),
    r.stderr.slice(0, 300),
  );
  check('and the wasm is not blamed for it', !/could not be rebuilt/.test(r.stderr), r.stderr.slice(0, 300));
  check('and the rebuild is never attempted', !fs.existsSync(path.join(p.fork, 'rebuilt.marker')), 'the rebuild ran with a conflicted script');
  check('and the wasm is kept as ours and listed for a rebuild', r.conflicts.includes('core/prebuilt/inkleaf_core.wasm'), r.conflicts.join(','));
  check('and the branch holds this fork\'s wasm', r.show('upstream-sync', 'core/prebuilt/inkleaf_core.wasm').length > 0);
}

// --- the merge never started ------------------------------------------------------
// git refuses to start a merge when an untracked file is in the way. The index
// is untouched then, which used to read as "upstream's changes were all
// excluded" and exit 0: a green run that merged nothing.
{
  const p = pair({ 'docs/ours.md': 'x\n' }, { 'docs/UPSTREAM_NOTE.md': 'upstream note\n' });
  fs.writeFileSync(path.join(p.fork, 'docs/UPSTREAM_NOTE.md'), 'a local draft, never committed\n');
  const r = run(p);
  check('a merge that refuses to start exits 1', r.status === 1, `exit ${r.status}`);
  check('and says the merge did not start', /The merge did not start/.test(r.stderr), r.stderr.slice(0, 300));
  check('and never claims the changes were excluded', !/all excluded/.test(r.stderr), r.stderr.slice(0, 300));
  check('and leaves no branch behind', r.branch === '', r.branch);
  check('and leaves the local draft alone', fs.readFileSync(path.join(p.fork, 'docs/UPSTREAM_NOTE.md'), 'utf8') === 'a local draft, never committed\n');
}

// --- nothing new upstream ---------------------------------------------------------
{
  const p = pair({ 'docs/ours.md': 'x\n' }, { 'docs/theirs.md': 'y\n' });
  const r = run({ fork: p.fork, upstream: p.fork });
  check('nothing new upstream exits 0 and touches nothing', r.status === 0 && r.branch === '', `${r.status} ${r.branch}`);
}

// --- the workflow's own steps, with a stand-in gh ---------------------------------
// The merge step has to leave the outputs the later steps read, the push has to
// land the branch, the pull request has to be a draft that lists the conflicted
// paths, and the last step has to fail the run. Run for real, not grepped.
function workflow() {
  const text = fs.readFileSync(workflowFile, 'utf8');
  const env = {};
  const steps = [];
  let cur = null;
  let inRun = false;
  let inEnv = false;
  let blockKey = null;
  for (const line of text.split('\n')) {
    if (/^env:\s*$/.test(line)) { inEnv = true; continue; }
    if (inEnv) {
      // a block scalar (`EXCLUDE: |`) is a multi-line value, not the word "|"
      const block = /^ {2}([A-Z_]+): \|\s*$/.exec(line);
      if (block) { env[block[1]] = ''; blockKey = block[1]; continue; }
      if (blockKey) {
        const more = /^ {4}(.*)$/.exec(line);
        if (more) { env[blockKey] += `${more[1]}\n`; continue; }
        blockKey = null;
      }
      const e = /^ {2}([A-Z_]+): (.*)$/.exec(line);
      if (e) { env[e[1]] = e[2]; continue; }
      if (/^\S/.test(line)) inEnv = false;
    }
    const name = /^ {6}- name: (.+)$/.exec(line);
    if (name) { cur = { name: name[1].trim(), env: {}, run: '' }; steps.push(cur); inRun = false; continue; }
    if (!cur) continue;
    if (/^ {8}run: \|/.test(line)) { inRun = true; continue; }
    const inline = /^ {8}run: (.+)$/.exec(line);
    if (inline) { cur.run = `${inline[1]}\n`; continue; }
    if (inRun) {
      if (line.trim() === '') { cur.run += '\n'; continue; }
      if (/^ {10}/.test(line)) { cur.run += `${line.slice(10)}\n`; continue; }
      inRun = false;
    }
    const iff = /^ {8}if: (.+)$/.exec(line);
    if (iff) { cur.if = iff[1].trim(); continue; }
    const e = /^ {10}([A-Z_]+): (.+)$/.exec(line);
    if (e) cur.env[e[1]] = e[2];
  }
  return { env, steps };
}

function runWorkflowStep(step, { cwd, env, outputs, ghLog, bin, outFile }) {
  // the two conditions this workflow uses, read against what the merge reported
  const cond = step.if && /^steps\.merge\.outputs\.([a-z_]+) (==|!=) '(.*)'$/.exec(step.if);
  if (cond) {
    const value = outputs[cond[1]] ?? '';
    const holds = cond[2] === '==' ? value === cond[3] : value !== cond[3];
    if (!holds) return { status: 0, skipped: true, stdout: '', stderr: '' };
  }
  const resolve = (value) => value
    .replace(/\$\{\{\s*runner\.temp\s*\}\}/g, env.RUNNER_TEMP)
    .replace(/\$\{\{\s*steps\.merge\.outputs\.([a-z_]+)\s*\}\}/g, (_, k) => outputs[k] ?? '')
    .replace(/\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/g, 'test-token');
  const e = { ...GIT_ENV, ...env, PATH: `${bin}:${process.env.PATH}`, GH_LOG: ghLog };
  for (const [k, v] of Object.entries(step.env)) e[k] = resolve(v);
  fs.writeFileSync(outFile, '');
  e.GITHUB_OUTPUT = outFile;
  const r = spawnSync('bash', ['-c', step.run], { cwd, env: e, encoding: 'utf8' });
  for (const line of fs.readFileSync(outFile, 'utf8').split('\n')) {
    const m = /^([a-z_]+)=(.*)$/.exec(line);
    if (m) outputs[m[1]] = m[2];
  }
  return r;
}

function workflowHarness(p) {
  const { env, steps } = workflow();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-bin-'));
  const ghLog = path.join(bin, 'gh.log');
  fs.writeFileSync(ghLog, '');
  // a stand-in gh: no pull request exists yet, nothing is a draft
  fs.writeFileSync(path.join(bin, 'gh'), [
    '#!/usr/bin/env bash',
    'printf "%s\\n" "$*" >> "$GH_LOG"',
    'if [ "$1 $2" = "pr list" ]; then exit 0; fi',
    'if [ "$1 $2" = "pr view" ]; then echo false; exit 0; fi',
    'exit 0',
    '',
  ].join('\n'));
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  // a remote to push to, so the push step is real
  const origin = path.join(path.dirname(p.fork), `origin-${path.basename(p.fork)}.git`);
  execFileSync('git', ['init', '-q', '--bare', origin], { env: GIT_ENV });
  git(p.fork, 'remote', 'add', 'origin', origin);
  git(p.fork, 'push', '-q', 'origin', 'main');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-run-'));
  const runEnv = {
    ...env,
    RUNNER_TEMP: temp,
    // the real workflow fetches from GitHub; the test points it at the scratch upstream
    UPSTREAM_URL: p.upstream,
    SYNC_BRANCH: 'upstream-sync',
    UPSTREAM_BRANCH: 'main',
  };
  const outputs = {};
  const outFile = path.join(temp, 'github-output.txt');
  const byName = (needle) => steps.find((s) => s.name.includes(needle));
  const step = (needle) => runWorkflowStep(byName(needle), { cwd: p.fork, env: runEnv, outputs, ghLog, bin, outFile });
  const merge = step('Merge upstream');
  const push = step('Push the sync branch');
  const pr = step('Open or refresh');
  const fail = step('Fail when the sync');
  const body = fs.existsSync(path.join(p.fork, 'body.md')) ? fs.readFileSync(path.join(p.fork, 'body.md'), 'utf8') : '';
  const remoteBranch = spawnSync('git', ['--git-dir', origin, 'rev-parse', '--verify', 'refs/heads/upstream-sync'], { env: GIT_ENV, encoding: 'utf8' }).status === 0;
  return { merge, push, pr, fail, outputs, ghLog: fs.readFileSync(ghLog, 'utf8'), body, remoteBranch, conflicts: fs.readFileSync(path.join(temp, 'conflicts.txt'), 'utf8').split('\n').filter(Boolean) };
}

{
  const p = pair({ 'src/renderer/app.ts': 'ours\n' }, { 'src/renderer/app.ts': 'theirs\n', 'docs/NEW.md': 'upstream notes\n' });
  const w = workflowHarness(p);
  check('the merge step itself stays green so the pull request can open', w.merge.status === 0, w.merge.stderr);
  check('and it reports the conflict as status 2', w.outputs.status === '2', JSON.stringify(w.outputs));
  check('and it reports a branch to push', w.outputs.changed === 'true', JSON.stringify(w.outputs));
  check('and one path to resolve', w.outputs.conflicts === '1', JSON.stringify(w.outputs));
  check('the push lands the branch on the remote', w.push.status === 0 && w.remoteBranch, `${w.push.status} skipped=${w.push.skipped} out=${w.push.stdout} err=${w.push.stderr}`);
  check('the pull request opens as a draft', w.pr.status === 0 && /pr create --draft/.test(w.ghLog), w.ghLog);
  check('and its title carries the count', /--title chore: upstream sync - 1 path\(s\) need a hand/.test(w.ghLog), w.ghLog);
  check('and its body lists the path as a box to tick', /- \[ \] `src\/renderer\/app\.ts`/.test(w.body), w.body.slice(0, 400));
  check('and its body lists the paths kept out', /snapcraft\.yaml/.test(w.body), w.body.slice(-400));
  check('and its body says what is not merged', /1 path\(s\) conflict and are not merged here/.test(w.body), w.body.slice(0, 400));
  check('the last step fails the run', w.fail.skipped !== true && w.fail.status === 1, `exit ${w.fail.status}`);
  check('and says the conflict is why', /conflict with this fork/.test(`${w.fail.stdout}${w.fail.stderr}`), `${w.fail.stdout}${w.fail.stderr}`);
}

{
  const p = pair({}, { 'docs/NEW.md': 'upstream notes\n' });
  const w = workflowHarness(p);
  check('a clean sync reports status 0', w.outputs.status === '0', JSON.stringify(w.outputs));
  check('and no conflicts', w.outputs.conflicts === '0', JSON.stringify(w.outputs));
  check('and opens a pull request that is not a draft', /pr create --base main/.test(w.ghLog) && !/--draft/.test(w.ghLog), w.ghLog);
  check('and the body has no boxes to tick', !/- \[ \]/.test(w.body), w.body.slice(0, 300));
  check('and the failing step is skipped', w.fail.skipped === true, `exit ${w.fail.status} ${w.fail.stderr}`);
}

{
  const p = pair({ 'docs/ours.md': 'x\n' }, { 'docs/UPSTREAM_NOTE.md': 'upstream note\n' });
  fs.writeFileSync(path.join(p.fork, 'docs/UPSTREAM_NOTE.md'), 'a local draft, never committed\n');
  const w = workflowHarness(p);
  check('a merge that never started reports status 1', w.outputs.status === '1', JSON.stringify(w.outputs));
  check('and no branch to push', w.outputs.changed === 'false', JSON.stringify(w.outputs));
  check('and opens no pull request', !/pr create/.test(w.ghLog), w.ghLog);
  check('and the run fails saying nothing was merged', w.fail.skipped !== true && w.fail.status === 1 && /nothing was merged/.test(`${w.fail.stdout}${w.fail.stderr}`), `${w.fail.stdout}${w.fail.stderr}`);
}

// --- the workflow keeps its shape -------------------------------------------------
{
  const text = fs.readFileSync(workflowFile, 'utf8');
  check('the workflow calls the script', /scripts\/upstream-sync\.sh/.test(text), 'no call to the script');
  check('and does not merge on its own', !/git merge/.test(text), 'the workflow still merges by itself');
  check('and builds the pull request body from a file', /scripts\/upstream-sync-pr\.sh/.test(text), 'the body is still built inline');
  check('and pushes only when the branch carries a commit', /git rev-list --count/.test(text), 'the branch is trusted on existence alone');
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
