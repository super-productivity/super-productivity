#!/bin/bash
# usage: PGSOCK=<empty folder outside the repository> pg.sh start|stop|crash|sql "<statement>"
# A private Postgres without a network port. Postgres refuses to run as root; then it runs in a user namespace.
P=${PGSOCK:?set PGSOCK to an empty folder outside the repository}
B=${PGBIN:-/usr/lib/postgresql/16/bin}
as() { if [ "$(id -u)" = 0 ]; then unshare --user --map-user=1000 --map-group=1000 "$@"; else "$@"; fi; }
case $1 in
  start) [ -d "$P/data" ] || as "$B/initdb" -D "$P/data" -U bench -A trust >/dev/null
         as "$B/pg_ctl" -D "$P/data" -l "$P/pg.log" -w -o "-p 54329 -k $P -c listen_addresses='' -c shared_buffers=512MB -c autovacuum_naptime=5s -c max_connections=60" start >/dev/null && echo up ;;
  stop)  as "$B/pg_ctl" -D "$P/data" -m fast -w stop >/dev/null && echo down ;;
  crash) as "$B/pg_ctl" -D "$P/data" -m immediate -w stop >/dev/null; "$0" start ;;
  sql)   psql -h "$P" -p 54329 -U bench -d postgres -qAt -c "$2" ;;
esac
