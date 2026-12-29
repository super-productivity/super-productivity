#!/bin/bash
# Lines that the move adds, without tests, comments and empty lines. Everything the two
# branches brought that are merged here is taken off: files and tests of field sync.
cd "$(dirname "$0")/../../.."
FILES=c2b09df TESTS=4cd2c23
base=$(git merge-tree --write-tree $FILES $TESTS | head -1)
total=0
while read -r file; do
  n=$(git diff -U0 "$base" -- "$file" | grep '^+' | grep -v '^+++' | sed 's/^+//' |
    grep -cvE '^\s*(//|/?\*|--|$)')
  [ "$n" -gt 0 ] && echo "$n $file"
  total=$((total + n))
done < <(git add -AN . && git diff --name-only "$base" -- src packages angular.json | grep -v 'spec\|/tests/\|/bench/')
echo "$total together"
