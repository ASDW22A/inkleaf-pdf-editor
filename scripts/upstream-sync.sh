#!/usr/bin/env bash
# Merges upstream into this fork, and refuses to pretend it worked.
#
# This is the part of the upstream sync that can go wrong, kept out of the
# workflow file so a test can run it against throwaway repositories:
#
#   scripts/upstream-sync.sh <upstream-sha> <exclude-list-file> [branch]
#
# Exit codes, which the workflow reads:
#   0  merged cleanly, the sync branch holds it; or there was nothing to merge
#   1  the run did not finish and left nothing behind: the merge never started,
#      or the core wasm could not be rebuilt
#   2  part of upstream was applied and the branch holds it, but some paths
#      conflict and need a hand: the workflow pushes the branch and opens the
#      pull request, then fails the run
#
# What it does, in order:
#   - nothing to merge: says so and leaves the branch alone;
#   - the merge has to actually start: git refuses to start one when an
#     untracked file is in the way, and reporting that as an empty sync is
#     exactly how a green run brings nothing;
#   - paths this fork keeps out (the Windows-only rule) are deleted, whatever
#     upstream did to them, so a file we removed on purpose is not a conflict;
#   - the prebuilt core wasm is a binary git cannot merge, and taking
#     upstream's copy would ship a core that does not match this fork's Rust
#     sources: it is rebuilt from the merged sources instead, and the run fails
#     if it cannot be rebuilt;
#   - a conflict on anything else does not throw the whole sync away: what
#     applied cleanly is committed, the conflicted paths keep this fork's
#     version and are named, and the run exits 2 so the workflow can open the
#     pull request that a person finishes by hand. A sync that brought nothing
#     must never look green: that is exactly how upstream 3.5.0 sat outside
#     this fork for a week while the dashboard said the sync was fine.
#
# UPSTREAM_SYNC_CONFLICTS_FILE names a file the conflicted paths are written to,
# one per line, so the workflow can list them in the pull request.
set -euo pipefail

upstream_sha=${1:?the upstream commit to merge}
exclude_list=${2:?a file listing the paths this fork keeps out}
branch=${3:-upstream-sync}
conflicts_file=${UPSTREAM_SYNC_CONFLICTS_FILE:-}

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

merge_log=$(mktemp)
trap 'rm -f "$merge_log"' EXIT

# A merge that cannot be finished leaves the branch as it was.
git merge --no-commit --no-ff "$upstream_sha" > "$merge_log" 2>&1 || true

# A merge that never started is not an empty merge. git refuses to start one
# when an untracked file is in the way, and the index is then untouched, which
# used to read as "upstream's changes were all excluded" and exit 0: a green
# run that merged nothing. MERGE_HEAD only exists once the merge began.
if ! git rev-parse --quiet --verify MERGE_HEAD > /dev/null; then
  {
    echo "::error::The merge did not start, so nothing was merged and nothing was pushed. git said:"
    sed 's/^/  /' "$merge_log"
  } >&2
  git switch -q - 2>/dev/null || true
  git branch -qD "$branch" 2>/dev/null || true
  exit 1
fi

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
  if [ -n "$conflicts_file" ]; then
    printf '%s\n' "$others" > "$conflicts_file"
  fi
  {
    echo "::error::Upstream conflicts this fork must resolve by hand. What applied cleanly is on ${branch}; the paths below keep this fork's version until someone merges upstream into them by hand."
    echo "$others" | sed 's/^/  /'
  } >&2

  # Keep what could be applied: each conflicted path stays exactly as this fork
  # has it, so the branch builds and the pull request shows the rest of the
  # upstream change, with the paths below left to a person.
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    if git cat-file -e ":2:${path}" 2>/dev/null; then
      git checkout --ours -- "$path"
      git add -- "$path"
    else
      # this fork deleted the path and upstream changed it: it stays deleted
      git rm -q -f --ignore-unmatch -- "$path" > /dev/null
    fi
  done <<< "$others"

  # The wasm has to match the merged Rust sources, and those are half merged
  # here, so it stays as this fork built it and goes on the list as well: a
  # rebuilt wasm for a tree nobody has finished merging would be a lie.
  if git ls-files -u -- "$WASM" | grep -q .; then
    if git cat-file -e ":2:${WASM}" 2>/dev/null; then
      git checkout --ours -- "$WASM"
      git add -- "$WASM"
    else
      git rm -q -f --ignore-unmatch -- "$WASM" > /dev/null
    fi
    if [ -n "$conflicts_file" ]; then
      printf '%s\n' "$WASM" >> "$conflicts_file"
    fi
    echo "  ${WASM} (rebuild it once the conflicts above are resolved)" >&2
  fi

  count=$(printf '%s\n' "$others" | grep -c . || true)
  git commit -q --allow-empty -m "chore: merge upstream ${upstream_sha:0:7} (${count} path(s) left for a hand)"
  echo "Committed what applied cleanly onto ${branch}; ${count} path(s) need a hand." >&2
  exit 2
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
    git branch -qD "$branch" 2>/dev/null || true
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
