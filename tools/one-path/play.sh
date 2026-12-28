#!/bin/bash
# Runs one spec from anywhere and prints only what counts: play.sh <name for the log> <playwright arguments>
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
LOG=$ROOT/.tmp/logs/$1.log
shift
NODE_NO_WARNINGS=1 "$ROOT/node_modules/.bin/playwright" test --config "$ROOT/tools/one-path/e2e/playwright.config.ts" "$@" > "$LOG" 2>&1
grep -aE "^RESULT|^\s+[0-9]+ (passed|failed|skipped)|^    tools|Error: " "$LOG" | sort -u | cut -c1-1200
