#!/bin/sh
# Runs a command with DATABASE_PASSWORD_FILE's password inserted into
# DATABASE_URL (see src/runtime-secrets.ts). The self-host stack
# (self-host/compose.yaml) keeps the password out of the container
# environment, so admin commands started with `docker compose exec` need this:
#
#   docker compose exec supersync sh scripts/with-db-password.sh npm run delete-user -- user@example.com
#
# Without DATABASE_PASSWORD_FILE it just runs the command.
set -eu
if [ -n "${DATABASE_PASSWORD_FILE:-}" ]; then
  DATABASE_URL=$(node dist/src/print-database-url.js)
  export DATABASE_URL
fi
exec "$@"
