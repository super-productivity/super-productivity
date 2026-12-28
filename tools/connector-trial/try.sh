#!/bin/bash
# The connector to try, in Docker: tools/connector-trial/try.sh start|stop|remove
# stop keeps the account, remove deletes everything of it. Touches no other stack.
set -e
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT/tools/connector-trial/try"
export WEB_DIR=${WEB_DIR:-$ROOT/.tmp/connector-web/browser}
[ -f .env ] || echo "JWT_SECRET=$(openssl rand -hex 32)" > .env
url() { docker compose logs tunnel 2>/dev/null | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1; }
start() {
  if [ ! -f "$WEB_DIR/index.html" ]; then
    echo "Building the app, once. This takes a few minutes."
    (cd "$ROOT" && npm ci --no-audit --no-fund && npm run prebuild \
      && npx ng build --configuration productionWeb --output-path .tmp/connector-web) > "$ROOT/.tmp/try-build.log" 2>&1 \
      || { tail -20 "$ROOT/.tmp/try-build.log"; exit 1; }
  fi
  # The server has to know its address, so the tunnel comes first.
  PUBLIC_URL=x PUBLIC_HOST=x docker compose up -d --no-deps tunnel
  for _ in $(seq 60); do URL=$(url); [ -n "$URL" ] && break; sleep 1; done
  [ -n "$URL" ] || { echo "No address from the tunnel"; docker compose logs --tail 5 tunnel; exit 1; }
  export PUBLIC_URL=$URL PUBLIC_HOST=${URL#https://}
  docker compose up -d --build --no-recreate tunnel
  docker compose up -d --build server app
  for _ in $(seq 60); do
    docker compose exec -T server wget -qO- http://localhost:1900/health >/dev/null 2>&1 && break
    sleep 1
  done
  CODE=$(docker compose logs server | grep -A8 'OWNER SETUP' | tail -9)
  printf '\nServer:  %s\nApp:     http://localhost:4270\nClaude:  %s/mcp\n\n%s\n' "$URL" "$URL" "$CODE"
}
case $1 in
  start) start ;;
  stop) PUBLIC_URL=x PUBLIC_HOST=x docker compose down ;;
  remove) PUBLIC_URL=x PUBLIC_HOST=x docker compose down -v --rmi local ;;
  *) sed -n '2,3p' "$0" ;;
esac
