#!/bin/bash
# Builds the app with both engines:  tools/field-sync/move/build.sh [dev|prod] [folder in .tmp]
# More arguments go to ng build, such as --watch.
set -e
cd "$(dirname "$0")/../../.."
KIND=${1:-dev}
OUT=.tmp/${2:-move-$KIND}
[ "$KIND" = prod ] && CFG=productionWeb,fieldSyncMoveProd || CFG=development,fieldSyncMove
exec npx ng build --configuration $CFG --output-path "$OUT" "${@:3}"
