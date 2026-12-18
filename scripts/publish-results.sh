#!/usr/bin/env bash
# Publishes tests/live-results to the ci-results branch (CI only).
set -euo pipefail
src="$GITHUB_WORKSPACE/tests/live-results"
rm -rf /tmp/pub && mkdir -p /tmp/pub && cd /tmp/pub
git init -q -b ci-results
cp -r "$src/." . 2>/dev/null || true
echo "$GITHUB_SHA $1 $(date -u +%FT%TZ)" > COMMIT
git add -A
git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" commit -qm "Live results for $GITHUB_SHA ($1)"
git push -qf "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" ci-results
