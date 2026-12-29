// SPDX-License-Identifier: GPL-3.0-or-later
// Writes the body of a release from the commits since the last tag.
//
//   git log --no-merges --pretty=format:'%s' v3.5.3-fork4..v3.5.4-fork4 \
//     | node scripts/release-notes.mjs --version 3.5.4 --tag v3.5.4-fork4 --previous v3.5.3-fork4
//
// One bullet per commit subject, oldest first. Merge commits are dropped by
// the caller (`--no-merges`), and so are the subjects that say nothing to
// whoever downloads the build: the weekly badge refresh and the version bump
// itself. The full list stays in a folded block at the end, so nothing is
// hidden from someone who wants to see it.
//
// The Arabic lists are not generated: this writes the body without one, and
// the person cutting the release adds it by hand before announcing. A
// generated Arabic list would be a translation of English commit subjects,
// which is worse than none. Nothing is left behind as a placeholder either:
// a TODO line is not a note to self on a page everyone can read.

import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const version = opt('version');
const previous = opt('previous');
const tag = opt('tag', `v${version}`);
if (!version) {
  console.error('usage: git log ... | node scripts/release-notes.mjs --version X.Y.Z [--previous TAG]');
  process.exit(2);
}

/** Subjects that are not news for whoever downloads the build. */
const noise = [
  /^chore: update Microsoft Store analytics badges$/i,
  /^\d+\.\d+\.\d+$/,
  /^Release \d+\.\d+\.\d+/i,
];

const subjects = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const kept = subjects.filter((s) => !noise.some((re) => re.test(s)));

const bullets = kept.map((s) => `- ${s}`).join('\n') || '- Nothing recorded between the two tags.';
const all = subjects.map((s) => `- ${s}`).join('\n') || '- (no commits)';
const range = previous ? `${previous}..${tag}` : `everything up to ${tag}`;

const body = `Built on Inkleaf, the open-source PDF editor by Priyansh Das (\`priyanshdas/inkleaf\`). The version numbers in this fork are its own and do not track upstream.

This fork ships for Windows only, so no Linux, Android or Flatpak builds are part of it. The Windows installers are built by the Release workflow for this tag.

## What changed

${bullets}

<details><summary>Every commit (${range})</summary>

${all}

</details>
`;

process.stdout.write(body);
