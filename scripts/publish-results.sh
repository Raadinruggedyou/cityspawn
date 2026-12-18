#!/usr/bin/env bash
# Publishes tests/live-results to the ci/<name> branch (CI only).
set -euo pipefail
name="${1:-all}"
src="$GITHUB_WORKSPACE/tests/live-results"
work="$(mktemp -d)"
cd "$work"
git init -q -b "ci/$name"
cp -r "$src/." . 2>/dev/null || true
echo "$GITHUB_SHA $name $(date -u +%FT%TZ)" > COMMIT
git add -A
git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" commit -qm "Live results for $GITHUB_SHA ($name)"
git push -qf "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" "ci/$name"
