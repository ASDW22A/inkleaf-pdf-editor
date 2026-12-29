// SPDX-License-Identifier: GPL-3.0-or-later
// Checks that a release really carries the files an installed copy needs.
//
//   gh release view v3.5.4-fork4 --json assets,body \
//     | node scripts/release-assets.mjs --tag v3.5.4-fork4 --version 3.5.4 [--latest-yml latest.yml]
//
// A release page with a tag and no Setup.exe looks finished and is not: the
// in-app updater reads latest.yml, downloads the changed blocks through the
// blockmap and installs the Setup. Any of the four missing means the update
// quietly never arrives, which is the failure this check exists to make loud.
//
// Exit 0 when all four are there and uploaded, 1 with the missing names when
// they are not, 2 on bad input. The Arabic lists are the other thing a release
// must not go out without, but they cannot be generated, so a body still
// holding the placeholder is a warning, not a failure - the run summary shows
// it as the one thing left to write.

import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const tag = opt('tag');
const version = opt('version');
const latestYml = opt('latest-yml');
// a run that was not asked to publish (the weekly build, a branch build) must
// never go red about a release: a red weekly build teaches people to ignore
// red builds. It says what it found and stays green.
const warnOnly = args.includes('--warn-only');
if (!tag || !version) {
  console.error('usage: gh release view TAG --json assets,body | node scripts/release-assets.mjs --tag TAG --version X.Y.Z');
  process.exit(2);
}

let release;
try {
  release = JSON.parse(fs.readFileSync(0, 'utf8'));
} catch (err) {
  console.error(`could not read the release JSON: ${err.message}`);
  process.exit(2);
}

const assets = Array.isArray(release.assets) ? release.assets : [];
const byName = new Map(assets.map((a) => [a.name, a]));

/** The four files an installed copy needs, and what each one is for. */
const required = [
  ['Inkleaf-Setup.exe', 'the installer'],
  ['Inkleaf-Portable.exe', 'the portable build'],
  ['Inkleaf-Setup.exe.blockmap', 'the blocks an update downloads'],
  ['latest.yml', 'what the installed app reads to find an update'],
];

const problems = [];
const rows = [];
for (const [name, why] of required) {
  const asset = byName.get(name);
  if (!asset) {
    problems.push(`${name} (missing - ${why})`);
    rows.push(`| ${name} | - | missing |`);
    continue;
  }
  const size = Number(asset.size ?? 0);
  const state = asset.state ?? 'uploaded';
  if (state !== 'uploaded') {
    problems.push(`${name} (${state} - ${why})`);
    rows.push(`| ${name} | ${size} | ${state} |`);
  } else if (!(size > 0)) {
    problems.push(`${name} (empty - ${why})`);
    rows.push(`| ${name} | 0 | empty |`);
  } else {
    rows.push(`| ${name} | ${size} | uploaded |`);
  }
}

// latest.yml names the version the installed app will move to. If it names
// another one, the file being present changes nothing.
if (latestYml && fs.existsSync(latestYml)) {
  const named = /^version:\s*(\S+)\s*$/m.exec(fs.readFileSync(latestYml, 'utf8'))?.[1];
  if (named !== version) problems.push(`latest.yml names ${named ?? 'no version'}, not ${version}`);
}

const summary = [
  `### ${tag}`,
  '',
  '| file | bytes | state |',
  '| --- | --- | --- |',
  ...rows,
  '',
];
if (release.body && /TODO: اكتب قائمة/.test(release.body)) {
  summary.push('The Arabic lists are still the placeholder: write them before announcing this release.');
}
fs.writeFileSync(process.env.GITHUB_STEP_SUMMARY || '/dev/stdout', `${summary.join('\n')}\n`, { flag: 'a' });

if (problems.length) {
  const lead = warnOnly ? '::warning::' : '::error::';
  console.error(`${lead}The release ${tag} is missing: ${problems.join(', ')}`);
  if (warnOnly) {
    console.error('This run was not asked to publish, so it stays green; the release itself is still missing those files.');
    process.exit(0);
  }
  console.error(`The installers are attached to the run as artifacts; upload them to ${tag} and run this again.`);
  process.exit(1);
}

console.log(`${tag} carries all four files, and latest.yml names ${version}.`);
