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
    # Export only a socket that exists on this host: with a Podman machine
    # (macOS) `podman info` reports the in-VM path, and a bogus DOCKER_HOST would
    # stop compose from resolving the machine connection itself.
    [ -n "$SOCK" ] && [ -S "$SOCK" ] && export DOCKER_HOST="unix://$SOCK"
  fi
  # Leading "-f file" pairs; the Podman-only override extends `db` and
  # `supersync`, which only docker-compose.yaml defines, so it is added only when
  # that file is in use.
  FILES=""
  HAS_MAIN=0
  while [ "$1" = "-f" ]; do
    FILES="$FILES -f $2"
    [ "$2" = "docker-compose.yaml" ] && HAS_MAIN=1
    shift 2
  done
  if [ -z "$FILES" ]; then
    FILES=" -f docker-compose.yaml"
    HAS_MAIN=1
  fi
  if [ "$HAS_MAIN" = 1 ]; then
    FILES="$FILES -f $(dirname "$0")/podman-compose.override.yaml"
  fi
  if command -v docker-compose >/dev/null 2>&1; then
    # shellcheck disable=SC2086
    exec docker-compose $FILES "$@"
  fi
  # shellcheck disable=SC2086
  exec podman compose $FILES "$@"
fi

echo "ERROR: neither docker nor podman found" >&2
exit 1
