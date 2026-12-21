#!/usr/bin/env bash
# Merges upstream into this fork, and refuses to pretend it worked.
#
# This is the part of the upstream sync that can go wrong, kept out of the
# workflow file so a test can run it against throwaway repositories:
#
#   scripts/upstream-sync.sh <upstream-sha> <exclude-list-file> [branch]
#
# What it does, in order:
#   - nothing to merge: says so and leaves the branch alone;
#   - paths this fork keeps out (the Windows-only rule) are deleted, whatever
#     upstream did to them, so a file we removed on purpose is not a conflict;
#   - the prebuilt core wasm is a binary git cannot merge, and taking
#     upstream's copy would ship a core that does not match this fork's Rust
#     sources: it is rebuilt from the merged sources instead, and the run fails
#     if it cannot be rebuilt;
#   - anything else that conflicts stops the run with exit 1 and names every
#     path, so a human resolves it. A sync that brought nothing must never look
#     green: that is exactly how upstream 3.5.0 sat outside this fork for a
#     week while the dashboard said the sync was fine.
set -euo pipefail

upstream_sha=${1:?the upstream commit to merge}
exclude_list=${2:?a file listing the paths this fork keeps out}
branch=${3:-upstream-sync}

# The binary the Rust core compiles to: never merged, always rebuilt.
WASM=core/prebuilt/inkleaf_core.wasm
REBUILD=${UPSTREAM_SYNC_REBUILD:-node scripts/build.mjs --core}

behind=$(git rev-list --count "HEAD..${upstream_sha}")
if [ "$behind" = "0" ]; then
  echo "Nothing new upstream."
  exit 0
fi
echo "Merging ${behind} upstream commit(s) from ${upstream_sha}."

git switch -c "$branch"

# A merge that cannot be finished leaves the branch as it was.
git merge --no-commit --no-ff "$upstream_sha" >/dev/null 2>&1 || true

# The Windows-only rule, applied whatever upstream did to these paths.
while IFS= read -r path; do
  [ -n "$path" ] && git rm -r -q -f --ignore-unmatch -- "$path" || true
done < "$exclude_list"

# Every other conflict is named before anything is rebuilt. A conflicted
# scripts/build.mjs cannot run, so rebuilding first would fail on it and report
# the wasm, sending a person to the wrong file: on 21 December the hand-run sync
# said "the core wasm conflicted and could not be rebuilt" while 69 paths
# conflicted, and named none of them.
others=$(git ls-files -u | awk '{print $4}' | sort -u | { grep -vx -- "$WASM" || true; })
if [ -n "$others" ]; then
  {
    echo "::error::Upstream conflicts this fork must resolve by hand. Nothing was pushed."
    echo "$others" | sed 's/^/  /'
  } >&2
  git merge --abort || true
  git switch -q - 2>/dev/null || true
  git branch -qD "$branch" 2>/dev/null || true
  exit 1
fi

if git ls-files -u -- "$WASM" | grep -q .; then
  # Our Rust sources and upstream's are both in the tree now; the wasm has to be
  # the one those sources compile to, not theirs and not ours. It is the only
  # path still unmerged here, so a failure to rebuild is really about the wasm.
  echo "Rebuilding ${WASM} from the merged sources."
  if ! eval "$REBUILD"; then
    echo "::error::The core wasm conflicted and could not be rebuilt. Nothing was pushed; rebuild it by hand (node scripts/build.mjs --core)." >&2
    git merge --abort || true
    git switch -q - 2>/dev/null || true
    exit 1
  fi
  git add -- "$WASM"
fi

# Nothing should be unmerged by now; this stays as the backstop so a path that
# slips past the check above is still named rather than merged half-done.
if [ -n "$(git ls-files -u)" ]; then
  {
    echo "::error::Upstream conflicts this fork must resolve by hand. Nothing was pushed."
    git ls-files -u | awk '{print "  " $4}' | sort -u
  } >&2
  git merge --abort || true
  git switch -q - 2>/dev/null || true
  git branch -qD "$branch" 2>/dev/null || true
  exit 1
fi

if git diff --cached --quiet; then
  echo "Upstream's changes were all excluded: nothing to merge."
  git merge --abort || true
  git switch -q - 2>/dev/null || true
  git branch -qD "$branch" 2>/dev/null || true
  exit 0
fi

git commit -q -m "chore: merge upstream ${upstream_sha:0:7} (Windows-only exclusions applied)"
echo "Merged ${upstream_sha:0:7} onto ${branch}."
