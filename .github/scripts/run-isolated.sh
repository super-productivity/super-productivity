#!/usr/bin/env bash
# Runs a command on a copy of the repository, for code that a model wrote after
# reading a stranger's text: as a user without rights, without network, and without a
# view of other processes, whose environment would hold tokens. Without this, such
# code could also write to the build cache that CI and the releases read.
#
# Needs root through sudo, as on GitHub's Linux runners. stdin and stdout pass through.
#
# Usage: .github/scripts/run-isolated.sh <command> [args]
set -euo pipefail

work="$(mktemp -d)"
cp -a . "$work/repo"
mkdir "$work/home"
sudo chown -R 65534:65534 "$work"
cd "$work/repo"

exec sudo unshare --net --pid --fork --mount-proc -- bash -c '
  set -euo pipefail
  ip link set lo up
  exec setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs \
    --bounding-set=-all --inh-caps=-all \
    env -i CI=true LANG=C.UTF-8 NODE_OPTIONS=--max-old-space-size=6144 \
    PATH="$1" HOME="$2" CHROME_BIN="$3" "${@:4}"
' _ "$PATH" "$work/home" "${CHROME_BIN:-$(command -v google-chrome || true)}" "$@"
