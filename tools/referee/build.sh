#!/bin/bash
# Puts the referee's hook into a checkout of one way and builds it.
#   tools/referee/build.sh <checkout> today|field
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$1"
cp "$HERE/app-hook.ts" src/app/field-sync/bench/referee.ts
cp "$HERE/bench.providers.ts" src/app/field-sync/bench/bench.providers.ts
npm run env >/dev/null
npx ng build --configuration "productionWeb,$2SyncBench" --output-path ".tmp/bench/$2SyncBench"
