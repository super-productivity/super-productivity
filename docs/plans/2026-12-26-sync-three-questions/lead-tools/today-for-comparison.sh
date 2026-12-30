#!/bin/bash
# Makes the version of today's sync that the referee compared field sync with ("A"), as an own checkout:
# 883f651c9f (26 December 2026) with the two fixes #12927 (habit counts, merged later) and #12944 (edits of
# archived tasks, closed without a merge), each in the state it had on 26 December, 19:59 UTC.
#   docs/plans/2026-12-26-sync-three-questions/lead-tools/today-for-comparison.sh <new folder>
# Afterwards: (cd <new folder> && npm ci) and <referee's checkout>/tools/referee/build.sh <new folder> today
set -e
TO=${1:?a new folder}
git fetch -q --shallow-since=2026-12-20 origin claude/field-sync-trial refs/pull/12927/head refs/pull/12944/head
git worktree add -q --detach "$TO" 883f651c9f49
cd "$TO"
G='git -c user.name=way-a -c user.email=way-a@example.com'
$G merge -q --no-edit 6ed05b456e
$G merge -q --no-edit 0162d8ec00 || true
# Both fixes changed the same comment. The code of both stays, and the comment of #12927.
python3 -I - <<'E'
path = 'src/app/op-log/sync/conflict-local-win-ops.service.ts'
text = open(path).read()
before, rest = text.split('<<<<<<< HEAD\n')
habit, rest = rest.split('=======\n', 1)
archive, after = rest.split('>>>>>>> 0162d8ec00\n')
start = archive.rindex('  /**\n') + len('  /**\n')
open(path, 'w').write(before + archive[:start] + habit + after)
E
git add -A
$G commit -q --no-verify -m 'way A: 883f651 with #12927 and #12944'
git log -1 --format='%h %s'
