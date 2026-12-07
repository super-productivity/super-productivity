#!/usr/bin/env bash
# Asserts that a built .deb or .rpm ships Electron's chrome-sandbox helper, and
# that a built .snap does not. All Linux targets pack the same linux-unpacked
# dir concurrently; app-builder-lib 26.16.1's snap template build deleted
# chrome-sandbox from it, so the .deb and .rpm shipped without the helper their
# postinst chmods (#12316). The patch keeps the file and leaves it out of the
# snap only. A dropped patch still builds green, so CI checks the payloads.
set -euo pipefail

FILE="${1:?usage: assert-linux-chrome-sandbox.sh <file.deb|file.rpm|file.snap>}"
SANDBOX='opt/Super Productivity/chrome-sandbox'

case "$FILE" in
  *.deb) listing=$(dpkg-deb -c "$FILE" | sed -E 's/^([^ ]+ +){5}//') ;;
  *.rpm) listing=$(rpm -qlp "$FILE") ;;
  *.snap) listing=$(unsquashfs -l "$FILE") ;;
  *)
    echo "::error::unsupported package type: $FILE"
    exit 1
    ;;
esac

case "$FILE" in
  *.snap)
    # Strict confinement launches with --no-sandbox; a setuid helper has no use there.
    if grep -qx 'squashfs-root/chrome-sandbox' <<<"$listing"; then
      echo "::error::.snap ships chrome-sandbox; it must stay filtered out of the snap"
      exit 1
    fi
    ;;
  *)
    if ! grep -qxE "\.?/?$SANDBOX" <<<"$listing"; then
      echo "::error::$FILE lacks /$SANDBOX -- the snap build deleted it from the shared app dir (#12316)"
      exit 1
    fi
    ;;
esac
