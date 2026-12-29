#!/bin/bash
# Two more servers on the database of the rehearsal's one, for the scenes in later.spec.ts:
# 1903, where the last day has come (nobody waits for old devices), and 1904, which knows
# nothing of the new sync, like somebody's own server that was not updated.
#   tools/field-sync/move/more-servers.sh start|stop        (after test-server.sh)
DIR=${FIELD_SYNC_DIR:-$HOME/.super-productivity-field-sync}
cd "$(dirname "$0")/../../../packages/super-sync-server" || exit 1
if [ "$1" = stop ]; then
  for port in 1903 1904; do kill "$(cat "$DIR/pid-$port")" 2>/dev/null; rm -f "$DIR/pid-$port"; done
  exit
fi
run() {
  local port=$1; shift
  env NODE_ENV=development TEST_MODE=true TEST_MODE_CONFIRM=yes-i-understand-the-risks \
    CORS_ORIGINS='*' JWT_SECRET="$(cat "$DIR/secret")" DATA_DIR="$DIR/files-$port" PORT="$port" \
    HOST=127.0.0.1 PUBLIC_URL="http://localhost:$port" WEBAUTHN_ORIGIN="http://localhost:$port" \
    DATABASE_URL="postgresql://sync@localhost:54329/postgres?host=$DIR/socket" "$@" \
    nohup node dist/src/index.js > "$DIR/server-$port.log" 2>&1 &
  echo $! > "$DIR/pid-$port"
}
run 1903 FIELD_SYNC_ENABLED=true FIELD_SYNC_MOVE_FROM=20.9.0 FIELD_SYNC_MOVE_ACCOUNTS=100% FIELD_SYNC_MOVE_ALL=true
run 1904 FIELD_SYNC_ENABLED=false
for port in 1903 1904; do
  for _ in $(seq 60); do curl -sf "http://127.0.0.1:$port/health" >/dev/null && echo "$port is up" && break; sleep 0.5; done
done
