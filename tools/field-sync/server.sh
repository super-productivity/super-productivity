#!/bin/bash
# Runs the SuperSync server with the field sync trial switched on, for test accounts on this
# computer. It needs Node and the programs of Postgres 14 or newer, but no Docker.
#   tools/field-sync/server.sh start|stop|restart|sql "<statement>"|log
# FIELD_SYNC_HOST=0.0.0.0 also lets a phone in the same network in.
# TEST_MODE is on, so whoever reaches the port can create accounts and empty the database:
# only for a private network, never on the internet.
set -e
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DIR=${FIELD_SYNC_DIR:-$HOME/.super-productivity-field-sync}
PORT=${PORT:-1901}
BIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql*/bin /usr/local/opt/postgresql*/bin 2>/dev/null | tail -1)}
SOCKET=$DIR/socket
export DATABASE_URL="postgresql://sync@localhost:54329/postgres?host=$SOCKET"
# Postgres refuses to run as root; then it runs in a user namespace.
as() { if [ "$(id -u)" = 0 ]; then unshare --user --map-user=1000 --map-group=1000 "$@"; else "$@"; fi; }
db_up() { as "$BIN/pg_ctl" -D "$DIR/data" status >/dev/null 2>&1; }

start() {
  mkdir -p "$SOCKET"
  [ -d "$DIR/data" ] || as "$BIN/initdb" -D "$DIR/data" -U sync -A trust >/dev/null
  db_up || as "$BIN/pg_ctl" -D "$DIR/data" -l "$DIR/postgres.log" -w \
    -o "-p 54329 -k $SOCKET -c listen_addresses=''" start >/dev/null
  cd "$ROOT/packages/super-sync-server"
  npx prisma generate >/dev/null
  npx prisma db push --skip-generate >/dev/null
  npm run build >/dev/null
  [ -f "$DIR/secret" ] || node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" > "$DIR/secret"
  NODE_ENV=development TEST_MODE=true TEST_MODE_CONFIRM=yes-i-understand-the-risks \
    FIELD_SYNC_ENABLED=true CAPTURE_CONNECTOR_ENABLED=true CORS_ORIGINS='*' \
    JWT_SECRET=$(cat "$DIR/secret") DATA_DIR="$DIR/files" PORT=$PORT \
    HOST=${FIELD_SYNC_HOST:-127.0.0.1} PUBLIC_URL=${PUBLIC_URL:-http://localhost:$PORT} \
    WEBAUTHN_ORIGIN=http://localhost:$PORT \
    nohup node dist/src/index.js > "$DIR/server.log" 2>&1 &
  echo $! > "$DIR/pid"
  for _ in $(seq 60); do
    if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null; then echo "Server: http://localhost:$PORT"; return; fi
    sleep 0.5
  done
  tail -20 "$DIR/server.log"; exit 1
}
stop() {
  if [ -f "$DIR/pid" ]; then kill "$(cat "$DIR/pid")" 2>/dev/null || true; rm -f "$DIR/pid"; fi
  if db_up; then as "$BIN/pg_ctl" -D "$DIR/data" -m fast -w stop >/dev/null; fi
}
case $1 in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  sql) psql -h "$SOCKET" -p 54329 -U sync -d postgres -qAt -c "$2" ;;
  log) tail -50 "$DIR/server.log" ;;
  *) sed -n '2,8p' "$0" ;;
esac
