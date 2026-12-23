#!/usr/bin/env bash
# The pull request body for the upstream sync, printed to stdout.
#
#   scripts/upstream-sync-pr.sh <exclude-list-file> <conflicts-file> <upstream-version> <our-version>
#
# The conflicts file is the one scripts/upstream-sync.sh writes: empty when the
# merge applied whole, one path per line when it did not. Kept out of the
# workflow so a test can run it and read what the pull request would say.
set -euo pipefail

exclude_list=${1:?a file listing the paths this fork keeps out}
conflicts_file=${2:?the conflicts file from the sync script}
upstream_version=${3:-}
our_version=${4:-}
upstream_repo=${UPSTREAM_REPO:-priyanshdas/inkleaf}
branch=${SYNC_BRANCH:-upstream-sync}

conflicts=$(grep -c . "$conflicts_file" 2>/dev/null || true)

if [ "${conflicts:-0}" -gt 0 ]; then
  printf 'Merges upstream `%s` into this fork, as far as it goes.\n\n' "$upstream_repo"
  printf '**%s path(s) conflict and are not merged here.** What upstream changed in them is missing from this branch: ' "$conflicts"
  printf 'each one is still exactly as this fork has it, so the branch builds and the rest of the upstream change can be reviewed. '
  printf 'The sync run that opened this pull request failed on purpose. Merge upstream into each path below by hand, tick it off, and the next run takes over:\n\n'
  while IFS= read -r path; do
    [ -n "$path" ] && printf -- '- [ ] `%s`\n' "$path"
  done < "$conflicts_file"
  printf '\n'
else
  printf 'Merges upstream `%s` into this fork.\n\n' "$upstream_repo"
fi

if [ -n "$upstream_version" ] && [ -n "$our_version" ]; then
  printf 'Version: upstream is on `%s`, this fork was on `%s`. ' "$upstream_version" "$our_version"
  if [ "${conflicts:-0}" -gt 0 ]; then
    printf 'Once the paths above are resolved this takes the fork to the upstream version, and the `v<version>-fork4` release that starts the Windows installer build is cut on main after it lands.\n\n'
  else
    printf 'Merging it takes this fork to the upstream version, and the `v<version>-fork4` release that starts the Windows installer build is cut on main once this lands.\n\n'
  fi
fi

printf 'Paths kept out of this fork (Windows only):\n\n```\n'
cat "$exclude_list"
printf '```\n\n'
printf 'Merge this only when every check is green. '
printf 'File-level exclusions cannot strip a job out of `ci.yml` or `release.yml`: '
printf 'if upstream added a Linux, Android or Flatpak job there, it shows up in the diff and needs trimming by hand.\n'
