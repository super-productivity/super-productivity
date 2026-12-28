#!/bin/bash
# Runs the SuperSync server as it is, for test accounts on this
# computer. It needs Node and the programs of Postgres 14 or newer, but no Docker.
#   tools/one-path/server.sh start|stop|restart|mcp|lanes <n>|sql "<statement>"|log
# MCP_TRIAL_HOST=0.0.0.0 also lets a phone in the same network in.
# TEST_MODE is on, so whoever reaches the port can create accounts and empty the database:
# only for a private network, never on the internet.
set -e
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DIR=${MCP_TRIAL_DIR:-$HOME/.super-productivity-one-path}
PORT=${PORT:-1911}
DB_PORT=${DB_PORT:-54349}
BIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql*/bin /usr/local/opt/postgresql*/bin 2>/dev/null | tail -1)}
SOCKET=$DIR/socket
export DATABASE_URL="postgresql://sync@localhost:$DB_PORT/postgres?host=$SOCKET"
# Postgres refuses to run as root; then it runs in a user namespace.
as() { if [ "$(id -u)" = 0 ]; then unshare --user --map-user=1000 --map-group=1000 "$@"; else "$@"; fi; }
db_up() { as "$BIN/pg_ctl" -D "$DIR/data" status >/dev/null 2>&1; }

start() {
  mkdir -p "$SOCKET"
  [ -d "$DIR/data" ] || as "$BIN/initdb" -D "$DIR/data" -U sync -A trust >/dev/null
  db_up || as "$BIN/pg_ctl" -D "$DIR/data" -l "$DIR/postgres.log" -w \
    -o "-p $DB_PORT -k $SOCKET -c listen_addresses=''" start >/dev/null
  cd "$ROOT/packages/super-sync-server"
  npx prisma generate >/dev/null
  npx prisma db push --skip-generate >/dev/null
  npm run build >/dev/null
  [ -f "$DIR/secret" ] || node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" > "$DIR/secret"
  NODE_ENV=development TEST_MODE=true TEST_MODE_CONFIRM=yes-i-understand-the-risks \
    CAPTURE_CONNECTOR_ENABLED=true CORS_ORIGINS='*' \
    JWT_SECRET=$(cat "$DIR/secret") DATA_DIR="$DIR/files" PORT=$PORT \
    HOST=${MCP_TRIAL_HOST:-127.0.0.1} PUBLIC_URL=${PUBLIC_URL:-http://localhost:$PORT} \
    WEBAUTHN_ORIGIN=http://localhost:$PORT \
    nohup node dist/src/index.js > "$DIR/server.log" 2>&1 &
  echo $! > "$DIR/pid"
  for _ in $(seq 60); do
    if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null; then mcp "$PORT" /dev/null; echo "Server: http://localhost:$PORT"; return; fi
    sleep 0.5
  done
  tail -20 "$DIR/server.log"; exit 1
}
# The assistant's server beside the sync server on port $1: it listens on port $1 + 100.
mcp() {
  cd "$ROOT"
  MCP_DEBUG=1 MCP_PORT=$(($1 + 100)) SYNC_URL=http://127.0.0.1:$1 MCP_DIR="$DIR/links" \
    MCP_KEY_LEDGER="$DIR/keys-handed-over" MCP_STARTS="$DIR/starts" CLOCK_FILE="$2" nohup node --max-old-space-size=1400 \
    -r "$ROOT/tools/one-path/clock.cjs" -r "$ROOT/tools/mcp-on-log/shim.cjs" \
    "${MCP_BUILD_DIR:-$ROOT/.tmp/mcp-on-log}/server.cjs" > "$DIR/mcp$1.log" 2>&1 &
  echo $! > "$DIR/mcp$1.pid"
}
# More servers on the same database, each with a clock of its own that a test can move on.
lanes() {
  cd "$ROOT/packages/super-sync-server"
  for i in $(seq 0 $(($1 - 1))); do
    echo 0 > "$DIR/clock$i"
    CLOCK_FILE="$DIR/clock$i" NODE_ENV=development TEST_MODE=true \
      TEST_MODE_CONFIRM=yes-i-understand-the-risks CAPTURE_CONNECTOR_ENABLED=true \
      CORS_ORIGINS='*' JWT_SECRET=$(cat "$DIR/secret") \
      DATA_DIR="$DIR/files" PORT=$((1920 + i)) HOST=127.0.0.1 \
      PUBLIC_URL=http://localhost:$((1920 + i)) WEBAUTHN_ORIGIN=http://localhost:1920 \
      nohup node -r "$ROOT/tools/one-path/clock.cjs" dist/src/index.js > "$DIR/lane$i.log" 2>&1 &
    echo $! > "$DIR/lane$i.pid"
    (mcp $((1920 + i)) "$DIR/clock$i")
  done
}
stop() {
  for f in "$DIR"/lane*.pid "$DIR"/mcp*.pid; do [ -f "$f" ] && { kill "$(cat "$f")" 2>/dev/null || true; rm -f "$f"; }; done
  if [ -f "$DIR/pid" ]; then kill "$(cat "$DIR/pid")" 2>/dev/null || true; rm -f "$DIR/pid"; fi
  if db_up; then as "$BIN/pg_ctl" -D "$DIR/data" -m fast -w stop >/dev/null; fi
}
case $1 in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  mcp) for f in "$DIR"/mcp*.pid; do kill "$(cat "$f")" 2>/dev/null || true; p=${f##*/mcp}; p=${p%.pid}; c=/dev/null; [ "$p" -ge 1920 ] && c="$DIR/clock$((p - 1920))"; (mcp "$p" "$c"); done ;;
  lanes) lanes "${2:-3}" ;;
  sql) psql -h "$SOCKET" -p $DB_PORT -U sync -d postgres -qAt -c "$2" ;;
  log) tail -50 "$DIR/server.log" ;;
  *) sed -n '2,8p' "$0" ;;
esac
