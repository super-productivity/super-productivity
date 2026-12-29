#!/bin/bash
# Lines that the move adds, without tests, comments and empty lines. What came with field
# sync over files (claude/field-sync-files) is not part of the move and is taken off.
cd "$(dirname "$0")/../../.."
count() { grep '^+' | grep -v '^+++' | sed 's/^+//' | grep -vE '^\s*(//|/?\*|--|$)' | wc -l; }
total=0
while read -r file; do
  n=$(($(git diff -U0 e6f5038 -- "$file" | count) - $(git diff -U0 f2de9de 69e3111 -- "$file" | count)))
  [ $n -gt 0 ] && echo "$n $file"
  total=$((total + n))
done < <(git add -AN . && git diff --name-only e6f5038 -- src packages angular.json | grep -v 'spec\|/tests/\|/bench/')
echo "$total together"
