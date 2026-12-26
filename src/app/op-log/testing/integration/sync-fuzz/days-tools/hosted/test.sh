#!/bin/bash
# usage: test.sh   -- one request of a hosted MCP server, measured, from the repository root
# Needs Postgres 16 and once: npm install --no-save --prefix "$PGSOCK" pg
HERE=$(cd "$(dirname "$0")" && pwd); export PGSOCK=${PGSOCK:-/tmp/sync-pg} NODE_PATH=${PGSOCK:-/tmp/sync-pg}/node_modules
mkdir -p "$PGSOCK" && "$HERE/../server/pg.sh" start || exit 1
npx esbuild "$HERE/request.ts" --bundle --platform=node --format=cjs --external:pg --log-level=error \
  --main-fields=module,main --conditions=import --tsconfig=tsconfig.base.json --define:ngDevMode=false \
  --loader:.html=text --loader:.scss=empty --loader:.css=empty --loader:.svg=text --outfile="$PGSOCK/request.cjs" || exit 1
run() { node --expose-gc -r "$HERE/shim.cjs" "$PGSOCK/request.cjs" "$@"; }
LOGS=1 run fill 1 300 1000; run fill 2 1000 5000; run fill 3 10000 20000
for account in 1 2 3; do
  for what in rowsOpen rows one bulk saved savedAll savedBulk; do run ask $what $account 16; done
done
run ask replay5k 1 6; run ask replay20k 1 3
"$HERE/../server/pg.sh" stop
