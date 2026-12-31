#!/bin/sh
# Pre-Electron argv wrapper for Super Productivity on Linux.
#
# Forces --ozone-platform=x11 when launched inside *our* Snap sandbox on a
# Wayland session, where Chromium's EGL/GBM init fails under host-vs-snap Mesa
# ABI drift. Only argv works: Electron picks the platform before the app's code
# runs. A switch appended there only reaches the child processes, and the window
# never appears (#7270).
# This is load-bearing: app.commandLine.appendSwitch() runs too late to prevent
# Chromium from initializing EGL/GBM with incompatible host-vs-snap Mesa
# libraries. Keep the flag in argv until core24 + gpu-2404 Wayland is verified.
# See docs/research/snap-wayland-gpu-fix-research.md for removal conditions.
#
# Same mechanism used by Signal Desktop and Mattermost Desktop snaps
# (snapcrafters/signal-desktop, snapcrafters/mattermost-desktop).
#
# All Linux launches pass through this wrapper, but only our Snap on Wayland
# receives the extra ozone flag; every other launch is a plain exec. The
# SNAP_NAME gate protects .deb/.rpm installs invoked via xdg-open from *another*
# snap (where $SNAP leaks into the child env).
#
# This wrapper deliberately does NOT pass --class: Electron ignores that switch.
# See tools/verify-linux-wm-class.test.js and #9674.
#
# See docs/research/snap-wayland-gpu-fix-research.md.

# Derive the real ELF path. Inside our snap confinement, $SNAP is the
# revision mount root and is more reliable than $0 resolution through
# snapd's wrapper chain. Elsewhere, resolve $0 through symlinks — this
# handles /usr/bin/superproductivity symlinks from .deb/.rpm installs.
#
# core22 left the binary at $SNAP/superproductivity-bin. core24's organize
# step moves the staged app under $SNAP/app/, and the generated command.sh
# execs $SNAP/app/superproductivity (this wrapper). Looking only at $SNAP
# then fails with "superproductivity-bin: not found".
if [ -n "$SNAP" ] && [ "$SNAP_NAME" = "superproductivity" ]; then
  IS_OUR_SNAP=1
  if [ -x "$SNAP/app/superproductivity-bin" ]; then
    BIN_DIR="$SNAP/app"
  else
    BIN_DIR="$SNAP"
  fi
else
  IS_OUR_SNAP=
  SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")
  BIN_DIR=$(dirname "$SELF")
fi
BIN="$BIN_DIR/superproductivity-bin"

# If the user already supplied --ozone-platform on argv, don't override. Stop
# scanning at -- so positional args aren't misread as flags.
HAS_OZONE_PLATFORM=
for arg in "$@"; do
  case "$arg" in
    --) break ;;
    --ozone-platform=* | --ozone-platform) HAS_OZONE_PLATFORM=1 ;;
  esac
done

if [ -n "$IS_OUR_SNAP" ] && [ -z "$HAS_OZONE_PLATFORM" ] && { [ "$XDG_SESSION_TYPE" = "wayland" ] || [ -n "$WAYLAND_DISPLAY" ]; }; then
  exec "$BIN" --ozone-platform=x11 "$@"
fi

exec "$BIN" "$@"
