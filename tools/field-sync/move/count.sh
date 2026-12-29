#!/bin/bash
# Lines that the move adds, without tests, comments and empty lines: against the engine of
# the trial (the commit this branch began with, and the one with the files).
cd "$(dirname "$0")/../../.."
BASE=${1:-e6f5038}
count() { grep -vE '^\s*(//|/?\*|--|$)' | wc -l; }
total=0
while read -r file; do
  n=$(git diff -U0 "$BASE" -- "$file" | grep '^+' | grep -v '^+++' | sed 's/^+//' | count)
  echo "$n $file"
  total=$((total + n))
done < <(git add -AN . && git diff --name-only "$BASE" -- src packages angular.json | grep -v 'spec\|/tests/')
echo "$total together"
