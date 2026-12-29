#!/bin/bash
# Builds the app with both engines as version 20.9.0, so that the server can tell it from
# the released 20.4.0:  tools/field-sync/move/build.sh [dev|prod]
set -e
cd "$(dirname "$0")/../../.."
[ "$1" = prod ] && CFG=productionWeb,fieldSyncMoveProd || CFG=development,fieldSyncMove
FILE=src/environments/versions.ts
cp $FILE .tmp/versions.ts.bak
trap 'cp .tmp/versions.ts.bak $FILE' EXIT
sed -i "s/version: '[^']*'/version: '20.9.0'/" $FILE
npx ng build --configuration $CFG --output-path .tmp/move-${1:-dev}
