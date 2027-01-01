#!/usr/bin/env bash
# Smoke test for compose.yaml: start the stack from an otherwise empty
# environment, check health through Caddy, and check that the generated secrets
# survive `restart` and `down`/`up`. Run by .github/workflows/supersync-server-tests.yml.
#
#   SUPERSYNC_IMAGE=supersync:local packages/super-sync-server/self-host/smoke-test.sh
#
# Only image overrides and the host ports are passed to Compose; everything else
# must work from the file's defaults. The stack runs from a copy of compose.yaml
# in a temp directory (proving the file needs nothing next to it) and is removed
# with its volumes on exit.
set -euo pipefail

: "${SUPERSYNC_IMAGE:?set SUPERSYNC_IMAGE to the image under test}"
HTTPS_PORT="${SMOKE_HTTPS_PORT:-18443}"
HTTP_PORT="${SMOKE_HTTP_PORT:-18080}"
script_dir="$(cd "$(dirname "$0")" && pwd)"
work_dir="$(mktemp -d)"
project="supersync-smoke-$$"
cp "$script_dir/compose.yaml" "$work_dir/compose.yaml"

compose() {
  (cd "$work_dir" && env -i PATH="$PATH" HOME="$HOME" \
    SUPERSYNC_IMAGE="$SUPERSYNC_IMAGE" \
    ${POSTGRES_IMAGE:+POSTGRES_IMAGE="$POSTGRES_IMAGE"} \
    ${CADDY_IMAGE:+CADDY_IMAGE="$CADDY_IMAGE"} \
    SUPERSYNC_HTTP_PORT="$HTTP_PORT" SUPERSYNC_HTTPS_PORT="$HTTPS_PORT" \
    ${PLAINSPACE_IMAGE:+PLAINSPACE_IMAGE="$PLAINSPACE_IMAGE"} \
    ${with_plainspace:+COMPOSE_PROFILES=plainspace PLAINSPACE_DOMAIN="$PLAINSPACE_DOMAIN"} \
    ${domain_only:+PLAINSPACE_DOMAIN="$PLAINSPACE_DOMAIN"} \
    ${smtp_on:+PLAINSPACE_SMTP_HOST=smtp.invalid PLAINSPACE_SMTP_FROM=noreply@example.com} \
    docker compose -p "$project" "$@")
}

# Set for the Plainspace phase; cleanup keeps it so `down -v` also removes the
# profile's containers and volumes. A public-looking name: Caddy's certificate
# request for it fails in CI, which the phase does not depend on.
with_plainspace=
# Set for the phase that forgets the profile.
domain_only=
# Plainspace's SMTP settings; cleared for the phase that forgets them.
smtp_on=
PLAINSPACE_DOMAIN=plainspace.example.com

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "::group::compose logs" >&2
    compose ps -a >&2 || true
    compose logs --no-color >&2 || true
    echo "::endgroup::" >&2
  fi
  with_plainspace=1
  smtp_on=1
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work_dir"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

wait_healthy() {
  local service="${1:-supersync}" id
  id="$(compose ps -q "$service")"
  for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null)" = healthy ] && return 0
    sleep 3
  done
  fail "$service did not become healthy"
}

ca_file="$work_dir/ca.crt"

# localhost takes the internal-CA path: Caddy serves that CA's root over plain
# HTTP once it has created it.
fetch_ca() {
  for _ in $(seq 1 30); do
    if curl -fsS --noproxy '*' -o "$ca_file" "http://localhost:$HTTP_PORT/ca.crt" 2>/dev/null &&
      [ -s "$ca_file" ]; then
      return 0
    fi
    sleep 1
  done
  fail "Caddy did not serve its root certificate at /ca.crt"
}

check_health() {
  # Through Caddy, so the proxy, its internal-CA certificate for localhost and
  # the server are all exercised. Verified against the root from /ca.crt, which
  # must therefore stay the same across restarts.
  local body
  body="$(curl -fsS --cacert "$ca_file" --noproxy '*' "https://localhost:$HTTPS_PORT/health")" ||
    fail "health check through Caddy failed"
  case "$body" in
    *'"db":"connected"'*) ;;
    *) fail "unexpected health response: $body" ;;
  esac
}

# Hashes only: the secrets themselves are never printed.
fingerprint() {
  local jwt db
  jwt="$(compose exec -T supersync sha256sum /app/data/jwt-secret | cut -d' ' -f1)"
  db="$(compose run --rm --no-deps -T --entrypoint sha256sum secrets /secrets/.db-password 2>/dev/null |
    cut -d' ' -f1)"
  [ -n "$jwt" ] && [ -n "$db" ] || fail "a generated secret is missing"
  echo "$jwt $db"
}

echo "==> First start"
compose up -d --quiet-pull
wait_healthy
fetch_ca
check_health
first="$(fingerprint)"

echo "==> localhost uses the internal CA"
# Logs are read into a variable first: with pipefail, `compose logs | grep -q`
# fails when grep exits on an early match, which would hide a match.
caddy_logs="$(compose logs caddy 2>&1)"
grep -q "localhost uses this server's own certificate authority" <<<"$caddy_logs" ||
  fail "Caddy did not choose the internal CA for localhost"
code="$(curl -sS --noproxy '*' -o /dev/null -w '%{http_code}' "http://localhost:$HTTP_PORT/x")"
[ "$code" = 308 ] || fail "plain HTTP answered $code, expected a 308 redirect"

mode="$(compose exec -T supersync stat -c '%a' /app/data/jwt-secret)"
[ "$mode" = 600 ] || fail "jwt-secret has mode $mode, expected 600"
# Only the configured container environment: the server process sets it in memory.
compose exec -T supersync sh -c 'test -z "$JWT_SECRET"' ||
  fail "JWT_SECRET must not be in the container's configured environment"
# Its directory is 0700 for the postgres user, so existence is checked as that
# user; `test ! -r` alone would also pass for a missing file.
compose exec -T -u postgres postgres test -r /run/supersync-secrets/postgres/db-password ||
  fail "the postgres copy of the password is missing"
compose exec -T supersync sh -c 'test ! -r /run/supersync-secrets/postgres/db-password' ||
  fail "supersync can read the postgres copy of the password"

echo "==> Admin commands reach the database"
compose exec -T supersync sh scripts/with-db-password.sh npx prisma migrate status >/dev/null ||
  fail "admin command via with-db-password.sh could not reach the database"
# A plain exec, without the wrapper: the scripts' Prisma clients resolve the
# password file themselves (src/db.ts, scripts/monitoring-db.ts).
compose exec -T supersync node dist/scripts/monitor.js stats >/dev/null ||
  fail "monitor.js could not reach the database without the wrapper"
# The recovery command form migrate-deploy.sh prints for this stack.
compose run --rm --no-deps -T supersync sh scripts/migrate-deploy.sh --prisma migrate status >/dev/null ||
  fail "migrate-deploy.sh --prisma could not reach the database"

echo "==> Caddy redacts query strings in its logs"
# The inline Caddyfile duplicates ../Caddyfile's filters and could drift from it.
curl -sSk --noproxy '*' -o /dev/null "https://localhost:$HTTPS_PORT/health?token=smoke-redaction-probe" ||
  fail "request through Caddy failed"
# The redacted entry must appear: absence of the token alone would also pass
# if Caddy stopped logging requests.
redacted=
for _ in $(seq 1 10); do
  caddy_logs="$(compose logs caddy 2>&1)"
  if grep -qF '/health?REDACTED' <<<"$caddy_logs"; then
    redacted=1
    break
  fi
  sleep 1
done
[ -n "$redacted" ] || fail "Caddy did not log the probe request as /health?REDACTED"
if grep -q 'smoke-redaction-probe' <<<"$caddy_logs"; then
  fail "Caddy logged a query string"
fi

echo "==> Restart"
compose restart >/dev/null
wait_healthy
check_health
[ "$(fingerprint)" = "$first" ] || fail "secrets changed across restart"

echo "==> down / up"
compose down >/dev/null
compose up -d --quiet-pull
wait_healthy
check_health
[ "$(fingerprint)" = "$first" ] || fail "secrets changed across down/up"

echo "==> PLAINSPACE_DOMAIN without the plainspace profile"
domain_only=1
if compose up -d --quiet-pull >/dev/null 2>&1; then
  fail "stack started although it would advertise a Plainspace that does not run"
fi
grep -q 'Plainspace is not enabled' <<<"$(compose logs secrets 2>&1)" ||
  fail "secrets service did not explain the missing profile"
domain_only=

echo "==> Plainspace profile without SMTP"
with_plainspace=1
if compose up -d --quiet-pull >/dev/null 2>&1; then
  fail "stack started although Plainspace has no SMTP settings"
fi
grep -q 'Plainspace sends invitations and sign-in links by email' <<<"$(compose logs secrets 2>&1)" ||
  fail "secrets service did not explain the missing SMTP settings"

echo "==> Plainspace profile"
smtp_on=1
compose up -d --quiet-pull
# The new PLAINSPACE_URL recreates supersync, so wait for both.
wait_healthy supersync
wait_healthy plainspace
server_info="$(curl -fsS --cacert "$ca_file" --noproxy '*' "https://localhost:$HTTPS_PORT/api/server-info")" ||
  fail "GET /api/server-info failed"
[ "$server_info" = "{\"plainspaceUrl\":\"https://$PLAINSPACE_DOMAIN\"}" ] ||
  fail "unexpected server-info: $server_info"
compose exec -T caddy wget -qO- http://plainspace:3000/health >/dev/null ||
  fail "Caddy cannot reach Plainspace"
# Keys and the database password reach the process only, never the container
# config: DATABASE_URL carries no password, PGPASSWORD_FILE only a path.
ps_env="$(docker inspect -f '{{json .Config.Env}}' "$(compose ps -q plainspace)")"
if grep -qE 'EMAIL_ENC_KEY=|VAPID_PRIVATE_KEY=|PGPASSWORD=|postgres://[^@/]*:' <<<"$ps_env"; then
  fail "a Plainspace secret is in the container config"
fi
# Each Plainspace container sees only its own copy of its own password.
for svc in plainspace plainspace-postgres; do
  compose exec -T "$svc" sh -c '! ls /run/supersync-secrets 2>/dev/null' ||
    fail "$svc can see SuperSync's db-secrets volume"
done
compose exec -T plainspace sh -c 'test ! -r /run/plainspace-secrets/postgres/db-password' ||
  fail "the Plainspace app can read its database server's copy"
# Hashes only, as above.
ps_keys() {
  compose exec -T plainspace sh -c 'cat /keys/* /run/plainspace-secrets/app/db-password | sha256sum' |
    cut -d' ' -f1
}
ps_first="$(ps_keys)"
[ "$(compose exec -T plainspace sh -c 'ls /keys | wc -l' | tr -d ' ')" = 4 ] ||
  fail "Plainspace did not generate its four keys"
compose down >/dev/null
compose up -d --quiet-pull
wait_healthy plainspace
[ "$(ps_keys)" = "$ps_first" ] || fail "Plainspace keys changed across down/up"

# A refusing service restarts in a loop, so `up -d` may still succeed: wait for
# its explanation instead.
wait_log() {
  local service="$1" pattern="$2" logs
  for _ in $(seq 1 30); do
    logs="$(compose logs "$service" 2>&1)"
    grep -q "$pattern" <<<"$logs" && return 0
    sleep 2
  done
  fail "$service did not log: $pattern"
}

echo "==> Lost plainspace-keys volume with an initialized database"
compose down >/dev/null
docker volume rm "${project}_plainspace-keys" >/dev/null
compose up -d --quiet-pull >/dev/null 2>&1 || true
wait_log plainspace 'Restore the keys from your backup'
[ "$(docker inspect -f '{{.State.Health.Status}}' "$(compose ps -aq plainspace)")" != healthy ] ||
  fail "Plainspace became healthy although its keys were lost"

compose down >/dev/null
with_plainspace=
smtp_on=

echo "==> Lost db-secrets volume with an initialized database"
compose down >/dev/null
docker volume rm "${project}_db-secrets" >/dev/null
if compose up -d --quiet-pull >/dev/null 2>&1; then
  fail "stack started although its database password was lost"
fi
secrets_logs="$(compose logs secrets 2>&1)"
grep -q 'Restore the db-secrets volume' <<<"$secrets_logs" ||
  fail "secrets service did not explain the lost password"

echo "PASS: self-host stack smoke test"
