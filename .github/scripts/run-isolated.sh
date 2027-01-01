#!/usr/bin/env bash
# Runs a command on a copy of the repository, for code that a model wrote after
# reading a stranger's text: as a user without rights, without network, without a
# view of other processes, whose environment would hold tokens, and without a way to
# leave a file behind. Otherwise it could put its own `git` where later steps look for
# one (GitHub's runners have /usr/local/bin and others open to everyone), and through
# them write to the build cache that CI and the releases read.
#
# Needs root through sudo, as on GitHub's Linux runners. stdin and stdout pass through.
#
# Usage: .github/scripts/run-isolated.sh <command> [args]
set -euo pipefail

work="$(mktemp -d)"
cp -a . "$work/repo"
mkdir "$work/home" "$work/tmp"
sudo chown -R 65534:65534 "$work"
cd "$work/repo"

exec sudo unshare --mount --net --pid --fork --mount-proc -- bash -c '
  set -euo pipefail
  work="$1"
  mount --bind "$work" "$work"
  # Everything else becomes read-only. The kernel'"'"'s own file systems need root anyway.
  findmnt --raw --noheadings --output TARGET | while read -r target; do
    target="$(printf "%b" "$target")"
    case "$target" in
      "$work" | /proc | /proc/* | /sys | /sys/* | /dev | /dev/*) ;;
      *) mount -o remount,bind,ro "$target" ;;
    esac
  done
  mount -t tmpfs tmpfs /dev/shm # for Chrome
  mount -t tmpfs -o ro tmpfs /run # sockets of the services on the runner
  ip link set lo up
  cd "$work/repo" # through the new mount
  exec setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs \
    --bounding-set=-all --inh-caps=-all \
    env -i CI=true LANG=C.UTF-8 NODE_OPTIONS=--max-old-space-size=6144 \
    HOME="$work/home" TMPDIR="$work/tmp" PATH="$2" CHROME_BIN="$3" "${@:4}"
' _ "$work" "$PATH" "${CHROME_BIN:-$(command -v google-chrome || true)}" "$@"
