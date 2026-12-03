#!/bin/sh
# Runs "compose" with Docker, or with Podman (rootless socket) when `docker` is not installed.
# Usage: ./scripts/compose.sh -f docker-compose.yaml up -d ...
set -e

if command -v docker >/dev/null 2>&1; then
  exec docker compose "$@"
fi

if command -v podman >/dev/null 2>&1; then
  if [ -z "$DOCKER_HOST" ]; then
    SOCK="$(podman info --format '{{.Host.RemoteSocket.Path}}' 2>/dev/null || true)"
    if [ -n "$SOCK" ] && [ ! -S "$SOCK" ]; then
      systemctl --user start podman.socket 2>/dev/null || true
    fi
    [ -n "$SOCK" ] && export DOCKER_HOST="unix://$SOCK"
  fi
  if command -v docker-compose >/dev/null 2>&1; then
    exec docker-compose "$@"
  fi
  exec podman compose "$@"
fi

echo "ERROR: neither docker nor podman found" >&2
exit 1
