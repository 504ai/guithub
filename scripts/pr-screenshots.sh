#!/usr/bin/env bash
# Upload PR screenshots so the PR description can show them.
# Usage: scripts/pr-screenshots.sh <pr-number> <file.png>...
# Commits the files to pr-<n>/ on the orphan `pr-screenshots` branch (never merged; no
# working tree touched) and prints a markdown image line for each.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: $0 <pr-number> <file.png>..." >&2; exit 2; }
pr=$1; shift
branch=pr-screenshots
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)

parent=$(git ls-remote origin "refs/heads/$branch" | cut -f1)
if [ -n "$parent" ]; then
  git fetch -q origin "$branch"
  base=$(git rev-parse "$parent^{tree}")
else
  base=
fi

# The PR's folder: what it already holds, plus the new files (same name replaces).
entries=$( [ -n "$base" ] && git ls-tree "$base" "pr-$pr/" | sed "s#\tpr-$pr/#\t#" || true )
for f in "$@"; do
  name=$(basename "$f")
  blob=$(git hash-object -w "$f")
  entries=$(printf '%s\n' "$entries" | awk -F'\t' -v n="$name" 'NF && $2 != n')
  entries=$(printf '%s\n100644 blob %s\t%s' "$entries" "$blob" "$name")
done
sub=$(printf '%s\n' "$entries" | sed '/^$/d' | git mktree)

# The root: every other PR's folder, plus this one.
root=$( { [ -n "$base" ] && git ls-tree "$base" | awk -F'\t' -v d="pr-$pr" '$2 != d'; printf '040000 tree %s\tpr-%s\n' "$sub" "$pr"; } | git mktree)
commit=$(git commit-tree "$root" ${parent:+-p "$parent"} -m "Screenshots for PR $pr")
git push -q origin "$commit:refs/heads/$branch"

for f in "$@"; do
  name=$(basename "$f")
  echo "![${name%.*}](https://raw.githubusercontent.com/$repo/$branch/pr-$pr/$name)"
done
