#!/bin/bash
# usage: test.sh [accounts] [seconds]   -- the new server side under faults, from the repository root
# Needs Postgres 16 and once: npm install --no-save --prefix "$PGSOCK" pg
export TOOLS=$(cd "$(dirname "$0")" && pwd) PGSOCK=${PGSOCK:-/tmp/sync-pg}
mkdir -p "$PGSOCK" && "$TOOLS/pg.sh" start || exit 1
npx esbuild "$TOOLS/run.ts" --bundle --platform=node --format=esm --log-level=error --outfile="$PGSOCK/run.mjs"
cp "$TOOLS/server.mjs" "$PGSOCK/server.mjs"
node "$PGSOCK/server.mjs" & SERVER=$!
sleep 1; node "$PGSOCK/run.mjs" "${MODE:-faults}" "${1:-40}" "${2:-25}"; CODE=$?
kill $SERVER; "$TOOLS/pg.sh" stop; exit $CODE
